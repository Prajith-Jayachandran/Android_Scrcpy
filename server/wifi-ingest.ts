import https from 'node:https';
import os from 'node:os';
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import type { DeviceInfo } from './adb';
import { tlsOptions } from './security';

export interface WifiPairingInfo {
  ips: string[];
  port: number;
  pairingToken: string;
  certFingerprint: string;
  expiresAt: number;
}

export interface WifiDeviceState {
  id: string;
  model: string;
  width: number;
  height: number;
  ws: WebSocket;
  streaming: boolean;
}

export interface WifiIngestCallbacks {
  onVideoFrame: (deviceId: string, taggedFrame: Buffer) => void;
  onAudioFrame: (deviceId: string, taggedFrame: Buffer) => void;
  onMeta: (deviceId: string, meta: { codec: string; width: number; height: number; physicalWidth?: number; physicalHeight?: number }) => void;
  onConnected?: (deviceId: string) => void;
  onDisconnected: (deviceId: string) => void;
  onAudit?: (event: 'wifi-paired' | 'wifi-unpaired') => void;
}

function equalToken(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function getLanIpv4Addresses(): string[] {
  const preferred: string[] = [];
  const fallback: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const [name, entries] of Object.entries(ifaces)) {
    const isVirtual = /^(docker|veth|br-|virbr|tun|tap|wg|tailscale|zt)/i.test(name);
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        if (isVirtual) fallback.push(entry.address);
        else preferred.push(entry.address);
      }
    }
  }
  return preferred.length > 0 ? [...preferred, ...fallback] : fallback;
}

export function buildTaggedVideoFrame(deviceId: string, flags: number, pts: Buffer, nalu: Buffer): Buffer {
  const idBuf = Buffer.from(deviceId, 'ascii');
  const out = Buffer.allocUnsafe(11 + idBuf.length + nalu.length);
  out[0] = 0x01;
  out[1] = idBuf.length;
  idBuf.copy(out, 2);
  out[2 + idBuf.length] = flags;
  pts.copy(out, 3 + idBuf.length, 0, 8);
  nalu.copy(out, 11 + idBuf.length);
  return out;
}

export function buildTaggedAudioFrame(deviceId: string, pts: Buffer, pcm: Buffer): Buffer {
  const idBuf = Buffer.from(deviceId, 'ascii');
  const out = Buffer.allocUnsafe(10 + idBuf.length + pcm.length);
  out[0] = 0x02;
  out[1] = idBuf.length;
  idBuf.copy(out, 2);
  pts.copy(out, 2 + idBuf.length, 0, 8);
  pcm.copy(out, 10 + idBuf.length);
  return out;
}

export class WifiIngestManager {
  private server?: https.Server;
  private wss?: WebSocketServer;
  private readonly pendingPairings = new Map<string, number>();
  private readonly devices = new Map<string, WifiDeviceState>();
  private readonly pendingRequests = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private certFingerprint = '';
  private seq = 0;

  constructor(
    private readonly port = parseInt(process.env.AETHER_WIFI_PORT || '3443', 10),
    private callbacks?: WifiIngestCallbacks
  ) {}

  public setCallbacks(callbacks: WifiIngestCallbacks) {
    this.callbacks = callbacks;
  }

  public start(): Promise<void> {
    if (this.server) return Promise.resolve();
    const tls = tlsOptions();
    const cert = new X509Certificate(tls.cert);
    this.certFingerprint = createHash('sha256').update(cert.raw).digest('hex');

    const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 8 * 1024 * 1024 });
    const server = https.createServer(tls, (_req, res) => {
      res.writeHead(404);
      res.end();
    });

    server.on('upgrade', (req, socket, head) => {
      if (req.url !== '/wifi-ingest') {
        socket.destroy();
        return;
      }
      if ('setNoDelay' in socket && typeof (socket as { setNoDelay?: (b: boolean) => void }).setNoDelay === 'function') {
        (socket as { setNoDelay: (b: boolean) => void }).setNoDelay(true);
      }
      wss.handleUpgrade(req, socket, head, (ws) => this.handlePhoneConnection(ws));
    });

    this.server = server;
    this.wss = wss;

    return new Promise((resolve) => {
      server.once('error', (err) => {
        console.warn('[WifiIngest] Unable to bind port', this.port, err.message);
        resolve();
      });
      server.listen(this.port, '0.0.0.0', () => resolve());
    });
  }

  public createPairing(now = Date.now()): WifiPairingInfo {
    for (const [tok, exp] of this.pendingPairings.entries()) {
      if (exp <= now) this.pendingPairings.delete(tok);
    }
    const pairingToken = randomBytes(24).toString('base64url');
    const expiresAt = now + 2 * 60_000;
    this.pendingPairings.set(pairingToken, expiresAt);
    return {
      ips: getLanIpv4Addresses(),
      port: this.port,
      pairingToken,
      certFingerprint: this.certFingerprint,
      expiresAt,
    };
  }

  public consumePairingToken(token: string, now = Date.now()): boolean {
    if (!token) return false;
    for (const [stored, exp] of this.pendingPairings.entries()) {
      if (exp <= now) {
        this.pendingPairings.delete(stored);
        continue;
      }
      if (equalToken(stored, token)) {
        this.pendingPairings.delete(stored);
        return true;
      }
    }
    return false;
  }

  public getDevices(): DeviceInfo[] {
    return [...this.devices.values()].map((d) => ({
      id: d.id,
      status: 'device',
      model: d.model,
      product: 'Wi-Fi / Hotspot',
      isWireless: true,
      rooted: false,
      rootMethod: 'none',
    }));
  }

  public hasDevice(deviceId: string): boolean {
    return this.devices.has(deviceId);
  }

  public getDeviceState(deviceId: string): WifiDeviceState | undefined {
    return this.devices.get(deviceId);
  }

  public startStream(deviceId: string, audio = false): boolean {
    const dev = this.devices.get(deviceId);
    if (!dev || dev.ws.readyState !== WebSocket.OPEN) return false;
    dev.streaming = true;
    dev.ws.send(JSON.stringify({ type: 'start-stream', audio }));
    this.callbacks?.onMeta(deviceId, { codec: 'h264', width: dev.width, height: dev.height });
    return true;
  }

  public stopStream(deviceId: string) {
    const dev = this.devices.get(deviceId);
    if (!dev) return;
    dev.streaming = false;
    if (dev.ws.readyState === WebSocket.OPEN) {
      dev.ws.send(JSON.stringify({ type: 'stop-stream' }));
    }
  }

  public sendInput(deviceId: string, payload: object): boolean {
    const dev = this.devices.get(deviceId);
    if (!dev || dev.ws.readyState !== WebSocket.OPEN) return false;
    dev.ws.send(JSON.stringify(payload));
    return true;
  }

  public requestFromPhone<T = any>(deviceId: string, type: string, extra: object = {}, timeoutMs = 8000): Promise<T> {
    const dev = this.devices.get(deviceId);
    if (!dev || dev.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(Error('Wireless device not connected'));
    }
    const requestId = `w-${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(Error(`Wireless request ${type} timed out`));
      }, timeoutMs);
      this.pendingRequests.set(requestId, {
        resolve: (val) => { clearTimeout(timer); resolve(val); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      dev.ws.send(JSON.stringify({ type, requestId, ...extra }));
    });
  }

  public revokeAll() {
    this.pendingPairings.clear();
    for (const req of this.pendingRequests.values()) {
      req.reject(Error('Workspace locked'));
    }
    this.pendingRequests.clear();
    for (const dev of this.devices.values()) {
      if (dev.ws.readyState === WebSocket.OPEN) dev.ws.close();
    }
    this.devices.clear();
  }

  private handlePhoneConnection(ws: WebSocket) {
    let pairedId = '';
    const authTimer = setTimeout(() => {
      if (!pairedId && ws.readyState === WebSocket.OPEN) ws.close();
    }, 10_000);

    ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (!isBinary) {
        try {
          const msg = JSON.parse(data.toString('utf8'));
          if (!pairedId) {
            if (
              msg?.type !== 'pair' ||
              typeof msg.pairingToken !== 'string' ||
              typeof msg.deviceUuid !== 'string' ||
              !/^[\w.-]{3,120}$/.test(msg.deviceUuid) ||
              !this.consumePairingToken(msg.pairingToken)
            ) {
              ws.close();
              return;
            }
            clearTimeout(authTimer);
            pairedId = `wifi-${msg.deviceUuid}`;
            const state: WifiDeviceState = {
              id: pairedId,
              model: typeof msg.model === 'string' && msg.model ? msg.model.slice(0, 64) : 'Android Wi-Fi',
              width: Number(msg.width) || 1080,
              height: Number(msg.height) || 2400,
              ws,
              streaming: false,
            };
            this.devices.get(pairedId)?.ws.close();
            this.devices.set(pairedId, state);
            this.callbacks?.onAudit?.('wifi-paired');
            ws.send(JSON.stringify({ type: 'paired', deviceId: pairedId }));
            this.callbacks?.onConnected?.(pairedId);
            return;
          }

          if (msg?.type === 'disconnect-graceful') {
            this.devices.delete(pairedId);
            this.callbacks?.onAudit?.('wifi-unpaired');
            this.callbacks?.onDisconnected(pairedId);
            ws.close(1000, 'Disconnected by user');
            return;
          }

          if (msg?.type === 'meta' && typeof msg.width === 'number' && typeof msg.height === 'number') {
            const dev = this.devices.get(pairedId);
            if (dev) {
              dev.width = typeof msg.physicalWidth === 'number' ? msg.physicalWidth : msg.width;
              dev.height = typeof msg.physicalHeight === 'number' ? msg.physicalHeight : msg.height;
              if (typeof msg.model === 'string' && msg.model) dev.model = msg.model.slice(0, 64);
              this.callbacks?.onMeta(pairedId, {
                codec: 'h264',
                width: msg.width,
                height: msg.height,
                physicalWidth: dev.width,
                physicalHeight: dev.height,
              });
            }
          } else if (msg?.requestId && this.pendingRequests.has(msg.requestId)) {
            const pending = this.pendingRequests.get(msg.requestId)!;
            this.pendingRequests.delete(msg.requestId);
            if (msg.error) pending.reject(Error(String(msg.error)));
            else pending.resolve(msg.data ?? msg);
          }
        } catch {
          ws.close();
        }
        return;
      }

      if (!pairedId) return;
      const dev = this.devices.get(pairedId);
      if (!dev?.streaming || data.length < 10) return;

      if (data[0] === 0x01 && data.length > 10) {
        const flags = data[1];
        const pts = data.subarray(2, 10);
        const nalu = data.subarray(10);
        this.callbacks?.onVideoFrame(pairedId, buildTaggedVideoFrame(pairedId, flags, pts, nalu));
      } else if (data[0] === 0x02 && data.length > 9) {
        const pts = data.subarray(1, 9);
        const pcm = data.subarray(9);
        this.callbacks?.onAudioFrame(pairedId, buildTaggedAudioFrame(pairedId, pts, pcm));
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (pairedId && this.devices.get(pairedId)?.ws === ws) {
        this.devices.delete(pairedId);
        this.callbacks?.onAudit?.('wifi-unpaired');
        this.callbacks?.onDisconnected(pairedId);
      }
    });

    ws.on('error', () => {
      clearTimeout(authTimer);
      ws.close();
    });
  }
}

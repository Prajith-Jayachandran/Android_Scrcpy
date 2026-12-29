import { sendGesture } from './touch';
import { normalize } from '../src/lib/input';
import { randomInt } from 'node:crypto';
import { gateway, Client } from './gateway';
import next from 'next';
import { WebSocket } from 'ws';
import net from 'net';
import { AdbManager } from './adb';
import { WifiIngestManager } from './wifi-ingest';
import type { McpBridgeHooks } from './mcp';

const dev = process.env.NODE_ENV !== 'production';
const app = next({ dev });
const handle = app.getRequestHandler();
const PORT = parseInt(process.env.PORT || '3000', 10);


export const adb = new AdbManager();
export const wifiIngest = new WifiIngestManager();

export interface StreamSession {
  deviceId: string;
  wireless?: boolean;
  serverProc: any;
  videoSocket: net.Socket | null;
  audioSocket?: net.Socket | null;
  audioEnabled?: boolean;
  nativeTouch?: boolean;
  control?: net.Socket;
  videoSize?: {width:number;height:number};
  forwardPort: number;
  width?: number;
  height?: number;
}

app.prepare().then(async () => {
  await wifiIngest.start();
  let pushToActiveDashboard: ((payload: object) => void) | null = null;
  let activeSessionsRef: Map<string, StreamSession> | null = null;
  const mcpHooks: McpBridgeHooks = {
    pushToDashboard: (payload) => pushToActiveDashboard?.(payload),
    getActiveControl: (deviceId) => {
      const s = activeSessionsRef?.get(deviceId);
      if (!s?.control?.writable || !s.videoSize) return null;
      return { socket: s.control, width: s.videoSize.width, height: s.videoSize.height };
    },
    wifiIngest,
  };
  const {server,wss,access} = gateway(PORT, dev, adb, handle, mcpHooks);
  wss.on('connection', (ws: Client) => {
    const auth = ws.access;
    const pending = new Set<string>();
    const activeSessions = new Map<string, StreamSession>();
    activeSessionsRef = activeSessions;
    const active = () => ws.readyState === WebSocket.OPEN && auth.valid();
    pushToActiveDashboard = (payload) => {
      if (active()) ws.send(JSON.stringify(payload));
    };
    wifiIngest.setCallbacks({
      onCaptureFailure: deviceId => {
        if (activeSessions.get(deviceId)?.wireless) end(deviceId);
        if (active()) ws.send(JSON.stringify({type:'capture-failed',deviceId}));
      },
      onSample: (deviceId,sample) => {
        if (active() && auth.devices.has(deviceId) && ws.bufferedAmount < 32768)
          ws.send(JSON.stringify({type:'stream-sample',deviceId,...sample}));
      },
      onVideoFrame: (deviceId, frame) => {
        if (!active() || !auth.devices.has(deviceId)) return;
        const gate = wifiIngest.evaluateForward(deviceId, frame, ws.bufferedAmount);
        if (gate.requestKeyframe) {
          wifiIngest.requestKeyframe(deviceId);
        }
        if (gate.forward) {
          ws.send(frame);
        }
      },
      onAudioFrame: (deviceId, frame) => {
        if (active() && auth.devices.has(deviceId) && !auth.mirrorOnly) ws.send(frame);
      },
      onMeta: (deviceId, meta) => {
        const s = activeSessions.get(deviceId);
        if (s) { s.width = meta.width; s.height = meta.height; }
        if (active() && auth.devices.has(deviceId)) {
          ws.send(JSON.stringify({ type: 'meta', deviceId, ...meta }));
        }
      },
      onStreamStarted: (deviceId, width, height) => {
        if (!active()) return;
        auth.devices.add(deviceId);
        activeSessions.set(deviceId, {
          deviceId,
          wireless: true,
          serverProc: null,
          videoSocket: null,
          forwardPort: 0,
          width,
          height,
        });
      },
      onStreamStopped: (deviceId) => {
        if (auth.devices.has(deviceId) || activeSessions.has(deviceId)) end(deviceId);
      },
      onConnected: (deviceId) => {
        if (!active()) return;
        if (!auth.mirrorOnly) {
          try {
            const issued = auth.issueMcpToken(deviceId, false);
            access.writeMcpTokenFile(issued.deviceId, issued.token);
          } catch {}
        }
        const wDev = wifiIngest.getDeviceState(deviceId);
        const device = wDev ? {
          id: wDev.id,
          status: 'device' as const,
          model: wDev.model,
          product: 'Wi-Fi / Hotspot',
          isWireless: true,
          rooted: false,
          rootMethod: 'none' as const,
        } : undefined;
        void adb.getDevices().then((usb) => {
          if (!active() || wifiIngest.getDeviceState(deviceId) !== wDev) return;
          ws.send(JSON.stringify({ type: 'devices', devices: [...usb, ...wifiIngest.getDevices()] }));
          ws.send(JSON.stringify({ type: 'wifi-paired', deviceId, device }));
        });
      },
      onDisconnected: (deviceId) => {
        if (auth.devices.has(deviceId) || activeSessions.has(deviceId)) end(deviceId);
        if (active()) {
          void adb.getDevices().then((usb) => {
            if (active()) ws.send(JSON.stringify({ type: 'devices', devices: [...usb, ...wifiIngest.getDevices()] }));
          });
        }
      },
      onAudit: (event) => access.audit(event),
    });
    let generation = 0;
    let closed = false;
    const lock = () => {
      if (closed) return;
      closed = true;
      if (activeSessionsRef === activeSessions) pushToActiveDashboard = null;
      if (activeSessionsRef === activeSessions) activeSessionsRef = null;
      access.audit('locked');
      auth.revoke();
      if (access.current === auth) {
        access.clearMcpTokenFiles();
        wifiIngest.revokeAll();
      }
      generation++;
      for (const [id, session] of activeSessions) {
        if (session.wireless) {
          void stopSession(id);
          continue;
        }
        // Never wait for this queue from inside an operation on the same key.
        void adb.ordered('stream:' + id, async () => {
          if (!activeSessionsRef?.has(id)) adb.stopLogcatCollector(id);
          await stopSession(id);
        }).catch(() => access.audit('stream-stop'));
      }
      if (ws.readyState === WebSocket.OPEN) ws.terminate();
    };
    const timer = setInterval(() => { if (!auth.valid()) lock(); },1000);
    ws.on('error',lock);
    ws.on('close',() => { clearInterval(timer); lock(); });

    async function start(deviceId:string, nativeTouch:boolean, audio:boolean) {
      await adb.ordered('stream:' + deviceId, async () => {
        const allowed = () => active() && auth.devices.has(deviceId);
        if (!allowed()) return;
        const devices = await adb.getDevices();
        if (!devices.some(d => d.id === deviceId && d.status === 'device') || !allowed()) {
          auth.devices.delete(deviceId);
          return;
        }
        await stopSession(deviceId);
        if (!allowed() || !await adb.pushServer(deviceId) || !allowed()) return;
        const scid = randomInt(1, 0x80000000).toString(16).padStart(8,'0');
        const forwardPort = await adb.forwardPort(deviceId,scid);
        if (!forwardPort) return;
        if (!allowed()) {
          await adb.removeForward(deviceId,forwardPort);
          return;
        }
        const proc = adb.spawnServer(deviceId,scid,nativeTouch,audio);
        const session: StreamSession = {
          deviceId, serverProc:proc, nativeTouch, videoSocket:null,
          audioEnabled:audio, forwardPort,
        };
        activeSessions.set(deviceId,session);
        access.audit('stream-start');
        const failed = () => {
          if (activeSessions.get(deviceId) === session) end(deviceId);
        };
        proc.once('error',failed);
        proc.once('exit',failed);
        if (audio) {
          access.audit('capture-on');
          await adb.muteDeviceSpeaker(deviceId);
          if (!allowed() || activeSessions.get(deviceId) !== session) {
            await adb.unmuteDeviceSpeaker(deviceId);
            return;
          }
        }
        setTimeout(() => {
          if (allowed() && activeSessions.get(deviceId) === session)
            connectToScrcpyVideo(deviceId,forwardPort);
        },1000);
        setTimeout(() => { if (!session.width) failed(); },12000);
      });
      if (active() && !activeSessions.has(deviceId)) end(deviceId);
    }

    function end(deviceId:string) {
      if (!activeSessions.get(deviceId)?.wireless) adb.stopLogcatCollector(deviceId);
      pending.delete(deviceId);
      auth.devices.delete(deviceId);
      void stopSession(deviceId);
      if (active()) ws.send(JSON.stringify({type:'stream-stopped',deviceId}));
    }

    ws.on('message', async (data, binary) => {
      try {
        if (binary || !active()) return lock();
        const msg = auth.command(data.toString());
        if (msg.type === 'lock') return lock();
        if (!auth.canPerform(msg.type)) return;
        if (msg.type === 'activity') return;
        if (!['get-devices','ping','start-stream','cancel-input','create-wifi-pairing','adb-action'].includes(msg.type) &&
            (msg.type !== 'stop-stream' && (!auth.devices.has(msg.deviceId) || !activeSessions.has(msg.deviceId)))) return;
        switch (msg.type) {
          case 'create-wifi-pairing': {
            if (active()) {
              ws.send(JSON.stringify({ type: 'wifi-pairing-info', ...wifiIngest.createPairing() }));
            }
            break;
          }
          case 'get-devices': {
            const usb = await adb.getDevices();
            if (!active()) return;
            const devices = [...usb, ...wifiIngest.getDevices()];
            for (const d of devices) {
              if (d.status === 'device') {
                if (!auth.mirrorOnly && !d.isWireless && d.rooted === undefined) {
                  const root = await adb.checkRoot(d.id).catch(() => ({ rooted: false, method: 'none' as const }));
                  d.rooted = root.rooted;
                  d.rootMethod = root.method;
                }
                if (active() && !auth.mirrorOnly) {
                  try {
                    const issued = auth.issueMcpToken(d.id, false);
                    access.writeMcpTokenFile(issued.deviceId, issued.token);
                  } catch {
                    // Ignore if session not yet paired
                  }
                }
              }
            }
            if (!active()) return;
            // Wireless membership can change during asynchronous USB inspection.
            devices.splice(usb.length, devices.length, ...wifiIngest.getDevices());
            for (const id of auth.devices) {
              if (!devices.some(d => d.id === id && d.status === 'device')) end(id);
            }
            if (active()) ws.send(JSON.stringify({type:'devices',devices}));
            break;
          }
          case 'start-stream': {
            if (typeof msg.deviceId !== 'string' || msg.deviceId.startsWith('wifi-') || auth.devices.has(msg.deviceId) || pending.has(msg.deviceId)) return;
            pending.add(msg.deviceId);
            const connected = await adb.getDevices();
            if (!active() || !pending.delete(msg.deviceId) ||
                !connected.some(d => d.id === msg.deviceId && d.status === 'device')) return;
            auth.devices.add(msg.deviceId);
            await start(msg.deviceId,msg.nativeTouch === true,false);
            break;
          }
          case 'stop-stream': {
            if (typeof msg.deviceId !== 'string' || msg.deviceId.startsWith('wifi-')) return;
            if (pending.has(msg.deviceId) || auth.devices.has(msg.deviceId)) end(msg.deviceId);
            break;
          }

          case 'request-recovery': {
            const session = activeSessions.get(msg.deviceId);
            if (session?.wireless && auth.devices.has(msg.deviceId)) {
              wifiIngest.requestRecovery(msg.deviceId, ws.bufferedAmount);
            }
            break;
          }

          case 'cancel-input':
            generation++;
            break;
          case 'context':
          case 'launch_app':
          case 'tap':
          case 'swipe':
          case 'key':
          case 'text': {
            const epoch = generation;
            const expires = Date.now() + (msg.replay ? 18000 : 3000);
            const targets = [msg.deviceId];
            await Promise.all(targets.map(async id => {
              const session = activeSessions.get(id);
              const valid = () => Date.now() < expires && active() && activeSessions.get(id) === session &&
                (!msg.replay || epoch === generation) && !session?.videoSocket?.destroyed;
              const reply = (data: object) => {
                if (ws.readyState === WebSocket.OPEN)
                  ws.send(JSON.stringify({ type: 'input-result', requestId: msg.requestId, deviceId: id, action: msg.type, ...data }));
              };
              try {
                if (session?.wireless) {
                  if (!session.width || !session.height || !valid()) throw Error('Start mirroring this device first');
                  if (msg.type === 'context') {
                    const ctx = await wifiIngest.requestFromPhone(id, 'context');
                    reply({ ctx });
                    return;
                  }
                  const size = { width: session.width, height: session.height };
                  const step = { ...msg, keyCode: msg.code ?? msg.keyCode,
                    normX: msg.normX ?? msg.normX1, normY: msg.normY ?? msg.normY1 };
                  const action = step.normX == null && ['tap', 'swipe'].includes(msg.type) ? normalize(step, size) : step;
                  wifiIngest.sendInput(id, { type: msg.type, ...action });
                  reply({ wireless: true });
                  return;
                }
                await adb.ordered(id, async () => {
                  if (!session?.width || !session.height || !valid()) throw Error('Start mirroring this device first');
                  const size = { width: session.width, height: session.height };
                  const ctx = msg.record || msg.type === 'context' || msg.type === 'launch_app' ? await adb.context(id, !!msg.record) : undefined;
                  if (!valid()) throw Error('Input cancelled');
                  if (ctx) {
                    session.width = ctx.width;
                    session.height = ctx.height;
                  }
                  if (msg.type === 'launch_app') {
                    if (ctx?.locked !== false) throw Error('Unlock the device first');
                    await adb.launch(id, msg.packageName);
                  } else if (msg.type !== 'context') {
                    const step = { ...msg, keyCode: msg.code ?? msg.keyCode,
                      normX: msg.normX ?? msg.normX1, normY: msg.normY ?? msg.normY1 };
                    if (msg.record && (!ctx?.packageName || ctx.locked !== false))
                      throw Error('Cannot verify unlocked foreground app');
                    const action = step.normX == null ? normalize(step, size) : step;
                    if (!msg.replay && !msg.record && session.nativeTouch && session.videoSize &&
                        session.control?.writable && !session.control.connecting && ['tap','swipe'].includes(msg.type)) {
                      const video = session.videoSize;
                      const rotated = (video.width > video.height) !== (size.width > size.height);
                      await sendGesture(session.control, action, rotated ? {width:video.height,height:video.width} : video);
                      reply({ native: true });
                      return;
                    }
                    await adb.execute(id, action, ctx || size, !!msg.replay, valid);
                  }
                  reply({ ctx });
                });
              } catch (error) {
                reply({ error: (error as Error).message });
              }
            }));
            break;
          }

          case 'set-root-allowlist': {
            if (msg.deviceId && Array.isArray(msg.packages)) {
              const packages = adb.setRootAllowlist(msg.deviceId, msg.packages);
              ws.send(JSON.stringify({ type: 'root-allowlist-updated', deviceId: msg.deviceId, packages }));
            }
            break;
          }

          case 'adb-action': {
            if (msg.deviceId && typeof msg.adbNamespace === 'string' && Array.isArray(msg.adbArgs)) {
              try {
                const output = await adb.runDynamicAdb(msg.deviceId, msg.adbNamespace, msg.adbArgs);
                ws.send(JSON.stringify({ type: 'input-result', requestId: msg.requestId, deviceId: msg.deviceId, action: 'adb_action', output }));
              } catch (err) {
                ws.send(JSON.stringify({ type: 'input-result', requestId: msg.requestId, deviceId: msg.deviceId, action: 'adb_action', error: (err as Error).message }));
              }
            }
            break;
          }

          // Feature #3: Context-Aware Game Detection
          case 'check-game-mode': {
            const session = activeSessions.get(msg.deviceId);
            if (session?.wireless) break;
            if (session?.width && session.height) {
              const size = await adb.getDeviceScreenSize(msg.deviceId, {width: session.width, height: session.height});
              Object.assign(session, size);
              ws.send(JSON.stringify({ type: 'display', deviceId: msg.deviceId, ...size }));
            }
            if (msg.deviceId) {
              const pkg = await adb.getForegroundPackage(msg.deviceId);
              let isGame = false;
              if (pkg) {
                isGame = await adb.isPackageGame(msg.deviceId, pkg);
              }
              ws.send(JSON.stringify({
                type: 'game-mode-status',
                deviceId: msg.deviceId,
                package: pkg || 'none',
                isGame
              }));
            }
            break;
          }

          // Latency Measurement Ping / Pong
          case 'ping': {
            ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
            break;
          }

          // Feature #1: Audio Routing Toggle (PC vs Phone Speaker)
          case 'set-audio-stream': {
            const session = activeSessions.get(msg.deviceId);
            if (!session || typeof msg.enabled !== 'boolean') return;
            if (session.wireless) {
              session.audioEnabled = msg.enabled;
              wifiIngest.startStream(msg.deviceId, msg.enabled);
              break;
            }
            if (!msg.enabled) session.audioEnabled = false;
            await start(msg.deviceId, !!session.nativeTouch, msg.enabled);
            break;
          }

          // Feature #6: Hardware State Mocking (Battery & Airplane Mode)
          case 'set-battery-mock': {
            if (msg.deviceId && typeof msg.level === 'number') {
              const unplug = msg.unplug ?? true;
              await adb.setBatteryMock(msg.deviceId, msg.level, unplug);
              ws.send(JSON.stringify({
                type: 'hardware-mock-updated',
                deviceId: msg.deviceId,
                batteryLevel: msg.level,
                isUnplugged: unplug,
              }));
            }
            break;
          }

          case 'reset-battery-mock': {
            if (msg.deviceId) {
              await adb.resetBatteryMock(msg.deviceId);
              ws.send(JSON.stringify({
                type: 'hardware-mock-reset',
                deviceId: msg.deviceId,
              }));
            }
            break;
          }

          case 'set-airplane-mode': {
            if (msg.deviceId && typeof msg.enabled === 'boolean') {
              await adb.setAirplaneMode(msg.deviceId, msg.enabled);
              ws.send(JSON.stringify({
                type: 'airplane-mode-updated',
                deviceId: msg.deviceId,
                airplaneMode: msg.enabled,
              }));
            }
            break;
          }

          // Feature #7: Auto-Wake & Keep-Awake Guard
          case 'auto-wake-device': {
            if (msg.deviceId) {
              await adb.wakeDevice(msg.deviceId);
            }
            break;
          }

          case 'set-keep-awake': {
            if (msg.deviceId && typeof msg.stayAwake === 'boolean') {
              await adb.setKeepAwake(msg.deviceId, msg.stayAwake);
            }
            break;
          }
        }
      } catch {
        access.audit('rejected');
        lock();
      }
    });

  async function stopSession(deviceId: string) {
    const session = activeSessions.get(deviceId);
    if (!session) return;
    activeSessions.delete(deviceId);
    if (session.wireless) {
      if (access.current === auth) wifiIngest.stopStream(deviceId);
      access.audit('stream-stop');
      return;
    }
    session.control?.destroy();
    session.videoSocket?.destroy();
    if (session.audioSocket) access.audit('capture-off');
    session.audioSocket?.destroy();
    session.serverProc.kill();
    access.audit('stream-stop');
    const replacement = activeSessionsRef?.get(deviceId);
    if (replacement?.forwardPort !== session.forwardPort)
      await adb.removeForward(deviceId,session.forwardPort);
    if (!activeSessionsRef?.has(deviceId) && session.audioEnabled)
      await adb.unmuteDeviceSpeaker(deviceId);
  }

  function connectControl(session: StreamSession) {
    if (!session.nativeTouch || !active() || activeSessions.get(session.deviceId) !== session) return;
    const control = net.connect(session.forwardPort, '127.0.0.1');
    session.control = control;
    control.setNoDelay(true);
    control.resume();
    control.on('error', () => {});
  }

  function connectToScrcpyVideo(deviceId:string,port:number) {
    const socket = new net.Socket();
    socket.setNoDelay(true);

    const session = activeSessions.get(deviceId);
    if (!session) return;
    session.videoSocket = socket;
    const current = () => active() && activeSessions.get(deviceId) === session && auth.devices.has(deviceId);

    let buffer = Buffer.alloc(0);
    let state: 'DUMMY' | 'CODEC_METADATA' | 'PACKET_HEADER' | 'PACKET_PAYLOAD' = 'DUMMY';
    let currentPts = 0n;
    let currentPacketSize = 0;
    let currentIsKeyFrame = false;
    let currentIsConfig = false;

    socket.connect(port, '127.0.0.1', () => {
      // Connect to audio socket sequentially as required by scrcpy-server protocol
      setTimeout(() => {
        if (activeSessions.get(deviceId) !== session) return;
        if (session.audioEnabled) connectToScrcpyAudio(deviceId,port);
        else connectControl(session);
      }, 150);
    });

    socket.on('data', async (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      let processing = true;
      while (processing) {
        switch (state) {
          case 'DUMMY': {
            if (buffer.length >= 1) {
              buffer = buffer.subarray(1);
              state = 'CODEC_METADATA';
            } else {
              processing = false;
            }
            break;
          }

          case 'CODEC_METADATA': {
            if (buffer.length >= 12) {
              const codecId = buffer.subarray(0, 4).toString('utf8');
              const width = buffer.readUInt32BE(4);
              const height = buffer.readUInt32BE(8);

              // Query physical display resolution (e.g. 1080x2373)
              socket.pause();
              const physical = await adb.getDeviceScreenSize(deviceId, { width, height });
              if (!current()) return;
              socket.resume();
              if (session) {
                session.videoSize = {width,height};
                session.width = physical.width || width;
                session.height = physical.height || height;
              }


              const metaMsg = JSON.stringify({
                type: 'meta',
                deviceId,
                codec: codecId,
                width,
                height,
                physicalWidth: physical.width,
                physicalHeight: physical.height,
              });

              if (current()) ws.send(metaMsg);

              buffer = buffer.subarray(12);
              state = 'PACKET_HEADER';
            } else {
              processing = false;
            }
            break;
          }

          case 'PACKET_HEADER': {
            if (buffer.length >= 12) {
              const ptsBigInt = buffer.readBigUInt64BE(0);
              currentIsConfig = (ptsBigInt & (1n << 63n)) !== 0n;
              currentIsKeyFrame = (ptsBigInt & (1n << 62n)) !== 0n;
              currentPts = ptsBigInt & ~(3n << 62n);

              currentPacketSize = buffer.readUInt32BE(8);
              buffer = buffer.subarray(12);
              state = 'PACKET_PAYLOAD';
            } else {
              processing = false;
            }
            break;
          }

          case 'PACKET_PAYLOAD': {
            if (buffer.length >= currentPacketSize) {
              const payload = buffer.subarray(0, currentPacketSize);
              buffer = buffer.subarray(currentPacketSize);

              const devIdBuf = Buffer.from(deviceId, 'ascii');
              const idLen = devIdBuf.length;
              const flags = (currentIsKeyFrame ? 1 : 0) | (currentIsConfig ? 2 : 0);

              // Embed deviceId in binary frame for parallel multi-device streaming
              // [0]: 0x01 (Video packet)
              // [1]: idLen (Device ID string byte length)
              // [2 .. 2+idLen-1]: Device ID ASCII
              // [2+idLen]: flags (bit 0 = keyframe, bit 1 = config)
              // [3+idLen .. 10+idLen]: PTS (8 bytes BigUInt64)
              // [11+idLen ..]: NALU payload
              const msg = Buffer.alloc(11 + idLen + payload.length);
              msg[0] = 0x01;
              msg[1] = idLen;
              devIdBuf.copy(msg, 2);
              msg[2 + idLen] = flags;
              msg.writeBigUInt64BE(currentPts, 3 + idLen);
              payload.copy(msg, 11 + idLen);

              if (current()) ws.send(msg);

              state = 'PACKET_HEADER';
            } else {
              processing = false;
            }
            break;
          }
        }
      }
    });

    socket.on('error', () => {});

    socket.on('close', () => {
      if (current()) end(deviceId);
    });
  }

  function connectToScrcpyAudio(deviceId:string,port:number) {
    const socket = new net.Socket();
    socket.setNoDelay(true);

    const session = activeSessions.get(deviceId);
    if (session) {
      session.audioSocket = socket;
    }

    let buffer = Buffer.alloc(0);
    let state: 'CODEC_METADATA' | 'PACKET_HEADER' | 'PACKET_PAYLOAD' = 'CODEC_METADATA';
    let currentPts = 0n;
    let currentPacketSize = 0;

    socket.connect(port, '127.0.0.1', () => {
      if (session) connectControl(session);
    });

    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      let processing = true;
      while (processing) {
        switch (state) {
          case 'CODEC_METADATA': {
            if (buffer.length >= 4) {
              const audioCodec = buffer.subarray(0, 4).toString('utf8');
              buffer = buffer.subarray(4);
              state = 'PACKET_HEADER';
            } else {
              processing = false;
            }
            break;
          }

          case 'PACKET_HEADER': {
            if (buffer.length >= 12) {
              const ptsBigInt = buffer.readBigUInt64BE(0);
              currentPts = ptsBigInt & ~(3n << 62n);
              currentPacketSize = buffer.readUInt32BE(8);
              buffer = buffer.subarray(12);
              state = 'PACKET_PAYLOAD';
            } else {
              processing = false;
            }
            break;
          }

          case 'PACKET_PAYLOAD': {
            if (buffer.length >= currentPacketSize) {
              const payload = buffer.subarray(0, currentPacketSize);
              buffer = buffer.subarray(currentPacketSize);

              if (session?.audioEnabled && active() && activeSessions.get(deviceId) === session && auth.devices.has(deviceId)) {
                const devIdBuf = Buffer.from(deviceId, 'ascii');
                const idLen = devIdBuf.length;

                // [0]: 0x02 (Audio packet)
                // [1]: idLen
                // [2 .. 2+idLen-1]: Device ID ASCII
                // [2+idLen .. 9+idLen]: PTS (8 bytes BigUInt64)
                // [10+idLen ..]: Raw PCM payload (16-bit signed LE stereo, 48000Hz)
                const msg = Buffer.alloc(10 + idLen + payload.length);
                msg[0] = 0x02;
                msg[1] = idLen;
                devIdBuf.copy(msg, 2);
                msg.writeBigUInt64BE(currentPts, 2 + idLen);
                payload.copy(msg, 10 + idLen);

                ws.send(msg);
              }

              state = 'PACKET_HEADER';
            } else {
              processing = false;
            }
            break;
          }
        }
      }
    });

    socket.on('error', () => {});
    socket.on('close', () => {
      if (session && activeSessions.get(deviceId) === session && session.audioEnabled) end(deviceId);
    });
  }
  });

  server.listen(PORT,'127.0.0.1', () => {
    console.info('Aether Mirror · Secure Mode · https://127.0.0.1:' + PORT);
  });
});

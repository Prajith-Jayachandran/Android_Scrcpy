import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import { hashRaw } from '@node-rs/argon2';
import type { IncomingMessage } from 'node:http';

export const profile = process.env.AETHER_PROFILE || path.join(os.homedir(), '.aether-mirror');
export const IDLE = 15 * 60_000;
export const MCP_TOKEN_TTL = 10 * 60_000;
const ABSOLUTE = 8 * 60 * 60_000;
const token = () => randomBytes(32).toString('base64url');
const derive = (root: Buffer, purpose: string) =>
  Buffer.from(hkdfSync('sha256', root, Buffer.alloc(0), 'aether/v1/' + purpose, 32));

function equal(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function tlsOptions(dir = profile) {
  const certPath = process.env.AETHER_CERT || path.join(dir,'localhost.pem');
  const keyPath = process.env.AETHER_KEY || path.join(dir,'localhost-key.pem');
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath))
    throw Error('Trusted HTTPS certificate required. Run npm run setup:tls after configuring mkcert, or supply AETHER_CERT and AETHER_KEY.');
  const cert = fs.readFileSync(certPath);
  if (process.platform !== 'win32' && (fs.statSync(keyPath).mode & 0o077))
    throw Error('Make the TLS key private (chmod 600).');
  const leaf = new X509Certificate(cert);
  if (!leaf.checkIP('127.0.0.1') || Date.parse(leaf.validTo) < Date.now() || Date.parse(leaf.validFrom) > Date.now())
    throw Error('Supply a current certificate valid for 127.0.0.1');
  return {
    cert, key: fs.readFileSync(keyPath), minVersion: 'TLSv1.3' as const,
    maxVersion: 'TLSv1.3' as const, ecdhCurve: 'X25519',
    ciphers: 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256',
  };
}

export function localRequest(req: IncomingMessage, host: string, requireOrigin: boolean) {
  const origin = req.headers.origin;
  return req.socket.remoteAddress === '127.0.0.1' && req.headers.host === host &&
    ((!requireOrigin && origin === undefined) || origin === 'https://' + host);
}

const MIRROR_ONLY_ACTIONS = new Set([
  'get-devices', 'ping', 'start-stream', 'stop-stream', 'create-wifi-pairing', 'request-recovery',
  'tap', 'swipe', 'key', 'text', 'cancel-input', 'activity', 'lock',
]);

export class DashboardSession {
  private readonly commandKey = derive(randomBytes(32), 'commands');
  private readonly bearer = token();
  private ticket = token();
  private sequence = 0;
  private readonly created = Date.now();
  private lastActivity = this.created;
  private revoked = false;
  private readonly mcpTokens = new Map<string, { token: string; expiresAt: number }>();
  readonly devices = new Set<string>();

  constructor(private readonly vault: Buffer, public readonly mirrorOnly = false) {}

  credentials() {
    return {
      ticket: this.ticket,
      bearer: this.mirrorOnly ? '' : this.bearer,
      command: this.commandKey.toString('base64'),
      vault: this.mirrorOnly ? '' : this.vault.toString('base64'),
    };
  }

  canPerform(action: string) {
    return !this.mirrorOnly || MIRROR_ONLY_ACTIONS.has(action);
  }

  valid(now = Date.now()) {
    return !this.revoked && now - this.created < ABSOLUTE &&
      now - this.lastActivity < (this.ticket ? 30_000 : IDLE);
  }

  pair(ticket: string) {
    if (!this.valid() || !this.ticket || !equal(this.ticket, ticket)) return false;
    this.ticket = '';
    return true;
  }

  authorized(header?: string) {
    return !this.mirrorOnly && this.valid() && !this.ticket && !!header && equal(header, 'Bearer ' + this.bearer);
  }

  /** Issues or rotates a per-device random MCP token with automatic TTL rotation. */
  issueMcpToken(deviceId: string, forceRotate = false, now = Date.now()) {
    if (this.mirrorOnly || !this.valid(now) || this.ticket || !deviceId || !/^[\w.-]{1,200}$/.test(deviceId)) {
      throw Error('Invalid session or device');
    }
    const existing = this.mcpTokens.get(deviceId);
    if (!forceRotate && existing && existing.expiresAt > now) {
      return { deviceId, token: existing.token, expiresAt: existing.expiresAt };
    }
    const next = { token: token(), expiresAt: now + MCP_TOKEN_TTL };
    this.mcpTokens.set(deviceId, next);
    return { deviceId, ...next };
  }

  resetMcpToken(deviceId: string, now = Date.now()) {
    if (this.mirrorOnly) throw Error('MCP disabled in mirror-only session');
    this.mcpTokens.delete(deviceId);
    return this.issueMcpToken(deviceId, true, now);
  }

  authorizeMcp(header?: string, now = Date.now()): { ok: boolean; deviceId?: string } {
    if (this.mirrorOnly || !this.valid(now) || this.ticket || !header?.startsWith('Bearer ')) return { ok: false };
    const provided = header.slice(7);
    if (!provided) return { ok: false };
    for (const [deviceId, entry] of this.mcpTokens.entries()) {
      if (entry.expiresAt <= now) {
        this.mcpTokens.delete(deviceId);
        continue;
      }
      if (equal(provided, entry.token)) return { ok: true, deviceId };
    }
    return { ok: false };
  }

  // Only signed user activity extends the idle timer. Polling and video cannot.
  command(raw: string) {
    if (!this.valid() || this.ticket) throw Error('Locked');
    const { n, body, mac } = JSON.parse(raw);
    if (n !== this.sequence + 1 || typeof body !== 'string' || typeof mac !== 'string')
      throw Error('Invalid sequence');
    const expected = createHmac('sha256', this.commandKey).update(n + '.' + body).digest('base64');
    if (!equal(expected, mac)) throw Error('Invalid signature');
    this.sequence = n;
    const msg = JSON.parse(body);
    if (!msg || typeof msg.type !== 'string') throw Error('Invalid command');
    if (msg.type === 'activity') this.lastActivity = Date.now();
    return msg;
  }

  revoke() {
    this.revoked = true;
    this.commandKey.fill(0);
    this.vault.fill(0);
    this.devices.clear();
    this.mcpTokens.clear();
  }
}

export class Access {
  current?: DashboardSession;
  private busy = false;
  private failures = 0;
  private retryAt = 0;
  private readonly account: string;
  private readonly setup: string;

  constructor(private readonly dir = profile) {
    fs.mkdirSync(dir,{ recursive:true, mode:0o700 });
    if (process.platform !== 'win32' && (fs.statSync(dir).mode & 0o077))
      throw Error('Make the Aether profile private (chmod 700).');
    this.account = path.join(dir, 'account.json');
    this.setup = path.join(dir, 'pairing.txt');
    this.clearMcpTokenFiles();
    // Remove the legacy pairing artifact after migration. New accounts use a
    // username/password bootstrap and never display a filesystem setup code.
    if (this.firstRun && fs.existsSync(this.setup)) fs.unlinkSync(this.setup);
  }

  get firstRun() { return !fs.existsSync(this.account); }

  writeMcpTokenFile(deviceId: string, mcpToken: string) {
    if (!/^[\w.-]{1,200}$/.test(deviceId) || deviceId.includes('..')) {
      throw Error('Invalid deviceId for MCP token file');
    }
    const file = path.join(this.dir, `mcp-${deviceId}.token`);
    fs.writeFileSync(file, mcpToken, { mode: 0o600 });
  }

  clearMcpTokenFiles() {
    try {
      for (const entry of fs.readdirSync(this.dir)) {
        if (/^mcp-[\w.-]+\.token$/.test(entry)) {
          fs.rmSync(path.join(this.dir, entry), { force: true });
        }
      }
    } catch {
      // Ignore cleanup errors on shutdown
    }
  }

  audit(event: 'unlocked'|'denied'|'locked'|'paired'|'rejected'|'capture-on'|'capture-off'|'stream-start'|'stream-stop'|'mcp-call'|'mcp-token-reset'|'root-inspect'|'wifi-paired'|'wifi-unpaired') {
    try {
      const file = path.join(this.dir, 'events.log');
      if (fs.existsSync(file) && fs.statSync(file).size > 512_000) fs.renameSync(file, file + '.1');
      fs.appendFileSync(file, new Date().toISOString() + ' ' + event + '\n', {mode:0o600});
    } catch { console.warn('Security event storage unavailable'); }
  }

  async unlock(username: string, password: string, mode: 'mirror' | 're' = 're') {
    if (this.busy || Date.now() < this.retryAt || this.current?.valid() || (mode !== 'mirror' && mode !== 're')) return;
    this.busy = true;
    try {
      if (typeof username !== 'string' || !/^[a-zA-Z0-9._-]{3,64}$/.test(username) ||
          typeof password !== 'string' || password.length < 12 || password.length > 256) return;
      const create = this.firstRun;
      const record = create ? null : JSON.parse(fs.readFileSync(this.account,'utf8'));
      const salt = create ? randomBytes(16) : Buffer.from(record.salt,'base64');
      if (salt.length !== 16) return;
      const root = await hashRaw(password,{algorithm:2,memoryCost:65536,timeCost:3,parallelism:1,outputLen:32,salt});
      try {
        const verifierKey = derive(root,'owner-verifier-v2');
        const verifier = createHmac('sha256',verifierKey).update(username).digest('base64');
        verifierKey.fill(0);
        const encoded = JSON.stringify({version:2,username,salt:salt.toString('base64'),verifier});
        if (create) {
          fs.writeFileSync(this.account,encoded,{flag:'wx',mode:0o600});
        } else {
          if (typeof record.username !== 'string' || typeof record.verifier !== 'string' ||
              !equal(record.username,username)) return;
          if (record.version === 2) {
            if (!equal(record.verifier,verifier)) return;
          } else {
            // Validate both original fields before replacing the legacy record.
            if (record.version !== undefined || typeof record.passwordHash !== 'string' ||
                !equal(record.verifier,derive(root,'verifier').toString('base64'))) return;
            const legacy = createHash('sha512').update(salt).update(username).update('\0').update(password).digest('base64');
            if (!equal(record.passwordHash,legacy)) return;
            const tmp = this.account + '.' + token() + '.tmp';
            fs.writeFileSync(tmp,encoded,{flag:'wx',mode:0o600,flush:true});
            try { fs.renameSync(tmp,this.account); }
            finally { fs.rmSync(tmp,{force:true}); }
          }
        }
        this.current?.revoke();
        this.clearMcpTokenFiles();
        this.current = mode === 'mirror' ? new DashboardSession(Buffer.alloc(0),true) : new DashboardSession(derive(root,'vault'));
        this.failures = 0;
        this.audit('unlocked');
        return this.current.credentials();
      } finally { root.fill(0); }
    } finally {
      this.busy = false;
      if (!this.current?.valid()) {
        this.retryAt = Date.now() + Math.min(60_000, 500 * 2 ** Math.min(this.failures++,7));
        this.audit('denied');
      }
    }
  }
}

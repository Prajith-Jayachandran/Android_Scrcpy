import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import readline from 'node:readline';

const baseUrl = new URL(process.env.AETHER_URL || 'https://127.0.0.1:3000');
const profileDir = process.env.AETHER_PROFILE || path.join(os.homedir(), '.aether-mirror');
const certPath = process.env.AETHER_CERT || path.join(profileDir, 'localhost.pem');
const ca = fs.existsSync(certPath) ? fs.readFileSync(certPath) : undefined;

/**
 * Resolves the active MCP token dynamically on each request:
 * 1. If AETHER_MCP_DEVICE is set, reads ~/.aether-mirror/mcp-<deviceId>.token.
 * 2. Otherwise, if a single/latest mcp-*.token file exists in profileDir, reads it.
 * 3. Falls back to AETHER_MCP_TOKEN env var if present.
 */
export function resolveBridgeToken(
  dir = profileDir,
  deviceId = process.env.AETHER_MCP_DEVICE || '',
  envToken = process.env.AETHER_MCP_TOKEN || ''
): string {
  if (deviceId) {
    if (!/^[\w.-]{1,200}$/.test(deviceId) || deviceId.includes('..')) return '';
    const file = path.join(dir, `mcp-${deviceId}.token`);
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  }
  try {
    const entries = fs.readdirSync(dir)
      .filter(name => /^mcp-[\w.-]+\.token$/.test(name))
      .map(name => {
        const full = path.join(dir, name);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    if (entries.length > 0) {
      return fs.readFileSync(entries[0].full, 'utf8').trim();
    }
  } catch {
    // Ignore missing profile dir
  }
  return envToken;
}

/** Extracts deviceId from a JSON-RPC tools/call or resources/read request when AETHER_MCP_DEVICE is unset. */
export function extractTargetDeviceId(line: string): string {
  try {
    const msg = JSON.parse(line);
    const argId = msg?.params?.arguments?.deviceId;
    if (typeof argId === 'string' && /^[\w.-]{1,200}$/.test(argId)) return argId;
    const uri = msg?.params?.uri;
    if (typeof uri === 'string') {
      const m = uri.match(/^android:\/\/([\w.-]{1,200})\//);
      if (m) return m[1];
    }
  } catch {
    // Ignore non-JSON lines
  }
  return '';
}

function forwardJsonRpc(line: string) {
  if (!line.trim()) return;
  const requestedDevice = process.env.AETHER_MCP_DEVICE || extractTargetDeviceId(line);
  const token = resolveBridgeToken(profileDir, requestedDevice);
  const req = https.request(
    {
      hostname: baseUrl.hostname,
      port: baseUrl.port || 3000,
      path: '/mcp',
      method: 'POST',
      ca,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        'Authorization': `Bearer ${token}`,
        'Content-Length': Buffer.byteLength(line),
      },
    },
    (res) => {
      const contentType = res.headers['content-type'] || '';
      let buffer = '';
      res.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        if (contentType.includes('text/event-stream')) {
          const events = buffer.split(/\r?\n\r?\n/);
          buffer = events.pop() || '';
          for (const evt of events) {
            for (const l of evt.split(/\r?\n/)) {
              if (l.startsWith('data:')) {
                const payload = l.slice(5).trim();
                if (payload) process.stdout.write(payload + '\n');
              }
            }
          }
        }
      });
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          try {
            const parsedReq = JSON.parse(line);
            if (parsedReq.id !== undefined) {
              let msg = `HTTP ${res.statusCode}`;
              try {
                const errObj = JSON.parse(buffer);
                if (typeof errObj?.error === 'string') msg = errObj.error;
                else if (typeof errObj?.error?.message === 'string') msg = errObj.error.message;
              } catch {}
              process.stdout.write(JSON.stringify({
                jsonrpc: '2.0',
                id: parsedReq.id,
                error: { code: -32001, message: msg },
              }) + '\n');
              return;
            }
          } catch {}
        }
        if (!contentType.includes('text/event-stream') && buffer.trim()) {
          process.stdout.write(buffer.trim() + '\n');
        }
      });
    }
  );

  req.on('error', (err) => {
    try {
      const parsed = JSON.parse(line);
      if (parsed.id !== undefined) {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id,
          error: { code: -32000, message: `Aether Mirror unreachable: ${err.message}` },
        }) + '\n');
      }
    } catch {
      // Ignore malformed notification errors
    }
  });

  req.write(line);
  req.end();
}

if (require.main === module) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', forwardJsonRpc);
}

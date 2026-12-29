import { createHash } from 'node:crypto';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { AdbManager } from './adb';
import { Access, DashboardSession, localRequest, tlsOptions } from './security';
import { handleMcpHttpRequest, type McpBridgeHooks } from './mcp';

function json(res: ServerResponse, code: number, value: object) {
  res.writeHead(code, {'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify(value));
}

async function read(req: IncomingMessage, limit: number) {
  const length = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(length) || length < 1 || length > limit) throw Error('Invalid length');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > length) throw Error('Oversize');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function uploadTargets(id: string, session: DashboardSession) {
  if (!session.valid()) return [];
  if (id === 'all') return [...session.devices];
  return session.devices.has(id) ? [id] : [];
}

async function upload(req: IncomingMessage, session: DashboardSession, adb: AdbManager) {
  const data = await read(req, 128 * 1024 * 1024);
  const formData = await new Response(new Uint8Array(data), {
    headers: {'Content-Type':req.headers['content-type'] || ''}
  }).formData();
  const file = formData.get('file');
  const deviceId = formData.get('deviceId');
  if (!file || typeof file === 'string' || typeof deviceId !== 'string' ||
      !/^[\w.-]{1,180}$/.test(file.name) || file.name.startsWith('.')) throw Error('Invalid file');
  const targets = uploadTargets(deviceId, session);
  if (!targets.length) throw Error('Select a stream');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'aether-'));
  const dest = path.join(dir, file.name);
  try {
    fs.writeFileSync(dest, new Uint8Array(await file.arrayBuffer()), {mode:0o600,flag:'wx'});
    const results = await Promise.all(targets.map(async id => {
      if (!session.valid() || !session.devices.has(id)) return false;
      const result = /\.apk$/i.test(file.name) ? await adb.installApk(id,dest) : await adb.pushMedia(id,dest,file.name);
      return result.success;
    }));
    return results.every(Boolean);
  } finally {
    fs.rmSync(dest,{force:true});
    fs.rmdirSync(dir);
  }
}

const resources: Record<string,string> = {
  '/ocr/worker.min.js':'tesseract.js/dist/worker.min.js',
  '/ocr/eng.traineddata.gz':'@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
};
for (const variant of ['', '-simd','-relaxedsimd']) {
  const file = 'tesseract-core' + variant + '-lstm.wasm.js';
  resources['/ocr/' + file] = 'tesseract.js-core/' + file;
}

export interface Client extends WebSocket { access: DashboardSession }

export function gateway(port: number, dev: boolean, adb: AdbManager,
  handle: (req:IncomingMessage,res:ServerResponse) => Promise<unknown>,
  mcpHooks?: McpBridgeHooks) {
  const tls = tlsOptions();
  const scripts = dev ? "'unsafe-inline' 'unsafe-eval'" : [
    "'wasm-unsafe-eval'",
    ...Array.from(fs.readFileSync('.next/server/app/index.html','utf8').matchAll(/<script\b[^>]*>([^]*?)<\/script>/g),
      match => "'sha256-" + createHash('sha256').update(match[1]).digest('base64') + "'"),
  ].join(' ');
  const access = new Access();
  const host = '127.0.0.1:' + port;
  const wss = new WebSocketServer({ noServer:true, perMessageDeflate:false, maxPayload:64*1024 });
  const server = https.createServer(tls, async (req,res) => {
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Permissions-Policy','microphone=(), camera=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; img-src 'self' data: blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' wss://" + host + "; script-src 'self' " + scripts);
    const url = req.url || '';
    const post = req.method === 'POST';
    const isMcp = url === '/mcp' || url.startsWith('/mcp?');
    if (isMcp) {
      if (!localRequest(req, host, false)) return json(res, 403, {});
      const session = access.current;
      const mcpAuth = session?.authorizeMcp(req.headers.authorization);
      if (!mcpAuth?.ok || !mcpAuth.deviceId) return json(res, 401, { error: 'Invalid or expired MCP token' });
      try {
        const body = post ? JSON.parse((await read(req, 1024 * 1024)).toString('utf8')) : undefined;
        await handleMcpHttpRequest(req, res, { adb, access, hooks: mcpHooks, boundDeviceId: mcpAuth.deviceId }, body);
      } catch {
        if (!res.headersSent) json(res, 400, { error: 'Invalid MCP request' });
        else res.destroy();
      }
      return;
    }
    if (!localRequest(req,host,post)) return json(res,403,{});
    try {
      if (post && url === '/secure/unlock' && req.headers['content-type'] === 'application/json') {
        const {username, password, mode} = JSON.parse((await read(req,4096)).toString());
        if (mode !== 'mirror' && mode !== 're') return json(res,400,{});
        const result = await access.unlock(username,password,mode);
        return json(res,result ? 200 : 401,result || {});
      }
      if (post && url === '/secure/mcp-token' && req.headers['content-type'] === 'application/json') {
        const session = access.current;
        if (!session?.authorized(req.headers.authorization)) return json(res, 403, {});
        const { deviceId, reset } = JSON.parse((await read(req, 2048)).toString());
        if (typeof deviceId !== 'string' || !deviceId) return json(res, 400, { error: 'deviceId required' });
        const issued = reset ? session.resetMcpToken(deviceId) : session.issueMcpToken(deviceId);
        access.writeMcpTokenFile(issued.deviceId, issued.token);
        if (reset) access.audit('mcp-token-reset');
        return json(res, 200, issued);
      }
      if (post && url === '/api/upload') {
        const session = access.current;
        if (!session?.authorized(req.headers.authorization)) return json(res,403,{});
        const success = await upload(req,session,adb);
        return json(res,success ? 200 : 400,{success,message:success?'Transfer complete':'Transfer failed'});
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res,405,{});
      if (url === '/secure/status') return json(res,200,{setup:access.firstRun});
      if (Object.hasOwn(resources,url)) {
        const data = fs.readFileSync(path.resolve('node_modules',resources[url]));
        res.setHeader('Content-Type',url.endsWith('.js')?'application/javascript':'application/octet-stream');
        res.end(data);
        return;
      }
      await handle(req,res);
    } catch {
      if (!res.headersSent) json(res,400,{success:false,message:'Request unavailable'});
      else res.destroy();
    }
  });
  server.on('upgrade',(req,socket,head) => {
    const session = access.current;
    const [protocol, ticket, extra] = (req.headers['sec-websocket-protocol'] || '').split(/,\s*/);
    if (req.url !== '/ws' || !localRequest(req,host,true) || protocol !== 'aether.v1' ||
        extra !== undefined || !ticket || !session?.pair(ticket)) {
      socket.destroy();
      return;
    }
    if ('setNoDelay' in socket && typeof (socket as { setNoDelay?: (b: boolean) => void }).setNoDelay === 'function') {
      (socket as { setNoDelay: (b: boolean) => void }).setNoDelay(true);
    }
    wss.handleUpgrade(req,socket,head,client => {
      (client as Client).access = session;
      access.audit('paired');
      wss.emit('connection',client,req);
    });
  });
  return { server,wss,access };
}

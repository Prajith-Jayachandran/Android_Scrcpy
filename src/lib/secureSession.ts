type Credentials = { ticket:string; bearer:string; command:string; vault:string };
const utf8 = new TextEncoder();
const bytes = (s:string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
type Envelope = { iv: Uint8Array; data:ArrayBuffer };
let current: {bearer:string; key:CryptoKey; records:Map<string,string>} | undefined;
let writes = Promise.resolve();

async function index(name:string) {
  const hash = await crypto.subtle.digest('SHA-256',utf8.encode(name));
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

export async function seal(key:CryptoKey, name:string, value:string): Promise<Envelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:utf8.encode(name)},
    key,utf8.encode(value));
  return {iv,data};
}

export async function unseal(key:CryptoKey, name:string, record:Envelope) {
  const data = await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(record.iv),additionalData:utf8.encode(name)},
    key,record.data);
  return new TextDecoder().decode(data);
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve,reject) => {
    const req = indexedDB.open('aether-private-v1',1);
    req.onupgradeneeded = () => req.result.createObjectStore('records');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadVault(key:CryptoKey) {
  await writes;
  const db = await database();
  try {
    const rows = await new Promise<[string,Envelope][]>((resolve,reject) => {
      const tx = db.transaction('records');
      const store = tx.objectStore('records');
      const keys = store.getAllKeys(), data = store.getAll();
      tx.oncomplete = () => resolve(keys.result.map((k,i) => [String(k),data.result[i]]));
      tx.onabort = () => reject(tx.error);
    });
    const records = new Map<string,string>();
    for (const [id,record] of rows) {
      const [name,value] = JSON.parse(await unseal(key,id,record));
      if (await index(name) !== id) throw Error('Invalid record');
      records.set(name,value);
    }
    return records;
  } finally { db.close(); }
}

export function readPrivate(name:string) { return current?.records.get(name); }

export function writePrivate(name:string, value:string) {
  if (!current) throw Error('Locked');
  const {key,records} = current;
  records.set(name,value);
  writes = writes.then(async () => {
    const id = await index(name);
    const envelope = await seal(key,id,JSON.stringify([name,value]));
    const db = await database();
    try {
      await new Promise<void>((resolve,reject) => {
        const tx = db.transaction('records','readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.objectStore('records').put(envelope,id);
      });
    } finally { db.close(); }
  }).catch(() => { window.dispatchEvent(new Event('vault-error')); });
}

export function uploadHeader() {
  if (!current) throw Error('Locked');
  return { Authorization: 'Bearer ' + current.bearer };
}

export function forget() {
  current?.records.clear();
  current = undefined;
}

export async function fetchMcpToken(deviceId: string, reset = false): Promise<{ deviceId: string; token: string; expiresAt: number }> {
  if (!current) throw Error('Workspace locked');
  const res = await fetch('/secure/mcp-token', {
    method: 'POST',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + current.bearer,
    },
    body: JSON.stringify({ deviceId, reset }),
  });
  if (!res.ok) throw Error('Unable to issue MCP token');
  return res.json();
}

export async function unlock(username:string,password:string,mode:'mirror'|'re') {
  if (location.protocol !== 'https:') throw Error('Secure connection required');
  const response = await fetch('/secure/unlock',{method:'POST',cache:'no-store',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password,mode})});
  if (!response.ok) throw Error('Unavailable');
  const credentials: Credentials = await response.json();
  const command = await crypto.subtle.importKey('raw',bytes(credentials.command),
    {name:'HMAC',hash:'SHA-256'},false,['sign']);
  forget();
  if (mode === 're') {
    const key = await crypto.subtle.importKey('raw',bytes(credentials.vault),'AES-GCM',false,['encrypt','decrypt']);
    current = {key, bearer:credentials.bearer, records:await loadVault(key)};
  }
  return {command, ticket:credentials.ticket};
}

export type Connection = Awaited<ReturnType<typeof unlock>>;

export function connect({command,ticket}:Connection) {
  const ws = new WebSocket('wss://' + location.host + '/ws',['aether.v1',ticket]);
  const send = ws.send.bind(ws);
  let pending = Promise.resolve();
  let sequence = 0;
  // Serialize signing so rapid gestures cannot arrive out of order.
  ws.send = body => {
    if (typeof body !== 'string') throw Error('Expected a command');
    const n = ++sequence;
    pending = pending.then(async () => {
      const sig = await crypto.subtle.sign('HMAC',command,utf8.encode(n + '.' + body));
      const mac = btoa(String.fromCharCode(...new Uint8Array(sig)));
      if (ws.readyState === WebSocket.OPEN) send(JSON.stringify({n,body,mac}));
    }).catch(() => ws.close());
  };
  return ws;
}

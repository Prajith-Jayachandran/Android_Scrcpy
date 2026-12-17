const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {Access,DashboardSession,localRequest,IDLE} = require('../server/security.ts');
const {uploadTargets} = require('../server/gateway.ts');
const {seal,unseal} = require('../src/lib/secureSession.ts');
const newSession = () => new DashboardSession(crypto.randomBytes(32));

function command(key, n, payload) {
  const body = JSON.stringify(payload);
  const mac = crypto.createHmac('sha256', Buffer.from(key,'base64')).update(n+'.'+body).digest('base64');
  return JSON.stringify({body,n,mac});
}

test('local requests require exact host and origin', () => {
  const host = '127.0.0.1:3000';
  const request = {socket:{remoteAddress:'127.0.0.1'},headers:{host,origin:'https://'+host}};
  assert.equal(localRequest(request,host,true),true);
  assert.equal(localRequest({...request,socket:{remoteAddress:'192.0.2.1'}},host,true),false);
  for (const headers of [{host},{host,origin:'null'},{host,origin:'http://'+host},{host:'localhost',origin:'https://'+host}])
    assert.equal(localRequest({...request,headers},host,true),false);
});

test('one-time username bootstrap, SHA-512 record and separate session keys', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'aether-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const auth = new Access(dir);
  const password = crypto.randomBytes(24).toString('hex');
  const username = 'owner.test';
  assert.equal(await auth.unlock('wrong user',password),undefined);
  const owner = new Access(dir);
  const first = await owner.unlock(username,password);
  assert.ok(first && first.vault !== first.command);
  assert.equal(owner.firstRun,false);
  assert.equal(fs.existsSync(path.join(dir,'pairing.txt')),false);
  const account = JSON.parse(fs.readFileSync(path.join(dir,'account.json'),'utf8'));
  assert.equal(account.username,username);
  assert.match(account.passwordHash,/^[A-Za-z0-9+/]+=*$/);
  assert.equal(await owner.unlock(username,password),undefined);
  owner.current.revoke();
  assert.equal(await owner.unlock(username,password+'wrong'),undefined);
  const second = await new Access(dir).unlock(username,password);
  assert.equal(first.vault,second.vault);
  assert.notEqual(first.command,second.command);
  for (const file of ['account.json','events.log']) {
    const raw = fs.readFileSync(path.join(dir,file),'utf8');
    for (const secret of [password,...Object.values(first)]) assert.ok(!raw.includes(secret));
  }
});

test('ticket is single-use, bearer and device permissions are session scoped', () => {
  const a = newSession(), b = newSession();
  const {ticket,bearer} = a.credentials();
  assert.equal(a.authorized('Bearer '+bearer),false);
  assert.ok(!b.pair(ticket));
  assert.ok(a.pair(ticket));
  assert.ok(!a.pair(ticket));
  assert.ok(a.authorized('Bearer '+bearer));
  assert.ok(!b.authorized('Bearer '+bearer));
  a.devices.add('one');
  assert.deepEqual(uploadTargets('two',a),[]);
  assert.deepEqual(uploadTargets('all',a),['one']);
  assert.deepEqual(uploadTargets('all',b),[]);
  a.revoke();
  assert.ok(!a.authorized('Bearer '+bearer));
  assert.deepEqual(uploadTargets('one',a),[]);
});

test('signed commands bind body, session, sequence and expiry', () => {
  const session = newSession();
  const {command:key,ticket} = session.credentials();
  const first = command(key,1,{type:'ping'});
  assert.throws(()=>session.command(first));
  assert.equal(session.valid(Date.now()+31000),false);
  session.pair(ticket);
  assert.throws(()=>session.command(first.replace('ping','activity')));
  assert.throws(()=>session.command(command(newSession().credentials().command,1,{type:'ping'})));
  assert.equal(session.command(first).type,'ping');
  assert.throws(()=>session.command(first));
  assert.throws(()=>session.command(command(key,3,{type:'activity'})));
  assert.equal(session.valid(Date.now()+IDLE+1),false);
  session.revoke();
  assert.throws(()=>session.command(command(key,2,{type:'ping'})));
});

test('AES-GCM storage hides text, uses fresh nonces and authenticates the record name', async () => {
  const key = await crypto.webcrypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const value = 'private macro value';
  const a = await seal(key,'one',value);
  const b = await seal(key,'one',value);
  assert.notDeepEqual(a.iv,b.iv);
  assert.ok(!Buffer.from(a.data).includes(value));
  assert.equal(await unseal(key,'one',a),value);
  await assert.rejects(unseal(key,'two',a));
  new Uint8Array(a.data)[0] ^= 1;
  await assert.rejects(unseal(key,'one',a));
});

test('scrcpy disables audio and automatic clipboard capture until explicit consent', t => {
  const cp = require('node:child_process');
  const calls = [];
  t.mock.method(cp,'spawn',(_,args)=>{calls.push(args);return {}});
  const adb = new (require('../server/adb.ts').AdbManager)();
  adb.spawnServer('fake','00000001');
  adb.spawnServer('fake','00000002',false,true);
  assert.ok(calls[0].includes('audio=false'));
  assert.ok(calls[0].includes('clipboard_autosync=false'));
  assert.ok(!calls[0].includes('audio_source=playback'));
  assert.ok(calls[1].includes('audio=true'));
});

test('only physical USB entries are available for authorization', async t => {
  const cp = require('node:child_process');
  t.mock.method(cp,'execFile',(_,args,cb)=>cb(null,
    'List of devices attached\nphone device usb:1-1 transport_id:1\n192.0.2.1:5555 device transport_id:2\n'));
  const adb = new (require('../server/adb.ts').AdbManager)();
  assert.deepEqual((await adb.getDevices()).map(d=>d.id),['phone']);
});

test('signed release rejects changed application assets', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'aether-release-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const testDir = path.join(root,'profile');
  const previous = process.env.AETHER_PROFILE;
  process.env.AETHER_PROFILE = testDir;
  const release = require('../scripts/release.cjs');
  if (previous === undefined) delete process.env.AETHER_PROFILE;
  else process.env.AETHER_PROFILE = previous;
  if (process.env.AETHER_SIGNING_KEY || process.env.AETHER_VERIFY_KEY) return t.skip('External release keys configured');
  for (const name of ['dist/index.js','dist/release.cjs','dist/server.jsc','.next/server/main.js',
      '.next/static/app.js','.next/BUILD_ID','next.config.mjs','package.json','package-lock.json',
      'bin/scrcpy-server.jar','public/icon.svg','node_modules/tesseract.js/dist/worker.min.js',
      'node_modules/tesseract.js-core/runtime.js','node_modules/@tesseract.js-data/eng/4.0.0_best_int/data']) {
    const file = path.join(root,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'fixture');
  }
  release.signBuild(root);
  release.verifyBuild(root);
  fs.writeFileSync(path.join(root,'.next/static/app.js'),'changed fixture');
  assert.throws(()=>release.verifyBuild(root),/verification failed/);
});

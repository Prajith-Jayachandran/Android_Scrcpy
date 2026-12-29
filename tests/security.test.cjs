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

test('one-time username bootstrap, Argon2id record and separate session keys', async t => {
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
  assert.equal(account.version,2);
  assert.equal(account.passwordHash,undefined);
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

const makeProfile = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-sec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('mirror-only session enforces deny-by-default permissions and blocks MCP/uploads/RE', async t => {
  const dir = makeProfile(t);
  const access = new Access(dir);
  const creds = await access.unlock('analyst','CorrectHorseBattery99','mirror');
  assert.ok(creds && creds.ticket && creds.command);
  assert.equal(creds.bearer, '');
  assert.equal(creds.vault, '');

  const session = access.current;
  assert.ok(session && session.mirrorOnly);
  assert.ok(session.pair(creds.ticket));

  // Ordinary mirroring actions permitted (including explicit QR pairing & wireless recovery)
  for (const allowed of ['get-devices','ping','start-stream','stop-stream','create-wifi-pairing','request-recovery','tap','swipe','key','text','cancel-input','activity','lock']) {
    assert.equal(session.canPerform(allowed), true, allowed);
  }
  // Privileged / RE / mock actions denied by default
  for (const denied of ['adb-action','set-root-allowlist','set-battery-mock','reset-battery-mock','set-airplane-mode','toggle-audio','toggle-clipboard','launch_app','context']) {
    assert.equal(session.canPerform(denied), false, denied);
  }
  // Bearer uploads & MCP disabled
  assert.equal(session.authorized('Bearer ' + creds.bearer), false);
  assert.throws(() => session.issueMcpToken('phone-1'), /Invalid session or device/);
  assert.deepEqual(session.authorizeMcp('Bearer anything'), { ok: false });
});

test('mirror-only session rejects cross-origin/non-loopback requests and never overrides full auth', async t => {
  const dir = makeProfile(t);
  const access = new Access(dir);

  // Cross-origin & non-loopback POSTs must be rejected by localRequest
  assert.equal(localRequest({
    headers: { host: '127.0.0.1:3000', origin: 'https://evil.example' },
    socket: { remoteAddress: '127.0.0.1' },
  }, '127.0.0.1:3000', true), false);
  assert.equal(localRequest({
    headers: { host: '127.0.0.1:3000', origin: 'https://127.0.0.1:3000' },
    socket: { remoteAddress: '10.0.0.5' },
  }, '127.0.0.1:3000', true), false);

  // Full RE session cannot be downgraded or overwritten by a mirror login
  const full = await access.unlock('analyst', 'CorrectHorseBattery99');
  assert.ok(full);
  assert.equal(await access.unlock('analyst','CorrectHorseBattery99','mirror'), undefined);
  assert.equal(access.current.mirrorOnly, false);
});

test('session revocation and repeated mode switches isolate mirror and RE sessions', async t => {
  const dir = makeProfile(t);
  const access = new Access(dir);

  // 1. Enter mirror mode -> pair -> revoke
  const m1 = await access.unlock('analyst','CorrectHorseBattery99','mirror');
  assert.ok(m1);
  assert.ok(access.current.pair(m1.ticket));
  assert.equal(access.current.revoke(), undefined);
  assert.equal(access.current.valid(), false);

  // 2. Switch to Reverse Engineer (full auth) -> pair -> revoke
  const re1 = await access.unlock('analyst', 'CorrectHorseBattery99');
  assert.ok(re1 && re1.bearer);
  assert.ok(access.current.pair(re1.ticket));
  assert.equal(access.current.mirrorOnly, false);
  access.current.revoke();
  assert.equal(access.current.valid(), false);

  // 3. Switch back to mirror mode cleanly
  const m2 = await access.unlock('analyst','CorrectHorseBattery99','mirror');
  assert.ok(m2);
  assert.notEqual(m2.ticket, m1.ticket);
  assert.equal(access.current.mirrorOnly, true);
  assert.equal(access.current.revoke(), undefined);
});

test('mirror requires owner password and rejects invalid modes', async t => {
  const dir = makeProfile(t);
  const owner = new Access(dir);
  await owner.unlock('analyst','CorrectHorseBattery99','re');
  owner.current.revoke();
  for (const [password,mode] of [['','mirror'],['IncorrectPassword42','mirror'],['CorrectHorseBattery99','unknown']]) {
    const attempt = new Access(dir);
    assert.equal(await attempt.unlock('analyst',password,mode),undefined);
    assert.equal(attempt.current,undefined);
  }
});

test('legacy migration requires credentials and preserves the encrypted vault key', async t => {
  const dir = makeProfile(t);
  const file = path.join(dir,'account.json');
  const username = 'owner', password = crypto.randomBytes(24).toString('hex');
  const salt = crypto.randomBytes(16);
  const root = await require('@node-rs/argon2').hashRaw(password,{algorithm:2,memoryCost:65536,timeCost:3,parallelism:1,outputLen:32,salt});
  const key = name => Buffer.from(crypto.hkdfSync('sha256',root,Buffer.alloc(0),'aether/v1/'+name,32)).toString('base64');
  const passwordHash = crypto.createHash('sha512').update(salt).update(username).update('\0').update(password).digest('base64');
  const legacy = JSON.stringify({username,salt:salt.toString('base64'),passwordHash,verifier:key('verifier')});
  fs.writeFileSync(file,legacy,{mode:0o600});
  assert.equal(await new Access(dir).unlock(username,password+'wrong','mirror'),undefined);
  assert.equal(fs.readFileSync(file,'utf8'),legacy);
  const owner = new Access(dir);
  const mirror = await owner.unlock(username,password,'mirror');
  assert.equal(mirror.vault,'');
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).passwordHash,undefined);
  owner.current.revoke();
  assert.equal((await owner.unlock(username,password,'re')).vault,key('vault'));
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('validateWorkflowSteps accepts dynamic ai_goal and adb_action steps and rejects shell injection', () => {
  const { validateWorkflowSteps } = require('../server/mcp.ts');
  const valid = validateWorkflowSteps([
    { type: 'launch_app', packageName: 'com.example.app', delayMs: 200 },
    { type: 'ai_goal', goal: 'Dismiss any permission popup', delayMs: 300 },
    { type: 'adb_action', adbNamespace: 'am', adbArgs: ['force-stop', 'com.example.app'], delayMs: 100 },
  ]);
  assert.equal(valid.length, 3);
  assert.equal(valid[0].aiGenerated, true);
  assert.equal(valid[1].type, 'ai_goal');
  assert.equal(valid[2].adbNamespace, 'am');

  assert.throws(() => validateWorkflowSteps([
    { type: 'adb_action', adbNamespace: 'sh', adbArgs: ['-c', 'id'] },
  ]), /Disallowed adbNamespace/);

  assert.throws(() => validateWorkflowSteps([
    { type: 'adb_action', adbNamespace: 'am', adbArgs: ['start; rm -rf /'] },
  ]), /Invalid adbArgs/);
});

test('AdbManager enforces root allowlist, path sanitization, and dynamic adb_run safety', async () => {
  const { AdbManager } = require('../server/adb.ts');
  const adb = new AdbManager();

  assert.equal(adb.validatePackage('com.example.app'), 'com.example.app');
  assert.throws(() => adb.validatePackage('com.example;rm'), /Invalid Android package/);

  assert.equal(adb.sanitizeSubPath('shared_prefs/auth.xml'), 'shared_prefs/auth.xml');
  assert.throws(() => adb.sanitizeSubPath('../etc/passwd'), /Invalid or unsafe subpath/);
  assert.throws(() => adb.sanitizeSubPath('files;id'), /Invalid or unsafe subpath/);

  adb.setRootAllowlist('dev1', ['com.allowed.app']);
  assert.equal(adb.isPackageAllowed('dev1', 'com.allowed.app'), true);
  assert.equal(adb.isPackageAllowed('dev1', 'com.blocked.app'), false);

  await assert.rejects(
    () => adb.runDynamicAdb('dev1', 'sh', ['-c', 'ls']),
    /Disallowed ADB namespace/
  );
  await assert.rejects(
    () => adb.runDynamicAdb('dev1', 'pm', ['list', 'packages;id']),
    /Unsafe argument rejected/
  );
});

test('localRequest allows /mcp CLI clients without Origin only on loopback 127.0.0.1', () => {
  const { localRequest } = require('../server/security.ts');
  const host = '127.0.0.1:3000';
  assert.equal(localRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host } }, host, false), true);
  assert.equal(localRequest({ socket: { remoteAddress: '192.168.1.5' }, headers: { host } }, host, false), false);
  assert.equal(localRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'evil:3000' } }, host, false), false);
});

test('MCP tokens are per-device unique, rotate on TTL/reset, and enforce device scope', () => {
  const { DashboardSession, MCP_TOKEN_TTL } = require('../server/security.ts');
  const { assertDeviceScope } = require('../server/mcp.ts');
  const session = new DashboardSession(Buffer.alloc(32, 1));
  const { ticket } = session.credentials();
  assert.equal(session.pair(ticket), true);

  const t1 = session.issueMcpToken('phone-a');
  const t2 = session.issueMcpToken('phone-b');
  assert.notEqual(t1.token, t2.token);
  assert.deepEqual(session.authorizeMcp('Bearer ' + t1.token), { ok: true, deviceId: 'phone-a' });
  assert.deepEqual(session.authorizeMcp('Bearer ' + t2.token), { ok: true, deviceId: 'phone-b' });

  // Reset invalidates previous token for phone-a
  const t1Reset = session.resetMcpToken('phone-a');
  assert.notEqual(t1Reset.token, t1.token);
  assert.equal(session.authorizeMcp('Bearer ' + t1.token).ok, false);
  assert.deepEqual(session.authorizeMcp('Bearer ' + t1Reset.token), { ok: true, deviceId: 'phone-a' });

  // Expiry check
  assert.equal(session.authorizeMcp('Bearer ' + t1Reset.token, Date.now() + MCP_TOKEN_TTL + 1000).ok, false);

  // Device scope check
  assert.doesNotThrow(() => assertDeviceScope('phone-a', 'phone-a'));
  assert.throws(() => assertDeviceScope('phone-a', 'phone-b'), /scoped to device phone-a/);
});

test('Access manages 0600 per-device MCP token files and bridge resolves rotated tokens automatically', t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { Access } = require('../server/security.ts');
  const { resolveBridgeToken } = require('../server/mcp-bridge.ts');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-mcp-'));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const access = new Access(dir);
  access.writeMcpTokenFile('phone-a', 'tok-a-1');
  access.writeMcpTokenFile('phone-b', 'tok-b-1');

  assert.equal(resolveBridgeToken(dir, 'phone-a', ''), 'tok-a-1');
  assert.equal(resolveBridgeToken(dir, 'phone-b', ''), 'tok-b-1');

  // Rotate phone-a token
  access.writeMcpTokenFile('phone-a', 'tok-a-2');
  assert.equal(resolveBridgeToken(dir, 'phone-a', ''), 'tok-a-2');

  // Reject traversal
  assert.throws(() => access.writeMcpTokenFile('../evil', 'bad'), /Invalid deviceId/);
  assert.equal(resolveBridgeToken(dir, '../evil', ''), '');

  // Clear on lock/exit
  access.clearMcpTokenFiles();
  assert.equal(resolveBridgeToken(dir, 'phone-a', ''), '');

  // Bridge extracts target deviceId from JSON-RPC tool/resource requests
  const { extractTargetDeviceId } = require('../server/mcp-bridge.ts');
  assert.equal(extractTargetDeviceId(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'get_context', arguments: { deviceId: 'phone-b' } },
  })), 'phone-b');
  assert.equal(extractTargetDeviceId(JSON.stringify({
    jsonrpc: '2.0', id: 2, method: 'resources/read',
    params: { uri: 'android://phone-a/logcat' },
  })), 'phone-a');
});

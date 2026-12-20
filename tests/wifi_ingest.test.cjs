'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('WifiIngestManager issues single-use expiring pairing tokens and clears on revokeAll', () => {
  const { WifiIngestManager } = require('../server/wifi-ingest.ts');
  const mgr = new WifiIngestManager(3443);

  const now = 1_000_000;
  const info = mgr.createPairing(now);
  assert.equal(info.port, 3443);
  assert.ok(info.pairingToken.length >= 20);
  assert.equal(info.expiresAt, now + 120_000);

  // Expired token rejected
  assert.equal(mgr.consumePairingToken(info.pairingToken, now + 120_001), false);

  // Fresh token works once, then is consumed
  const info2 = mgr.createPairing(now);
  assert.equal(mgr.consumePairingToken(info2.pairingToken, now + 1000), true);
  assert.equal(mgr.consumePairingToken(info2.pairingToken, now + 1001), false);

  // revokeAll clears pending pairings
  const info3 = mgr.createPairing(now);
  mgr.revokeAll();
  assert.equal(mgr.consumePairingToken(info3.pairingToken, now + 1000), false);
});

test('buildTaggedVideoFrame and buildTaggedAudioFrame match Aether Mirror binary framing', () => {
  const { buildTaggedVideoFrame, buildTaggedAudioFrame } = require('../server/wifi-ingest.ts');
  const devId = 'wifi-CPH2689_1234';
  const pts = Buffer.alloc(8);
  pts.writeBigUInt64BE(123456n, 0);
  const nalu = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65]);

  const vFrame = buildTaggedVideoFrame(devId, 0x03, pts, nalu);
  assert.equal(vFrame[0], 0x01);
  assert.equal(vFrame[1], devId.length);
  assert.equal(vFrame.subarray(2, 2 + devId.length).toString('ascii'), devId);
  assert.equal(vFrame[2 + devId.length], 0x03);
  assert.equal(vFrame.readBigUInt64BE(3 + devId.length), 123456n);
  assert.deepEqual(vFrame.subarray(11 + devId.length), nalu);

  const pcm = Buffer.from([0x10, 0x20, 0x30, 0x40]);
  const aFrame = buildTaggedAudioFrame(devId, pts, pcm);
  assert.equal(aFrame[0], 0x02);
  assert.equal(aFrame[1], devId.length);
  assert.equal(aFrame.subarray(2, 2 + devId.length).toString('ascii'), devId);
  assert.equal(aFrame.readBigUInt64BE(2 + devId.length), 123456n);
  assert.deepEqual(aFrame.subarray(10 + devId.length), pcm);
});

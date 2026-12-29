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

test('FrameCongestionGate preserves quality when healthy, defers IDR until drain, retries dropped recovery IDR, and clears on restart', () => {
  const { FrameCongestionGate, buildTaggedVideoFrame } = require('../server/wifi-ingest.ts');
  const gate = new FrameCongestionGate(131_072, 524_288, 400, 600);
  const devId = 'wifi-CPH2689_1234';
  const pts = Buffer.alloc(8);
  const cfg = buildTaggedVideoFrame(devId, 0x02, pts, Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67]));
  const key = buildTaggedVideoFrame(devId, 0x01, pts, Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65]));
  const delta = buildTaggedVideoFrame(devId, 0x00, pts, Buffer.from([0x00, 0x00, 0x00, 0x01, 0x41]));

  // 1. Healthy path: 0 drops
  let t = 10_000;
  assert.deepEqual(gate.evaluate(devId, cfg, 0, t), { forward: true, requestKeyframe: false });
  assert.deepEqual(gate.evaluate(devId, key, 1024, t + 16), { forward: true, requestKeyframe: false });
  assert.deepEqual(gate.evaluate(devId, delta, 8192, t + 32), { forward: true, requestKeyframe: false });
  assert.equal(gate.getMetrics(devId).droppedDeltas, 0);

  // 2. Sustained overload (>128 KB): drops deltas WITHOUT piling IDRs into a full queue
  assert.deepEqual(gate.evaluate(devId, delta, 200_000, t + 100), { forward: false, requestKeyframe: false });
  assert.deepEqual(gate.evaluate(devId, delta, 220_000, t + 150), { forward: false, requestKeyframe: false });
  assert.equal(gate.getMetrics(devId).awaitingKeyframe, true);
  assert.equal(gate.getMetrics(devId).pendingRecovery, true);
  assert.equal(gate.getMetrics(devId).keyframeRequests, 0);

  // 3. Queue drains below highWater: emits 1 rate-limited recovery keyframe request
  assert.deepEqual(gate.evaluate(devId, delta, 16_000, t + 500), { forward: false, requestKeyframe: true });
  assert.equal(gate.getMetrics(devId).keyframeRequests, 1);
  assert.equal(gate.getMetrics(devId).pendingRecovery, false);

  // 4. Config packet is always forwarded even while awaiting keyframe
  assert.deepEqual(gate.evaluate(devId, cfg, 16_000, t + 520), { forward: true, requestKeyframe: false });

  // 5. Recovery keyframe was lost -> retry fires after retryTimeoutMs (600ms)
  assert.deepEqual(gate.evaluate(devId, delta, 16_000, t + 800), { forward: false, requestKeyframe: false });
  assert.deepEqual(gate.evaluate(devId, delta, 16_000, t + 1150), { forward: false, requestKeyframe: true });
  assert.equal(gate.getMetrics(devId).recoveryRetries, 1);
  assert.equal(gate.getMetrics(devId).keyframeRequests, 2);

  // 6. Clean keyframe arrives -> full recovery
  assert.deepEqual(gate.evaluate(devId, key, 16_000, t + 1200), { forward: true, requestKeyframe: false });
  assert.equal(gate.getMetrics(devId).awaitingKeyframe, false);
  assert.deepEqual(gate.evaluate(devId, delta, 4096, t + 1216), { forward: true, requestKeyframe: false });

  // 7. Stream restart clears per-stream state
  gate.clear(devId);
  assert.equal(gate.getMetrics(devId), undefined);
});

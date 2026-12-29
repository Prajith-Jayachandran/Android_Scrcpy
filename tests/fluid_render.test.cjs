'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

function createMockHarness() {
  let timeMs = 0;
  let hidden = false;
  let nextRafId = 1;
  const rafQueue = new Map();
  const frames = [];

  const makeCanvas = (connected = true) => {
    let w = 0;
    let h = 0;
    let resizeCount = 0;
    const drawn = [];
    const ctx = {
      drawImage(frame) {
        drawn.push(frame);
      },
    };
    return {
      isConnected: connected,
      get width() { return w; },
      set width(v) { if (v !== w) { w = v; resizeCount++; } },
      get height() { return h; },
      set height(v) { if (v !== h) { h = v; resizeCount++; } },
      getContext() { return ctx; },
      get resizeCount() { return resizeCount; },
      drawn,
    };
  };

  const makeFrame = (displayWidth = 1080, displayHeight = 2340) => {
    const f = {
      displayWidth,
      displayHeight,
      closeCount: 0,
      close() {
        this.closeCount++;
      },
    };
    frames.push(f);
    return f;
  };

  const { FluidRenderEngine } = require('../src/lib/fluidRenderEngine.ts');
  const engine = new FluidRenderEngine({
    now: () => timeMs,
    requestFrame: (cb) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      rafQueue.delete(id);
    },
    isHidden: () => hidden,
    staleFrameMs: 250,
  });

  const tickRaf = (advanceMs = 16.6667) => {
    timeMs += advanceMs;
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of entries) {
      cb(timeMs);
    }
  };

  return {
    engine,
    makeCanvas,
    makeFrame,
    tickRaf,
    frames,
    rafQueue,
    setTime: (t) => { timeMs = t; },
    setHidden: (v) => { hidden = v; },
  };
}

test('FluidRenderEngine healthy 60fps draws every frame once with zero drops', () => {
  const h = createMockHarness();
  const canvas = h.makeCanvas(true);
  h.engine.attachCanvas('usb-1', canvas);

  for (let i = 0; i < 60; i++) {
    const f = h.makeFrame(1080, 2340);
    h.engine.submitDecodedFrame('usb-1', f);
    h.tickRaf(1000 / 60);
  }

  const fps = h.engine.sampleFpsWindow();
  const metrics = h.engine.getMetrics('usb-1');
  assert.equal(metrics.drawnFrames, 60);
  assert.equal(metrics.droppedFrames, 0);
  assert.equal(fps['usb-1'], 60);
  assert.equal(canvas.drawn.length, 60);
  // Resized only once (width + height on first frame)
  assert.equal(canvas.resizeCount, 2);
  assert.ok(h.frames.every((f) => f.closeCount === 1));
  h.engine.dispose();
});

test('FluidRenderEngine burst recovery overwrites stale frames and closes every frame exactly once', () => {
  const h = createMockHarness();
  const canvas = h.makeCanvas(true);
  h.engine.attachCanvas('wifi-1', canvas);

  const burst = Array.from({ length: 5 }, () => h.makeFrame(544, 1184));
  for (const f of burst) {
    h.engine.submitDecodedFrame('wifi-1', f);
  }
  // Only 1 RAF scheduled despite 5 frames
  assert.equal(h.rafQueue.size, 1);
  // First 4 frames already closed on overwrite; newest awaits RAF
  assert.deepEqual(burst.map((f) => f.closeCount), [1, 1, 1, 1, 0]);

  h.tickRaf(16);
  const metrics = h.engine.getMetrics('wifi-1');
  assert.equal(metrics.drawnFrames, 1);
  assert.equal(metrics.droppedReplaced, 4);
  assert.equal(canvas.drawn.length, 1);
  assert.equal(canvas.drawn[0], burst[4]);
  assert.deepEqual(burst.map((f) => f.closeCount), [1, 1, 1, 1, 1]);
  h.engine.dispose();
});

test('FluidRenderEngine isolates multiple devices, handles detached canvases, and resizes only on dimension change', () => {
  const h = createMockHarness();
  const c1 = h.makeCanvas(true);
  const c2 = h.makeCanvas(true);
  h.engine.attachCanvas('usb-1', c1);
  h.engine.attachCanvas('wifi-2', c2);

  h.engine.submitDecodedFrame('usb-1', h.makeFrame(1080, 2340));
  h.engine.submitDecodedFrame('wifi-2', h.makeFrame(544, 1184));
  h.tickRaf(16);

  assert.equal(c1.width, 1080);
  assert.equal(c2.width, 544);
  assert.equal(c1.resizeCount, 2);
  assert.equal(c2.resizeCount, 2);

  // Detach c2 before next frame: c2 drops safely while c1 continues drawing
  c2.isConnected = false;
  h.engine.submitDecodedFrame('usb-1', h.makeFrame(1080, 2340));
  h.engine.submitDecodedFrame('wifi-2', h.makeFrame(544, 1184));
  h.tickRaf(16);

  assert.equal(h.engine.getMetrics('usb-1').drawnFrames, 2);
  assert.equal(c1.resizeCount, 2); // No redundant resize when dimensions unchanged
  assert.equal(h.engine.getMetrics('wifi-2').droppedDetached, 1);
  assert.ok(h.frames.every((f) => f.closeCount === 1));
  h.engine.dispose();
});

test('FluidRenderEngine closes queued frames on visibility hidden and cancels RAF on dispose', () => {
  const h = createMockHarness();
  const canvas = h.makeCanvas(true);
  h.engine.attachCanvas('wifi-1', canvas);

  const pending = h.makeFrame(544, 1184);
  h.engine.submitDecodedFrame('wifi-1', pending);
  assert.equal(h.rafQueue.size, 1);

  h.setHidden(true);
  h.engine.handleVisibilityChange(true);
  assert.equal(h.rafQueue.size, 0);
  assert.equal(pending.closeCount, 1);
  assert.equal(h.engine.getMetrics('wifi-1').droppedStale, 1);

  // Submitting while hidden immediately closes and does not schedule RAF
  const hiddenFrame = h.makeFrame(544, 1184);
  h.engine.submitDecodedFrame('wifi-1', hiddenFrame);
  assert.equal(hiddenFrame.closeCount, 1);
  assert.equal(h.rafQueue.size, 0);

  // Unhidden frame queued then disposed before RAF
  h.setHidden(false);
  const tailFrame = h.makeFrame(544, 1184);
  h.engine.submitDecodedFrame('wifi-1', tailFrame);
  assert.equal(h.rafQueue.size, 1);
  h.engine.dispose();
  assert.equal(h.rafQueue.size, 0);
  assert.equal(tailFrame.closeCount, 1);
});

test('Dashboard scopes streaming-perf-active class to active streamingDeviceIds and disables backdrop-filter', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const pageSrc = fs.readFileSync(path.join(__dirname, '../src/app/page.tsx'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(__dirname, '../src/app/globals.css'), 'utf8');
  const viewerSrc = fs.readFileSync(path.join(__dirname, '../src/components/ScreenViewer.tsx'), 'utf8');

  assert.match(pageSrc, /streamingDeviceIds\.size > 0/);
  assert.match(pageSrc, /streaming-perf-active/);
  assert.match(cssSrc, /\.streaming-perf-active \.ultra-glass[\s\S]*?backdrop-filter:\s*none\s*!important/);
  assert.match(cssSrc, /\.streaming-perf-active \.ultra-glass-card::after[\s\S]*?display:\s*none\s*!important/);
  assert.match(cssSrc, /\.streaming-perf-active \.streaming-glare-overlay[\s\S]*?display:\s*none\s*!important/);
  assert.match(cssSrc, /\.streaming-perf-active \.streaming-video-canvas[\s\S]*?contain:\s*layout paint/);
  assert.match(viewerSrc, /streaming-glare-overlay/);
  assert.match(viewerSrc, /streaming-video-canvas/);
});

test('shouldDropDeltaOnBacklog keeps USB 4-8 frame bursts, caps sustained overload, and preserves wireless >3', () => {
  const { shouldDropDeltaOnBacklog } = require('../src/lib/fluidRenderEngine.ts');

  // USB: 4-8 frame decode queue continues decoding dependencies
  for (const q of [0, 3, 4, 6, 8, 12]) {
    assert.equal(shouldDropDeltaOnBacklog('R58M12345', q), false, `USB q=${q}`);
  }
  // USB sustained overload (>12) hits bounded emergency cap
  assert.equal(shouldDropDeltaOnBacklog('R58M12345', 13), true);

  // Wireless: preserves >3 recovery threshold
  assert.equal(shouldDropDeltaOnBacklog('wifi-CPH2689', 3), false);
  assert.equal(shouldDropDeltaOnBacklog('wifi-CPH2689', 4), true);
});

test('FluidRenderEngine measures frame age with performance.now() even when rAF timestamp predates enqueue', () => {
  const { FluidRenderEngine } = require('../src/lib/fluidRenderEngine.ts');
  let clock = 1000;
  let rafCb = null;
  const engine = new FluidRenderEngine({
    now: () => clock,
    requestFrame: (cb) => { rafCb = cb; return 1; },
    cancelFrame: () => {},
    isHidden: () => false,
    staleFrameMs: 250,
  });

  const canvas = {
    width: 0,
    height: 0,
    isConnected: true,
    getContext: () => ({ drawImage() {} }),
  };
  engine.attachCanvas('usb-1', canvas);

  clock = 1010;
  let closed = 0;
  engine.submitDecodedFrame('usb-1', { displayWidth: 1080, displayHeight: 2340, close() { closed++; } });

  // Advance clock to 1022, pass a predating rAF timestamp (995 < 1010)
  clock = 1022;
  rafCb(995);

  const metrics = engine.getMetrics('usb-1');
  assert.equal(metrics.drawnFrames, 1);
  assert.equal(metrics.videoDelayMs, 12);
  assert.equal(closed, 1);
  engine.dispose();
});

test('DeviceManager renders Start Mirror and Stop Stream ONLY for USB devices across tab switches', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { DeviceManager } = require('../src/components/DeviceManager.tsx');

  const usbDevice = { id: 'R58M12345', status: 'device', model: 'Pixel USB', isWireless: false };
  const wifiDevice = { id: 'wifi-CPH2689', status: 'device', model: 'Oppo Wi-Fi', isWireless: true };
  const baseProps = {
    connectionMode: 'all',
    onConnectionModeChange: () => {},
    nativeTouch: true,
    onNativeTouchChange: () => {},
    onCheckApp: () => {},
    appCheck: null,
    devices: [usbDevice, wifiDevice],
    streamingDeviceIds: new Set(),
    onSelectDevice: () => {},
    onRefresh: () => {},
    isScanning: false,
    isStreaming: false,
    onStartStream: () => {},
    onStopStream: () => {},
  };

  // USB tab selected -> shows BOTH Start Mirror and Stop Stream
  const usbHtml = renderToStaticMarkup(React.createElement(DeviceManager, { ...baseProps, selectedDeviceId: usbDevice.id }));
  assert.match(usbHtml, /Start Mirror/);
  assert.match(usbHtml, /Stop Stream/);

  // Switch to Wi-Fi tab -> shows NEITHER Start Mirror nor Stop Stream
  const wifiHtml = renderToStaticMarkup(React.createElement(DeviceManager, { ...baseProps, selectedDeviceId: wifiDevice.id }));
  assert.doesNotMatch(wifiHtml, /Start Mirror/);
  assert.doesNotMatch(wifiHtml, /Stop Stream/);
});

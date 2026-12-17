const test = require('node:test');
const assert = require('node:assert/strict');
const {contextFrom,displaySize,guard,inputArgs,normalize} = require('../src/lib/input.ts');
const {AdbManager} = require('../server/adb.ts');
const size = {width:720,height:1600};
const ctx = {...size,locked:false,packageName:'org.example',activity:'.Main'};
const tap = {...ctx,type:'tap',source:size,x:360,y:800};

test('ignore secondary display and detect keyguard', () => {
  const output = [
    'Physical size: 1080x2400','  showing=false',
    'Display: mDisplayId=5',' init=800x600 cur=800x600','mCurrentFocus=Window{u0 other/.Main}',
    'Display: mDisplayId=0',' init=1080x2400 cur=720x1600','mCurrentFocus=Window{u0 org.example/.Main}'
  ].join('\n');
  assert.deepEqual(contextFrom(output),ctx);
});
test('override and rotation', () => {
  assert.deepEqual(displaySize('Physical size: 1080x2400\nOverride size: 720x1600\nSurfaceOrientation: 1'),{width:1600,height:720});
});
test('rescale touches and constrain edges', () => {
  assert.deepEqual(inputArgs(normalize(tap,size),{width:1080,height:2373}),['tap','540','1187']);
  assert.deepEqual(inputArgs(normalize({type:'swipe',x1:0,y1:0,x2:720,y2:1600,duration:430},size),size),
    ['swipe','0','0','719','1599','430']);
});
test('reject mismatched package, activity, orientation and unavailable lock state', () => {
  guard(tap,ctx);
  for (const changes of [{packageName:'other'},{activity:'.Wrong'},{width:2000},{locked:true},{locked:undefined}])
    assert.throws(()=>guard(tap,{...ctx,...changes}));
});
test('permission denial is surfaced without duplicate delivery', async () => {
  const cp = require('node:child_process');
  const original = cp.execFile;
  let calls = 0;
  try {
    cp.execFile = (bin,args,options,cb) => {calls++; cb(null,'','SecurityException: INJECT_EVENTS');};
    await assert.rejects(new AdbManager().execute('fake',normalize(tap,size),size,false,()=>true), /Security settings/);
    assert.equal(calls,1);
  } finally {cp.execFile = original;}
});
test('queued failure does not block the next command', async () => {
  const adb = new AdbManager();
  const trace = [];
  await Promise.all([
    assert.rejects(adb.ordered('A',async()=>{await Promise.resolve();trace.push(1);throw Error('offline');})),
    adb.ordered('A',async()=>trace.push(2))
  ]);
  assert.deepEqual(trace,[1,2]);
});
test('recheck foreground and cancellation immediately before delivery', async () => {
  const adb = new AdbManager();
  let delivered = 0;
  adb.shell = async () => {delivered++};
  adb.context = async () => ({...ctx,packageName:'other'});
  await assert.rejects(adb.execute('fake',normalize(tap,size),size,true,()=>true),/Expected/);
  adb.context = async () => ctx;
  await assert.rejects(adb.execute('fake',normalize(tap,size),size,true,()=>false),/cancelled/);
  assert.equal(delivered,0);
});

test('native touch packet uses scrcpy video dimensions and releases pressure', () => {
  const {touchPacket} = require('../server/touch.ts');
  const down = touchPacket(0,.5,.25,size);
  assert.equal(down.length,32);
  assert.equal(down[0],2);
  assert.equal(down.readUInt32BE(10),360);
  assert.equal(down.readUInt32BE(14),400);
  assert.equal(down.readUInt16BE(18),720);
  assert.equal(down.readUInt16BE(22),65535);
  assert.equal(touchPacket(1,.5,.25,size).readUInt16BE(22),0);
});

test('record, replay once per device, and cancel during a long delay', async t => {
  const React = require('react');
  const slots = [];
  let cursor = 0;
  t.mock.method(React,'useState',initial => {
    const i = cursor++;
    if (!(i in slots)) slots[i] = initial;
    return [slots[i],v => {slots[i] = typeof v === 'function' ? v(slots[i]) : v;}];
  });
  t.mock.method(React,'useRef',initial => slots[cursor++] ??= {current:initial});
  t.mock.method(React,'useEffect',()=>{});
  t.mock.method(React,'useCallback',fn=>fn);
  const {useMacroRecorder} = require('../src/hooks/useMacroRecorder.ts');
  const events = [];
  const props = {deviceId:'A', streams:['A','B'], size, syncAll:false,
    request:async(id,msg)=>{events.push([id,msg.type]);return ctx;},
    cancel:()=>{}, onTriggerRipple:()=>{}, onLog:()=>{}};
  const render = () => {cursor=0;return useMacroRecorder(props);};
  render().startRecording();
  render().input('A',{type:'tap',x:360,y:800});
  await new Promise(resolve=>setImmediate(resolve));
  await render().stopRecording();
  const [step] = render().steps;
  assert.equal(step.normX,.5);
  assert.equal(step.packageName,ctx.packageName);
  assert.equal(step.deviceId,'A');
  render().setSyncAllMacroDevices(true);
  events.length=0;
  await render().playWorkflow();
  assert.deepEqual(events,[['A','context'],['B','context'],['A','tap'],['B','tap']]);
  events.length=0;
  render().importSteps([{...step,delayMs:9000}]);
  const replay = render().playWorkflow();
  render().stopPlayback();
  await replay;
  assert.deepEqual(events,[]);
  render().importSteps([{...step,deviceId:'B'}]);
  await render().playWorkflow();
  assert.match(render().lastErrorMessage,/different device/);
  assert.deepEqual(events,[]);
});

test('use app identity only for observed home-to-app transitions', () => {
  const {bindLaunch} = require('../src/lib/input.ts');
  const icon = {...tap,fromLauncher:true};
  assert.equal(bindLaunch([icon],ctx.packageName)[0].type,'tap');
  assert.equal(bindLaunch([icon],'com.android.systemui')[0].type,'tap');
  const [launch] = bindLaunch([icon,{...tap,packageName:'org.target'}]);
  assert.equal(launch.type,'launch_app');
  assert.equal(launch.packageName,'org.target');
});

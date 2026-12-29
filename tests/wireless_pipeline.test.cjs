const {test}=require('node:test')
const assert=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const {WifiIngestManager,buildTaggedVideoFrame}=require('../server/wifi-ingest.ts')
const {parseMediaPacket}=require('../src/lib/wireless/mediaPacket.ts')
const {DecoderLease}=require('../src/lib/wireless/decoderLease.ts')
const {StreamWindow}=require('../server/wireless/stream-window.ts')

test('10,000 rapid stop/start cycles reject stale stream metadata',()=>{
  const w=new StreamWindow(true)
  for(let i=0;i<10000;i++){
    const id=w.start()
    assert.equal(w.acceptMeta(id-1),false)
    assert.equal(w.canForward(),false)
    assert.ok(w.acceptMeta(id))
    assert.ok(w.canForward())
    w.stop()
    assert.equal(w.acceptMeta(id),false)
    assert.equal(w.canForward(),false)
  }
})
test('decoder replacement cancels a queued fallback and ignores late output',async()=>{
  const lease=new DecoderLease()
  let retries=0
  for(let i=0;i<1000;i++){
    const old=lease.acquire()
    old.retry(()=>retries++)
    lease.invalidate()
    assert.equal(old.current(),false)
  }
  const final=lease.acquire()
  final.retry(()=>retries++)
  await new Promise(r=>setTimeout(r,10))
  assert.equal(retries,1)
})
test('server to dashboard framing preserves device ownership, flags and timestamps',()=>{
  const pts=Buffer.alloc(8)
  pts.writeBigUInt64BE(123456789n)
  for(const device of ['a','usb123','wifi-test']){
    const bytes=Uint8Array.from(buildTaggedVideoFrame(device,1,pts,Buffer.from([1])))
    const parsed=parseMediaPacket(bytes.buffer)
    assert.equal(parsed.device,device)
    assert.equal(parsed.key,true)
    assert.equal(parsed.pts,123456789)
    for(let i=0;i<bytes.length;i++)assert.equal(parseMediaPacket(bytes.slice(0,i).buffer),undefined)
  }
})
test('old socket cannot deliver video, complete requests or disconnect its replacement',{timeout:2000},async()=>{
  const frames=[]
  const m=new WifiIngestManager(3443,{onMeta(){},onVideoFrame:(id,buf)=>frames.push(buf),onDisconnected(){}})
  const pair=uuid=>{
    const ws=Object.assign(new EventEmitter(),{readyState:1,sent:[],send(s){this.sent.push(JSON.parse(s))},close(){}})
    m.handlePhoneConnection(ws)
    ws.json=msg=>ws.emit('message',Buffer.from(JSON.stringify(msg)),false)
    ws.json({type:'pair',streamProtocol:2,deviceUuid:uuid,pairingToken:m.createPairing().pairingToken})
    return ws
  }
  const a=pair('abc'),id='wifi-abc'
  m.startStream(id)
  const outstanding=assert.rejects(m.requestFromPhone(id,'test'),/disconnected/)
  const b=pair('abc')
  await outstanding
  m.startStream(id)
  const streamId=b.sent.at(-1).streamId
  const meta={type:'meta',streamId,width:544,height:960}
  const packet=Buffer.alloc(11);packet[0]=1
  b.emit('message',packet,true)
  b.json(meta)
  a.emit('message',packet,true)
  a.json({type:'disconnect-graceful'})
  a.emit('close')
  b.emit('message',packet,true)
  assert.equal(frames.length,1)
  m.stopStream(id);m.startStream(id)
  b.json(meta);b.emit('message',packet,true)
  assert.equal(frames.length,1)
  b.json({...meta,streamId:streamId+1});b.emit('message',packet,true)
  assert.equal(frames.length,2)
  b.json({type:'capture-failed',streamId})
  assert.equal(m.getDeviceState(id).streaming,true)
  b.json({type:'capture-failed',streamId:streamId+1})
  assert.equal(m.getDeviceState(id).streaming,false)
  assert.equal(m.hasDevice(id),true)
  assert.equal(m.startStream(id),true)
  const c=pair('xyz')
  const pending=m.requestFromPhone(id,'test')
  const requestId=b.sent.at(-1).requestId
  c.json({requestId,data:'wrong'})
  b.json({requestId,data:'right'})
  assert.equal(await pending,'right')
  m.revokeAll()
  b.emit('message',packet,true)
  assert.equal(frames.length,2)
})

test('phone controls wireless capture start, stop and capture-failed retry without desktop start-stream',()=>{
  const fs=require('node:fs')
  const path=require('node:path')
  let started=0,stopped=0,failed=0,closed=false
  const m=new WifiIngestManager(3443,{
    onMeta(){},
    onVideoFrame(){},
    onDisconnected(){},
    onStreamStarted(){started++},
    onStreamStopped(){stopped++},
    onCaptureFailure(){failed++},
  })
  const ws=Object.assign(new EventEmitter(),{readyState:1,sent:[],send(s){this.sent.push(JSON.parse(s))},close(){closed=true}})
  m.handlePhoneConnection(ws)
  ws.json=msg=>ws.emit('message',Buffer.from(JSON.stringify(msg)),false)
  ws.json({type:'pair',streamProtocol:2,deviceUuid:'phone1',pairingToken:m.createPairing().pairingToken})
  const id='wifi-phone1'

  // Pairing alone must not start capture
  assert.equal(m.getDeviceState(id).streaming,false)
  assert.equal(started,0)
  assert.equal(ws.sent.some(msg=>msg.type==='start-stream'),false)

  // Phone authorization starts stream once; duplicate phone-start-stream is ignored
  ws.json({type:'phone-start-stream',audio:false})
  ws.json({type:'phone-start-stream',audio:false})
  assert.equal(m.getDeviceState(id).streaming,true)
  assert.equal(started,1)
  const starts=ws.sent.filter(msg=>msg.type==='start-stream')
  assert.equal(starts.length,1)
  const firstStreamId=starts[0].streamId

  // capture-failed stops stream without closing socket or retiring pairing, allowing phone retry
  ws.json({type:'capture-failed',streamId:firstStreamId})
  assert.equal(failed,1)
  assert.equal(stopped,1)
  assert.equal(closed,false)
  assert.equal(m.hasDevice(id),true)
  assert.equal(m.getDeviceState(id).streaming,false)
  // Idempotent stopStream must not send duplicate stop-stream or fire onStreamStopped again
  const stopCountBefore=ws.sent.filter(msg=>msg.type==='stop-stream').length
  m.stopStream(id)
  assert.equal(ws.sent.filter(msg=>msg.type==='stop-stream').length,stopCountBefore)
  assert.equal(stopped,1)

  // Phone retries via Grant Screen Capture -> phone-start-stream
  ws.json({type:'phone-start-stream',audio:false})
  assert.equal(m.getDeviceState(id).streaming,true)
  assert.equal(started,2)
  assert.equal(ws.sent.filter(msg=>msg.type==='start-stream').length,2)

  // Phone stop and disconnect-graceful cleanup
  ws.json({type:'phone-stop-stream'})
  assert.equal(m.getDeviceState(id).streaming,false)
  assert.equal(stopped,2)
  assert.equal(m.hasDevice(id),true)

  // Desktop server/index.ts rejects wifi-* start-stream & stop-stream, and page.tsx does not auto-start on wifi-paired
  const serverSrc=fs.readFileSync(path.join(__dirname,'../server/index.ts'),'utf8')
  assert.match(serverSrc,/case 'start-stream':\s*\{\s*if \(typeof msg\.deviceId !== 'string' \|\| msg\.deviceId\.startsWith\('wifi-'\)/)
  assert.match(serverSrc,/case 'stop-stream':\s*\{\s*if \(typeof msg\.deviceId !== 'string' \|\| msg\.deviceId\.startsWith\('wifi-'\)\) return;/)
  const pageSrc=fs.readFileSync(path.join(__dirname,'../src/app/page.tsx'),'utf8')
  const pairedStart=pageSrc.indexOf("case 'wifi-paired':")
  const pairedEnd=pageSrc.indexOf("case 'hardware-mock-updated':",pairedStart)
  const pairedBlock=pageSrc.slice(pairedStart,pairedEnd)
  assert.ok(pairedStart>-1&&pairedEnd>pairedStart&&pairedBlock.length>0)
  assert.ok(pairedBlock.includes('setSelectedDeviceId'))
  assert.equal(/start-stream/.test(pairedBlock),false)
})

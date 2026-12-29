export function buildTaggedVideoFrame(deviceId: string, flags: number, pts: Buffer, nalu: Buffer): Buffer {
  const idBuf = Buffer.from(deviceId, 'ascii');
  const out = Buffer.allocUnsafe(11 + idBuf.length + nalu.length);
  out[0] = 0x01;
  out[1] = idBuf.length;
  idBuf.copy(out, 2);
  out[2 + idBuf.length] = flags;
  pts.copy(out, 3 + idBuf.length, 0, 8);
  nalu.copy(out, 11 + idBuf.length);
  return out;
}

export function buildTaggedAudioFrame(deviceId: string, pts: Buffer, pcm: Buffer): Buffer {
  const idBuf = Buffer.from(deviceId, 'ascii');
  const out = Buffer.allocUnsafe(10 + idBuf.length + pcm.length);
  out[0] = 0x02;
  out[1] = idBuf.length;
  idBuf.copy(out, 2);
  pts.copy(out, 2 + idBuf.length, 0, 8);
  pcm.copy(out, 10 + idBuf.length);
  return out;
}


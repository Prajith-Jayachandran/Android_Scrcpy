const text = new TextDecoder('ascii');

// The signed desktop server tags both USB and Wi-Fi. Never reinterpret a
// truncated packet as a frame for whichever tab the user just selected.
export function parseMediaPacket(data: ArrayBuffer) {
  const bytes = new Uint8Array(data);
  const [kind, length] = bytes;
  if ((kind !== 1 && kind !== 2) || !length) return;
  const offset = length + (kind === 1 ? 11 : 10);
  if (offset >= bytes.length) return;
  const device = text.decode(bytes.subarray(2,2+length));
  if (!/^[\w.-]+$/.test(device)) return;
  const flags = kind === 1 ? bytes[2+length] : 0;
  if (flags > 3) return;
  return {
    kind, device, key: !!(flags & 1), config: !!(flags & 2),
    pts: Number(new DataView(data).getBigUint64(offset-8,false)),
    payload: bytes.subarray(offset)
  };
}

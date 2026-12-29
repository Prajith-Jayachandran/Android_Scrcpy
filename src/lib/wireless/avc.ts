// Helper: Extract AVC profile from SPS NAL unit (type 7)
export function extractH264Codec(payload: Uint8Array): string {
  for (let i = 0; i < payload.length - 4; i++) {
    if (payload[i] === 0 && payload[i + 1] === 0) {
      let nalStart = -1;
      if (payload[i + 2] === 1) {
        nalStart = i + 3;
      } else if (payload[i + 2] === 0 && payload[i + 3] === 1) {
        nalStart = i + 4;
      }

      if (nalStart !== -1 && nalStart + 3 < payload.length) {
        const nalType = payload[nalStart] & 0x1f;
        if (nalType === 7) {
          const profile = payload[nalStart + 1].toString(16).padStart(2, '0');
          const constraint = payload[nalStart + 2].toString(16).padStart(2, '0');
          const level = payload[nalStart + 3].toString(16).padStart(2, '0');
          return `avc1.${profile}${constraint}${level}`;
        }
      }
    }
  }
  return 'avc1.64002a';
}


export function keyFrameData(config: Uint8Array | null, payload: Uint8Array) {
  if (!config) return payload;
  const out = new Uint8Array(config.length + payload.length);
  out.set(config);
  out.set(payload,config.length);
  return out;
}

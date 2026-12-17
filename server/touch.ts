import type { Socket } from 'net';
import type { MacroStep } from '../src/lib/types';
import { pixel, Size } from '../src/lib/input';

// scrcpy 3.1 INJECT_TOUCH_EVENT, big endian, single finger (pointer 0).
export function touchPacket(action: number, x: number, y: number, size: Size) {
  const packet = Buffer.alloc(32);
  packet[0] = 2;
  packet[1] = action;
  packet.writeUInt32BE(pixel(x, size.width), 10);
  packet.writeUInt32BE(pixel(y, size.height), 14);
  packet.writeUInt16BE(size.width, 18);
  packet.writeUInt16BE(size.height, 20);
  packet.writeUInt16BE(action === 1 ? 0 : 65535, 22);
  return packet;
}

export async function sendGesture(socket: Socket, step: MacroStep, size: Size) {
  let x = step.normX!, y = step.normY!;
  const write = (action: number) => new Promise<void>((resolve, reject) => {
    socket.write(touchPacket(action, x, y, size), err => err ? reject(err) : resolve());
  });
  await write(0);
  try {
    if (step.type === 'swipe') {
      const duration = Math.max(1, Math.min(5000, step.duration || 150));
      const count = Math.ceil(duration / 16);
      for (let i = 1; i <= count; i++) {
        await new Promise(resolve => setTimeout(resolve, duration / count));
        x = step.normX! + (step.normX2! - step.normX!) * i / count;
        y = step.normY! + (step.normY2! - step.normY!) * i / count;
        await write(2);
      }
    }
  } finally {
    if (socket.writable) await write(1);
  }
}

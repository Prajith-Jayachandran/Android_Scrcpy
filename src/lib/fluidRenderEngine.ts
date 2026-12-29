export interface RenderFrameLike {
  readonly displayWidth: number;
  readonly displayHeight: number;
  close(): void;
}

export interface RenderContext2DLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  drawImage(image: any, dx: number, dy: number): void;
}

export interface RenderCanvasLike {
  width: number;
  height: number;
  readonly isConnected?: boolean;
  getContext(contextId: '2d', options?: { alpha?: boolean }): RenderContext2DLike | null;
}

export interface DeviceRenderMetrics {
  receivedFps?: number;
  decodedFps?: number;
  drawnFps: number;
  drawnFrames: number;
  droppedFrames: number;
  droppedReplaced: number;
  droppedStale: number;
  droppedDetached: number;
  framePacingMs: number;
  videoDelayMs: number;
  width: number;
  height: number;
}

export interface FluidRenderEngineOptions {
  now?: () => number;
  requestFrame?: (cb: (ts: number) => void) => number;
  cancelFrame?: (id: number) => void;
  isHidden?: () => boolean;
  staleFrameMs?: number;
}

interface DeviceRenderSlot {
  canvas: RenderCanvasLike | null;
  ctx: RenderContext2DLike | null;
  latestFrame: RenderFrameLike | null;
  enqueuedAt: number;
  drawnInWindow: number;
  totalDrawn: number;
  droppedReplaced: number;
  droppedStale: number;
  droppedDetached: number;
  lastDrawAt: number;
  framePacingMs: number;
  videoDelayMs: number;
  width: number;
  height: number;
}

export const WIRELESS_DECODE_QUEUE_LIMIT = 3;
export const USB_EMERGENCY_DECODE_QUEUE_LIMIT = 12;

/**
 * Keeps USB decoding H.264 dependencies through normal 4-8 frame bursts (relying on
 * FluidRenderEngine's 1-slot output overwrite), while bounding sustained overload (>12)
 * and preserving aggressive >3 wireless recovery where request-recovery is supported.
 */
export function shouldDropDeltaOnBacklog(deviceId: string, decodeQueueSize: number): boolean {
  const limit = deviceId.startsWith('wifi-')
    ? WIRELESS_DECODE_QUEUE_LIMIT
    : USB_EMERGENCY_DECODE_QUEUE_LIMIT;
  return decodeQueueSize > limit;
}

/**
 * Low-latency, demand-driven 2D canvas render engine for parallel VideoDecoder streams.
 * Guarantees at most one queued decoded VideoFrame per device, draws only fresh frames
 * once per refresh, and closes every displaced, stale, or presented VideoFrame exactly once.
 */
export class FluidRenderEngine {
  private readonly slots = new Map<string, DeviceRenderSlot>();
  private readonly now: () => number;
  private readonly requestFrame: ((cb: (ts: number) => void) => number) | null;
  private readonly cancelFrame: ((id: number) => void) | null;
  private readonly isHidden: () => boolean;
  private readonly staleFrameMs: number;

  private rafId: number | null = null;
  private disposed = false;
  private windowStartMs: number;
  private fpsSnapshot = new Map<string, number>();

  constructor(options: FluidRenderEngineOptions = {}) {
    this.now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.requestFrame =
      options.requestFrame ??
      (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? (cb) => window.requestAnimationFrame(cb)
        : null);
    this.cancelFrame =
      options.cancelFrame ??
      (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function'
        ? (id) => window.cancelAnimationFrame(id)
        : null);
    this.isHidden =
      options.isHidden ?? (() => (typeof document !== 'undefined' ? document.hidden : false));
    this.staleFrameMs = options.staleFrameMs ?? 250;
    this.windowStartMs = this.now();
  }

  private getOrCreateSlot(deviceId: string): DeviceRenderSlot {
    let slot = this.slots.get(deviceId);
    if (!slot) {
      slot = {
        canvas: null,
        ctx: null,
        latestFrame: null,
        enqueuedAt: 0,
        drawnInWindow: 0,
        totalDrawn: 0,
        droppedReplaced: 0,
        droppedStale: 0,
        droppedDetached: 0,
        lastDrawAt: 0,
        framePacingMs: 0,
        videoDelayMs: 0,
        width: 0,
        height: 0,
      };
      this.slots.set(deviceId, slot);
    }
    return slot;
  }

  private closePendingFrame(slot: DeviceRenderSlot, reason: 'replaced' | 'stale' | 'detached' | 'cleanup'): void {
    const pending = slot.latestFrame;
    if (!pending) return;
    slot.latestFrame = null;
    if (reason === 'replaced') slot.droppedReplaced++;
    else if (reason === 'stale') slot.droppedStale++;
    else if (reason === 'detached') slot.droppedDetached++;
    try {
      pending.close();
    } catch {
      // Ignore already-closed frame
    }
  }

  public attachCanvas(deviceId: string, canvas: RenderCanvasLike | null): void {
    if (this.disposed) return;
    const slot = this.getOrCreateSlot(deviceId);
    if (slot.canvas === canvas) return;
    this.closePendingFrame(slot, 'cleanup');
    slot.canvas = canvas;
    slot.ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
  }

  public detachCanvas(deviceId: string, expectedCanvas?: RenderCanvasLike | null): void {
    const slot = this.slots.get(deviceId);
    if (!slot) return;
    if (expectedCanvas !== undefined && slot.canvas !== expectedCanvas) return;
    this.closePendingFrame(slot, 'cleanup');
    slot.canvas = null;
    slot.ctx = null;
  }

  public submitDecodedFrame(deviceId: string, frame: RenderFrameLike): void {
    if (this.disposed || this.isHidden()) {
      try {
        frame.close();
      } catch {}
      return;
    }

    const slot = this.slots.get(deviceId);
    if (!slot || !slot.canvas || slot.canvas.isConnected === false) {
      if (slot) {
        if (slot.canvas && slot.canvas.isConnected === false) {
          slot.canvas = null;
          slot.ctx = null;
        }
        slot.droppedDetached++;
      }
      try {
        frame.close();
      } catch {}
      return;
    }

    // At most 1 queued frame per device: close any displaced unpresented frame immediately.
    if (slot.latestFrame) {
      this.closePendingFrame(slot, 'replaced');
    }

    slot.latestFrame = frame;
    slot.enqueuedAt = this.now();
    this.scheduleLoop();
  }

  private scheduleLoop(): void {
    if (this.disposed || this.rafId !== null || !this.requestFrame || this.isHidden()) return;
    this.rafId = this.requestFrame((ts) => {
      this.rafId = null;
      this.flush(ts);
    });
  }

  /**
   * Presents at most one fresh frame per device for the current refresh cycle.
   * Always measures frame age with this.now() (performance.now()) at actual draw,
   * because requestAnimationFrame timestamps can predate enqueue.
   */
  public flush(_rafTimestampMs?: number): void {
    if (this.disposed) return;
    const now = this.now();

    if (this.isHidden()) {
      this.handleVisibilityChange(true);
      return;
    }

    let hasMorePending = false;
    this.slots.forEach((slot) => {
      const frame = slot.latestFrame;
      if (!frame) return;
      slot.latestFrame = null;

      try {
        const canvas = slot.canvas;
        if (!canvas || canvas.isConnected === false) {
          if (canvas && canvas.isConnected === false) {
            slot.canvas = null;
            slot.ctx = null;
          }
          slot.droppedDetached++;
          return;
        }

        const age = Math.max(0, now - slot.enqueuedAt);
        if (age > this.staleFrameMs) {
          slot.droppedStale++;
          return;
        }

        if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
          canvas.width = frame.displayWidth;
          canvas.height = frame.displayHeight;
        }
        slot.width = frame.displayWidth;
        slot.height = frame.displayHeight;

        const ctx = slot.ctx || canvas.getContext('2d', { alpha: false });
        if (!ctx) {
          slot.droppedDetached++;
          return;
        }
        slot.ctx = ctx;
        ctx.drawImage(frame, 0, 0);

        slot.drawnInWindow++;
        slot.totalDrawn++;

        // EMA video decode-to-present delay (distinct from network RTT)
        slot.videoDelayMs =
          slot.videoDelayMs === 0 ? age : slot.videoDelayMs * 0.75 + age * 0.25;

        if (slot.lastDrawAt > 0) {
          const interval = Math.max(0, now - slot.lastDrawAt);
          slot.framePacingMs =
            slot.framePacingMs === 0 ? interval : slot.framePacingMs * 0.8 + interval * 0.2;
        }
        slot.lastDrawAt = now;
      } finally {
        try {
          frame.close();
        } catch {}
      }

      if (slot.latestFrame) hasMorePending = true;
    });

    const elapsedMs = now - this.windowStartMs;
    if (elapsedMs >= 1000) {
      const sec = elapsedMs / 1000;
      this.slots.forEach((slot, id) => {
        this.fpsSnapshot.set(id, Math.round(slot.drawnInWindow / sec));
        slot.drawnInWindow = 0;
      });
      this.windowStartMs = now;
    }

    if (hasMorePending) {
      this.scheduleLoop();
    }
  }

  public sampleFpsWindow(): Record<string, number> {
    const now = this.now();
    const elapsedMs = now - this.windowStartMs;
    const out: Record<string, number> = {};
    if (elapsedMs >= 250) {
      const sec = elapsedMs / 1000;
      this.slots.forEach((slot, id) => {
        const fps = Math.round(slot.drawnInWindow / sec);
        this.fpsSnapshot.set(id, fps);
        out[id] = fps;
        slot.drawnInWindow = 0;
      });
      this.windowStartMs = now;
    } else {
      this.slots.forEach((_slot, id) => {
        out[id] = this.fpsSnapshot.get(id) ?? 0;
      });
    }
    return out;
  }

  public handleVisibilityChange(hidden = this.isHidden()): void {
    if (!hidden) return;
    if (this.rafId !== null && this.cancelFrame) {
      this.cancelFrame(this.rafId);
      this.rafId = null;
    }
    this.slots.forEach((slot) => {
      this.closePendingFrame(slot, 'stale');
    });
  }

  public getMetrics(deviceId: string): DeviceRenderMetrics {
    const slot = this.slots.get(deviceId);
    if (!slot) {
      return {
        drawnFps: 0,
        drawnFrames: 0,
        droppedFrames: 0,
        droppedReplaced: 0,
        droppedStale: 0,
        droppedDetached: 0,
        framePacingMs: 0,
        videoDelayMs: 0,
        width: 0,
        height: 0,
      };
    }
    return {
      drawnFps: this.fpsSnapshot.get(deviceId) ?? 0,
      drawnFrames: slot.totalDrawn,
      droppedFrames: slot.droppedReplaced + slot.droppedStale + slot.droppedDetached,
      droppedReplaced: slot.droppedReplaced,
      droppedStale: slot.droppedStale,
      droppedDetached: slot.droppedDetached,
      framePacingMs: Math.round(slot.framePacingMs * 10) / 10,
      videoDelayMs: Math.round(slot.videoDelayMs * 10) / 10,
      width: slot.width,
      height: slot.height,
    };
  }

  public clearDevice(deviceId: string): void {
    const slot = this.slots.get(deviceId);
    if (!slot) return;
    this.closePendingFrame(slot, 'cleanup');
    slot.canvas = null;
    slot.ctx = null;
    this.fpsSnapshot.delete(deviceId);
    this.slots.delete(deviceId);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null && this.cancelFrame) {
      this.cancelFrame(this.rafId);
      this.rafId = null;
    }
    this.slots.forEach((slot) => {
      this.closePendingFrame(slot, 'cleanup');
      slot.canvas = null;
      slot.ctx = null;
    });
    this.slots.clear();
    this.fpsSnapshot.clear();
  }
}

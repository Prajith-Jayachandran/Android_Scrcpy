export interface FrameForwardDecision {
  forward: boolean;
  requestKeyframe: boolean;
}

export interface StreamCongestionMetrics {
  queuedBytes: number;
  forwardedFrames: number;
  droppedDeltas: number;
  keyframeRequests: number;
  recoveryRetries: number;
  awaitingKeyframe: boolean;
  pendingRecovery: boolean;
  lastKeyframeRequestAt: number;
}

/**
 * Bounded-latency frame gate for wireless forwarding:
 * - Always forwards codec config (flags & 0x02)
 * - Preserves all frames when bufferedAmount <= highWaterBytes
 * - Avoids piling IDRs into a full queue: waits for queue drain, rate-limits requests,
 *   and retries if a recovery keyframe is lost.
 */
export class FrameCongestionGate {
  private readonly states = new Map<string, StreamCongestionMetrics>();

  constructor(
    private readonly highWaterBytes = 131_072,
    private readonly criticalWaterBytes = 524_288,
    private readonly minRecoveryIntervalMs = 400,
    private readonly retryTimeoutMs = 600
  ) {}

  private getOrCreate(deviceId: string): StreamCongestionMetrics {
    let state = this.states.get(deviceId);
    if (!state) {
      state = {
        queuedBytes: 0,
        forwardedFrames: 0,
        droppedDeltas: 0,
        keyframeRequests: 0,
        recoveryRetries: 0,
        awaitingKeyframe: false,
        pendingRecovery: false,
        lastKeyframeRequestAt: 0,
      };
      this.states.set(deviceId, state);
    }
    return state;
  }

  public evaluate(deviceId: string, taggedFrame: Buffer, bufferedAmount: number, now = Date.now()): FrameForwardDecision {
    const state = this.getOrCreate(deviceId);
    state.queuedBytes = bufferedAmount;

    const idLen = taggedFrame.length > 2 ? taggedFrame[1] : 0;
    const flagsIdx = 2 + idLen;
    const flags = flagsIdx < taggedFrame.length ? taggedFrame[flagsIdx] : 0;
    const isKey = (flags & 0x01) !== 0;
    const isConfig = (flags & 0x02) !== 0;

    if (isConfig) {
      state.forwardedFrames++;
      return { forward: true, requestKeyframe: false };
    }

    if (state.awaitingKeyframe) {
      if (isKey && bufferedAmount <= this.criticalWaterBytes) {
        state.awaitingKeyframe = false;
        state.pendingRecovery = false;
        state.forwardedFrames++;
        return { forward: true, requestKeyframe: false };
      }
      if (!isKey) state.droppedDeltas++;

      // Only issue or retry a recovery IDR once queue has drained below highWaterBytes
      let requestKeyframe = false;
      if (bufferedAmount <= this.highWaterBytes) {
        const elapsed = now - state.lastKeyframeRequestAt;
        if (state.pendingRecovery && elapsed >= this.minRecoveryIntervalMs) {
          state.pendingRecovery = false;
          state.lastKeyframeRequestAt = now;
          state.keyframeRequests++;
          requestKeyframe = true;
        } else if (!state.pendingRecovery && state.lastKeyframeRequestAt > 0 && elapsed >= this.retryTimeoutMs) {
          state.lastKeyframeRequestAt = now;
          state.keyframeRequests++;
          state.recoveryRetries++;
          requestKeyframe = true;
        }
      }
      return { forward: false, requestKeyframe };
    }

    if (bufferedAmount > this.highWaterBytes && !isKey) {
      state.awaitingKeyframe = true;
      state.pendingRecovery = true;
      state.droppedDeltas++;
      // Defer keyframe request until the queue drains below highWaterBytes
      return { forward: false, requestKeyframe: false };
    }

    state.forwardedFrames++;
    return { forward: true, requestKeyframe: false };
  }

  public requestRecovery(deviceId: string, bufferedAmount = 0, now = Date.now()): boolean {
    const state = this.getOrCreate(deviceId);
    state.queuedBytes = bufferedAmount;
    state.awaitingKeyframe = true;
    if (bufferedAmount > this.highWaterBytes) {
      state.pendingRecovery = true;
      return false;
    }
    if (now - state.lastKeyframeRequestAt < this.minRecoveryIntervalMs) {
      state.pendingRecovery = true;
      return false;
    }
    state.pendingRecovery = false;
    state.lastKeyframeRequestAt = now;
    state.keyframeRequests++;
    return true;
  }

  public getMetrics(deviceId: string): StreamCongestionMetrics | undefined {
    return this.states.get(deviceId);
  }

  public clear(deviceId?: string) {
    if (deviceId) this.states.delete(deviceId);
    else this.states.clear();
  }
}


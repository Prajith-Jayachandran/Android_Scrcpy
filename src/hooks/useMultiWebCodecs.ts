import {DecoderLease} from '../lib/wireless/decoderLease';
import {extractH264Codec,keyFrameData} from '../lib/wireless/avc';
import { useRef, useEffect, useState, useCallback } from 'react';
import {
  FluidRenderEngine,
  shouldDropDeltaOnBacklog,
  type DeviceRenderMetrics,
} from '../lib/fluidRenderEngine';

interface DeviceDecoderEntry {
  received: number;
  decoded: number;
  lease: DecoderLease;
  decoder: VideoDecoder | null;
  canvas: HTMLCanvasElement | null;
  currentCodec: string;
  spsPps: Uint8Array | null;
  hasKeyframe: boolean;
  needsRecovery: boolean;
  lastRecoveryAt: number;
  hwFallback: boolean;
}

export function useMultiWebCodecs(onRequestRecovery?: (deviceId: string) => void) {
  const devicesRef = useRef<Map<string, DeviceDecoderEntry>>(new Map());
  const engineRef = useRef<FluidRenderEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new FluidRenderEngine();
  }
  const onRequestRecoveryRef = useRef(onRequestRecovery);
  onRequestRecoveryRef.current = onRequestRecovery;
  const [fpsMap, setFpsMap] = useState<Record<string, number>>({});
  const [renderMetricsMap, setRenderMetricsMap] = useState<Record<string, DeviceRenderMetrics>>({});

  // Document visibility lifecycle + 1s telemetry sampling from FluidRenderEngine
  useEffect(() => {
    const engine = engineRef.current ??= new FluidRenderEngine();

    const onVisibility = () => {
      engine.handleVisibilityChange(document.hidden);
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    let sampled = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const seconds = Math.max(1,now-sampled)/1000;
      sampled = now;
      const nextFps = engine.sampleFpsWindow();
      const nextMetrics: Record<string, DeviceRenderMetrics> = {};
      devicesRef.current.forEach((_entry, id) => {
        const metrics = engine.getMetrics(id);
        nextMetrics[id] = {
          ...metrics,
          receivedFps: Math.round(_entry.received/seconds),
          decodedFps: Math.round(_entry.decoded/seconds),
          drawnFps: nextFps[id] ?? metrics.drawnFps,
        };
        _entry.received = _entry.decoded = 0;
      });
      setFpsMap(nextFps);
      setRenderMetricsMap(nextMetrics);
    }, 1000);

    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, []);

  const getOrCreateDeviceEntry = useCallback((deviceId: string): DeviceDecoderEntry => {
    let entry = devicesRef.current.get(deviceId);
    if (!entry) {
      entry = {
        received: 0, decoded: 0,
        lease: new DecoderLease(),
        decoder: null,
        canvas: null,
        currentCodec: 'avc1.64002a',
        spsPps: null,
        hasKeyframe: false,
        needsRecovery: false,
        lastRecoveryAt: 0,
        hwFallback: false,
      };
      devicesRef.current.set(deviceId, entry);
    }
    return entry;
  }, []);

  const configureDeviceDecoder = useCallback((deviceId: string, codecString: string) => {
    if (typeof window === 'undefined' || !('VideoDecoder' in window)) {
      return;
    }

    const entry = getOrCreateDeviceEntry(deviceId);
    const engine = engineRef.current ??= new FluidRenderEngine();
    const lease = entry.lease.acquire();
    try {
      if (entry.decoder && entry.decoder.state !== 'closed') {
        entry.decoder.close();
      }

      entry.hasKeyframe = false;
      entry.currentCodec = codecString;

      const decoder = new VideoDecoder({
        output: (frame: VideoFrame) => {
          if (lease.current() && entry.decoder === decoder) {
            entry.decoded++;
            engine.submitDecodedFrame(deviceId, frame);
          } else {
            frame.close();
          }
        },
        error: (e) => {
          if (!lease.current() || entry.decoder !== decoder) return;
          console.warn(`[WebCodecs Error - ${deviceId}]:`, e);
          entry.hasKeyframe = false;
          entry.needsRecovery = true;
          entry.hwFallback = true;
          entry.decoder = null;
          lease.retry(() => {
            if (entry.canvas && (!entry.decoder || entry.decoder.state === 'closed')) {
              configureDeviceDecoder(deviceId, entry.currentCodec);
            }
          });
        },
      });

      decoder.configure({
        codec: codecString,
        optimizeForLatency: true,
        hardwareAcceleration: entry.hwFallback ? 'no-preference' : 'prefer-hardware',
        // @ts-ignore - avc annexb format spec
        avc: { format: 'annexb' },
      });

      entry.decoder = decoder;
    } catch (err: any) {
      console.error(`Failed to configure decoder for ${deviceId}:`, err);
    }
  }, [getOrCreateDeviceEntry]);

  const registerCanvas = useCallback(
    (deviceId: string, canvas: HTMLCanvasElement | null) => {
      const entry = getOrCreateDeviceEntry(deviceId);
      entry.canvas = canvas;
      if (canvas) {
        (engineRef.current ??= new FluidRenderEngine()).attachCanvas(deviceId, canvas);
        if (!entry.decoder || entry.decoder.state === 'closed') {
          configureDeviceDecoder(deviceId, entry.currentCodec);
        }
      } else {
        engineRef.current?.detachCanvas(deviceId);
      }
    },
    [getOrCreateDeviceEntry, configureDeviceDecoder]
  );

  const unregisterCanvas = useCallback((deviceId: string) => {
    const entry = devicesRef.current.get(deviceId);
    if (entry) {
      entry.canvas = null;
    }
    engineRef.current?.detachCanvas(deviceId);
  }, []);

  const decodeChunk = useCallback(
    (
      deviceId: string,
      payload: Uint8Array,
      isKeyFrame: boolean,
      isConfig: boolean,
      ptsMicros: number
    ) => {
      const entry = getOrCreateDeviceEntry(deviceId);

      if (!isConfig) entry.received++;
      // 1. Handle SPS/PPS configuration packet
      if (isConfig) {
        entry.spsPps = payload;
        const detectedCodec = extractH264Codec(payload);
        if (detectedCodec !== entry.currentCodec || !entry.decoder || entry.decoder.state === 'closed') {
          configureDeviceDecoder(deviceId, detectedCodec);
        }
        return;
      }

      if (!entry.decoder || entry.decoder.state !== 'configured') {
        if (entry.canvas && entry.decoder?.state === 'closed') {
          configureDeviceDecoder(deviceId, entry.currentCodec);
        }
        if (!entry.decoder || entry.decoder.state !== 'configured') {
          return;
        }
      }

      // 2. Handle Keyframe
      if (isKeyFrame) {
        try {
          const chunkData = keyFrameData(entry.spsPps,payload);
          const chunk = new EncodedVideoChunk({
            type: 'key',
            timestamp: ptsMicros,
            data: chunkData,
          });

          entry.decoder.decode(chunk);
          entry.hasKeyframe = true;
          entry.needsRecovery = false;
        } catch (err) {
          console.warn(`Keyframe decode error on ${deviceId}:`, err);
        }
        return;
      }

      // 3. Handle Delta Frame (keep USB dependencies under normal 4-8 frame bursts;
      //    drop & request IDR on wireless >3 or sustained USB overload >12)
      if (entry.hasKeyframe) {
        if (shouldDropDeltaOnBacklog(deviceId, entry.decoder.decodeQueueSize)) {
          entry.hasKeyframe = false;
          entry.needsRecovery = deviceId.startsWith('wifi-');
          return;
        }
        try {
          const chunk = new EncodedVideoChunk({
            type: 'delta',
            timestamp: ptsMicros,
            data: payload,
          });
          entry.decoder.decode(chunk);
        } catch (err) {
          console.warn(`Delta decode error on ${deviceId}:`, err);
        }
      } else if (entry.needsRecovery && entry.decoder.decodeQueueSize <= 1) {
        const now = Date.now();
        if (now - entry.lastRecoveryAt >= 450) {
          entry.lastRecoveryAt = now;
          onRequestRecoveryRef.current?.(deviceId);
        }
      }
    },
    [getOrCreateDeviceEntry, configureDeviceDecoder]
  );

  const resetDecoder = useCallback((deviceId?: string) => {
    if (deviceId) {
      const entry = devicesRef.current.get(deviceId);
      entry?.lease.invalidate();
      engineRef.current?.clearDevice(deviceId);
      if (entry) {
        if (entry.decoder && entry.decoder.state !== 'closed') {
          try {
            entry.decoder.close();
          } catch {}
          entry.decoder = null;
        }
        entry.hasKeyframe = false;
        entry.needsRecovery = deviceId.startsWith('wifi-');
        entry.received = entry.decoded = 0;
        entry.spsPps = null;
        entry.lastRecoveryAt = 0;
        if (entry.canvas) {
          engineRef.current?.attachCanvas(deviceId, entry.canvas);
          configureDeviceDecoder(deviceId, entry.currentCodec);
        }
      }
    } else {
      devicesRef.current.forEach((entry, id) => {
        entry.lease.invalidate();
        engineRef.current?.clearDevice(id);
        if (entry.decoder && entry.decoder.state !== 'closed') {
          try {
            entry.decoder.close();
          } catch {}
        }
        entry.decoder = null;
        entry.hasKeyframe = false;
        entry.needsRecovery = false;
      });
    }
  }, [configureDeviceDecoder]);

  // Clean up all decoders and FluidRenderEngine on unmount
  useEffect(() => {
    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
      devicesRef.current.forEach((entry) => {
        entry.lease.invalidate();
        if (entry.decoder && entry.decoder.state !== 'closed') {
          try {
            entry.decoder.close();
          } catch {}
        }
      });
      devicesRef.current.clear();
    };
  }, []);

  return {
    registerCanvas,
    unregisterCanvas,
    decodeChunk,
    resetDecoder,
    fpsMap,
    renderMetricsMap,
  };
}

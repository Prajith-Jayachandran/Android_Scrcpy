'use client';

import React from 'react';
import { Activity, Gauge, Cpu, Monitor, Zap } from 'lucide-react';
import { StreamMeta } from '../lib/types';
import type { DeviceRenderMetrics } from '../lib/fluidRenderEngine';

export type WirelessSample = {encoded:number;submitted:number;peakBytes:number;relayDrops:number;at:number};
interface DiagnosticsPanelProps {
  wireless?: boolean;
  sample?: WirelessSample;
  fps: number;
  meta: StreamMeta | null;
  isStreaming: boolean;
  networkRttMs?: number;
  renderMetrics?: DeviceRenderMetrics | null;
}

export const DiagnosticsPanel: React.FC<DiagnosticsPanelProps> = ({
  fps,
  meta,
  isStreaming,
  wireless, sample,
  networkRttMs,
  renderMetrics,
}) => {
  const live = sample && Date.now()-sample.at < 3500 ? sample : null;
  const drawnFps = renderMetrics ? renderMetrics.drawnFps : fps;
  const droppedFrames = renderMetrics ? renderMetrics.droppedFrames : 0;
  const pacingMs = renderMetrics ? renderMetrics.framePacingMs : 0;
  const videoDelayMs = renderMetrics ? renderMetrics.videoDelayMs : 0;

  return (
    <div className="ultra-glass-card rounded-2xl p-5 flex flex-col gap-3 relative overflow-hidden">
      <div className="flex items-center justify-between mb-1">
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399] animate-pulse" />
          <h3 className="text-xs font-bold tracking-wider uppercase text-slate-200">
            Hardware Telemetry
          </h3>
        </div>
        <div className="flex items-center gap-1 text-[10px] text-rose-300 font-mono bg-rose-500/10 px-2 py-0.5 rounded-full border border-rose-500/25">
          <Zap className="w-2.5 h-2.5" />
          <span>FLUID RENDER</span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        {/* Actual Drawn FPS + Dropped + Pacing */}
        <div className="neo-well rounded-xl p-3 flex flex-col gap-1 relative overflow-hidden group">
          <div className="flex items-center justify-between text-slate-400 text-[11px]">
            <span>Drawn FPS</span>
            <Gauge className="w-3.5 h-3.5 text-rose-400" />
          </div>
          <div className="text-lg font-black font-mono tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-emerald-400 to-cyan-400">
            {isStreaming ? `${drawnFps} FPS` : '-- FPS'}
          </div>
          <div className="text-[10px] text-slate-400 font-mono">
            {isStreaming ? `Drop: ${droppedFrames} · Pace: ${pacingMs}ms` : 'Standby'}
          </div>
        </div>

        {/* Network RTT vs Video Delay */}
        <div className="neo-well rounded-xl p-3 flex flex-col gap-1">
          <div className="flex items-center justify-between text-slate-400 text-[11px]">
            <span>Local / Render</span>
            <Activity className="w-3.5 h-3.5 text-cyan-400" />
          </div>
          <div className="text-sm font-black font-mono tracking-tight text-cyan-300">
            {isStreaming ? `${typeof networkRttMs === 'number' ? `${networkRttMs}ms` : '--'} / ${videoDelayMs}ms` : '-- / --'}
          </div>
          <div className="text-[10px] text-slate-500 font-mono">
            {isStreaming ? 'Server RTT · Draw wait' : 'Standby'}
          </div>
        </div>

        {wireless && isStreaming && (
          <section className="col-span-2 neo-well rounded-xl px-3 py-2 text-xs text-slate-300" aria-label="Wireless video stages">
            <div className="flex justify-between mb-2 text-slate-400">
              <span>Wi-Fi pipeline</span><span>Frames/s</span>
            </div>
            <dl className="grid grid-cols-5 gap-1 text-center">
              {Object.entries({Encode:live?.encoded, Send:live?.submitted, Receive:renderMetrics?.receivedFps, Decode:renderMetrics?.decodedFps, Draw:drawnFps}).map(([label,value]) =>
                <div key={label}><dt className="text-[10px]">{label}</dt><dd className="font-mono text-sm text-white">{value ?? '—'}</dd></div>)}
            </dl>
            <p className="mt-2 text-[10px] text-slate-400">{live
              ? 'Peak phone queue ' + Math.ceil(live.peakBytes/1024) + ' KiB · Relay drops ' + live.relayDrops
              : 'Waiting for phone statistics'}</p>
          </section>
        )}
        {/* Resolution */}
        <div className="neo-well rounded-xl p-3 flex flex-col gap-1">
          <div className="flex items-center justify-between text-slate-400 text-[11px]">
            <span>Resolution</span>
            <Monitor className="w-3.5 h-3.5 text-amber-400" />
          </div>
          <div className="text-xs font-mono font-bold text-slate-200 mt-1">
            {isStreaming && meta ? `${meta.width} × ${meta.height}` : '-- × --'}
          </div>
          <div className="text-[10px] text-slate-500 font-mono">
            {isStreaming && meta?.physicalWidth ? `Phys ${meta.physicalWidth}×${meta.physicalHeight}` : 'Auto-Detect'}
          </div>
        </div>

        {/* Decoder Architecture */}
        <div className="neo-well rounded-xl p-3 flex flex-col gap-1">
          <div className="flex items-center justify-between text-slate-400 text-[11px]">
            <span>Pipeline</span>
            <Cpu className="w-3.5 h-3.5 text-rose-300" />
          </div>
          <div className="text-xs font-mono font-bold text-rose-200 mt-1">
            WebCodecs RAF
          </div>
          <div className="text-[10px] text-slate-400 font-mono">
            1-Slot Latest Frame
          </div>
        </div>
      </div>
    </div>
  );
};

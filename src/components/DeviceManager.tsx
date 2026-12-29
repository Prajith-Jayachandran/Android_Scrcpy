'use client';

import React, { useState } from 'react';
import { DeviceInfo } from '../lib/types';
import { Smartphone, RefreshCw, Play, Square, CheckCircle, AlertTriangle, XCircle, Usb, Plus, ShieldAlert, Lock, Wifi } from 'lucide-react';

interface DeviceManagerProps {
  connectionMode: 'all' | 'wired' | 'wireless';
  onConnectionModeChange: (mode: 'all' | 'wired' | 'wireless') => void;
  nativeTouch: boolean;
  onNativeTouchChange: (enabled: boolean) => void;
  onCheckApp: () => void;
  appCheck: string | null;
  devices: DeviceInfo[];
  selectedDeviceId: string;
  streamingDeviceIds?: Set<string>;
  onSelectDevice: (id: string) => void;
  onRefresh: () => void;
  isScanning: boolean;
  isStreaming: boolean;
  onStartStream: () => void;
  onStopStream: () => void;
  rootAllowlist?: string[];
  onUpdateRootAllowlist?: (packages: string[]) => void;
  onOpenWifiPairing?: () => void;
}

export const DeviceManager: React.FC<DeviceManagerProps> = ({
  connectionMode,
  onConnectionModeChange,
  nativeTouch, onNativeTouchChange, onCheckApp, appCheck,
  devices,
  selectedDeviceId,
  streamingDeviceIds = new Set(),
  onSelectDevice,
  onRefresh,
  isScanning,
  isStreaming,
  onStartStream,
  onStopStream,
  rootAllowlist = [],
  onUpdateRootAllowlist,
  onOpenWifiPairing,
}) => {
  const modeDevices =
    connectionMode === 'all'
      ? devices
      : devices.filter((d) => (connectionMode === 'wireless' ? !!d.isWireless : !d.isWireless));
  const selectedDevice = modeDevices.find((d) => d.id === selectedDeviceId) || devices.find((d) => d.id === selectedDeviceId);
  const [pkgInput, setPkgInput] = useState('');

  return (
    <div className="ultra-glass-card rounded-2xl p-5 flex flex-col gap-4 relative overflow-hidden group">
      {/* Decorative ambient top glow line */}
      <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-indigo-500/50 to-transparent" />

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 shrink-0 rounded-lg bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shadow-sm">
            {connectionMode === 'wireless' ? <Wifi className="w-4 h-4 text-cyan-400" /> : <Smartphone className="w-4 h-4" />}
          </div>
          <div className="min-w-0">
            <h2 className="text-xs font-bold tracking-wider uppercase text-slate-200 truncate">
              {connectionMode === 'all'
                ? 'Hybrid Hardware Link'
                : connectionMode === 'wireless'
                  ? 'Wi-Fi Hardware Link'
                  : 'USB Hardware Link'}
            </h2>
            <p className="text-[10px] text-slate-400 truncate">
              {connectionMode === 'all'
                ? 'USB + Wireless Bridge'
                : connectionMode === 'wireless'
                  ? 'Wireless Companion Bridge'
                  : 'Multi-Device USB Bridge'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {(connectionMode === 'wireless' || connectionMode === 'all') && onOpenWifiPairing && (
            <button
              type="button"
              onClick={onOpenWifiPairing}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-200 text-[11px] font-semibold whitespace-nowrap transition-all"
              title="Pair a phone over Wi-Fi / Mobile Hotspot via QR code"
            >
              <Wifi className="w-3.5 h-3.5 shrink-0" />
              <span>Pair QR</span>
            </button>
          )}
          {(connectionMode === 'wired' || connectionMode === 'all') && (
            <button
              onClick={onRefresh}
              disabled={isScanning}
              className="p-2 rounded-xl bg-slate-800/50 hover:bg-slate-700/60 border border-slate-700/60 text-slate-300 hover:text-white transition-all disabled:opacity-40 shadow-sm group/btn"
              title="Scan for New USB Devices &amp; Connect to Tool"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin text-indigo-400' : 'group-hover/btn:rotate-90 transition-transform'}`} />
            </button>
          )}
        </div>
      </div>

      {/* Mode Switcher Dropdown (All / Wired / Wireless) */}
      <div className="flex items-center justify-between gap-2 bg-slate-950/60 border border-white/10 rounded-xl px-3 py-2">
        <span className="text-[11px] font-semibold text-slate-300 whitespace-nowrap">Connection Mode</span>
        <select
          value={connectionMode}
          onChange={(e) => onConnectionModeChange(e.target.value as 'all' | 'wired' | 'wireless')}
          className="bg-slate-900 border border-slate-700/80 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-cyan-200 outline-none focus:border-cyan-400 cursor-pointer"
        >
          <option value="all">All (Wired + Wireless)</option>
          <option value="wired">Wired (USB)</option>
          <option value="wireless">Wireless (Wi-Fi / Hotspot)</option>
        </select>
      </div>

      {/* Device Selector Dropdown */}
      <div className="flex flex-col gap-2">
        <div className="relative">
          <select
            value={modeDevices.some(d => d.id === selectedDeviceId) ? selectedDeviceId : ''}
            onChange={(e) => onSelectDevice(e.target.value)}
            disabled={modeDevices.length === 0}
            className="w-full bg-slate-950/70 border border-slate-700/80 rounded-xl px-3.5 py-2.5 text-xs text-slate-100 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20 transition-all disabled:opacity-50 cursor-pointer appearance-none"
          >
            {modeDevices.length === 0 ? (
              <option value="">
                {connectionMode === 'all'
                  ? 'No USB or wireless devices connected'
                  : connectionMode === 'wireless'
                    ? 'No wireless phones paired'
                    : 'No USB devices connected'}
              </option>
            ) : (
              modeDevices.map((device, index) => {
                const brand =
                  device.model ||
                  device.product ||
                  (device.status === 'unauthorized' ? `Device (${device.id.substring(0, 8)})` : 'Android Device');
                const isMirroring = streamingDeviceIds.has(device.id);
                const isSelected = device.id === selectedDeviceId;
                const transportTag = connectionMode === 'all' ? (device.isWireless ? ' [Wi-Fi]' : ' [USB]') : '';

                return (
                  <option key={device.id} value={device.id} className="bg-slate-900 text-slate-100 py-1">
                    Tab #{index + 1}: {brand}{transportTag} {device.status === 'unauthorized' ? '⚠️ (Unauthorized)' : isMirroring ? '🟢 (Mirroring)' : isSelected ? '🔵 (Selected)' : '⚪ (Ready)'}
                  </option>
                );
              })
            )}
          </select>
          <div className="absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400 text-xs">
            ▼
          </div>
        </div>

        {/* Status Badge + Root Badge */}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {selectedDevice ? (
            selectedDevice.status === 'device' ? (
              <>
                <div className="inline-flex items-center gap-1.5 text-emerald-400 bg-emerald-950/40 border border-emerald-500/30 px-3 py-1 rounded-full text-[11px] shadow-[0_0_12px_rgba(16,185,129,0.15)] font-medium">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  <span>
                    {selectedDevice.model || selectedDevice.product || 'Device'} • {selectedDevice.isWireless ? 'Wi-Fi / Hotspot' : 'Ready via USB'}
                  </span>
                </div>
                {selectedDevice.rooted !== undefined && (
                  <div
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold border ${
                      selectedDevice.rooted
                        ? 'text-rose-300 bg-rose-950/40 border-rose-500/40'
                        : 'text-slate-400 bg-slate-900/50 border-slate-700/50'
                    }`}
                  >
                    {selectedDevice.rooted ? (
                      <>
                        <ShieldAlert className="w-3 h-3" />
                        <span>Rooted ({selectedDevice.rootMethod || 'su'})</span>
                      </>
                    ) : (
                      <>
                        <Lock className="w-3 h-3" />
                        <span>Non-Rooted</span>
                      </>
                    )}
                  </div>
                )}
              </>
            ) : selectedDevice.status === 'unauthorized' ? (
              <div className="inline-flex items-center gap-1.5 text-amber-400 bg-amber-950/40 border border-amber-500/30 px-3 py-1 rounded-full text-[11px] font-medium">
                <AlertTriangle className="w-3 h-3" />
                <span>Confirm RSA Prompt on Phone Screen</span>
              </div>
            ) : (
              <div className="inline-flex items-center gap-1.5 text-slate-400 bg-slate-800/40 border border-slate-700/40 px-3 py-1 rounded-full text-[11px]">
                <XCircle className="w-3 h-3" />
                <span>Device Offline</span>
              </div>
            )
          ) : (
            <div className="inline-flex items-center gap-1.5 text-slate-500 bg-slate-900/40 px-3 py-1 rounded-full text-[11px]">
              <span>
                {connectionMode === 'all'
                  ? 'Connect USB or click Pair QR for Wi-Fi...'
                  : connectionMode === 'wireless'
                    ? 'Click Pair QR to connect via Wi-Fi...'
                    : 'Waiting for USB connection...'}
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="border-t border-white/10 pt-3 text-xs text-slate-300">
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2">
            <input type="checkbox" className="accent-indigo-500" checked={nativeTouch}
              disabled={isStreaming || !selectedDeviceId}
              onChange={e => onNativeTouchChange(e.target.checked)} />
            Native live touch
          </label>
          {isStreaming && <button type="button" onClick={onCheckApp}
            className="rounded-lg bg-indigo-500/15 px-2 py-1 text-indigo-200 hover:bg-indigo-500/30">
            Check app
          </button>}
        </div>
        {isStreaming && appCheck && <p role="status" className="mt-2 break-all text-slate-400">{appCheck}</p>}
        {selectedDevice?.rooted && onUpdateRootAllowlist && (
          <div className="mt-3 pt-2.5 border-t border-white/10 flex flex-col gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-rose-300">
              Root App Data Allowlist
            </span>
            <form
              className="flex gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                const pkg = pkgInput.trim();
                if (!/^[a-zA-Z][a-zA-Z0-9_.]*$/.test(pkg) || rootAllowlist.includes(pkg)) return;
                onUpdateRootAllowlist([...rootAllowlist, pkg]);
                setPkgInput('');
              }}
            >
              <input
                type="text"
                value={pkgInput}
                onChange={(e) => setPkgInput(e.target.value)}
                placeholder="com.example.app"
                className="flex-1 bg-slate-950/70 border border-slate-700/70 rounded-lg px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-rose-400"
              />
              <button
                type="submit"
                className="px-2 py-1 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-200 hover:bg-rose-500/30 text-[11px]"
              >
                <Plus className="w-3 h-3" />
              </button>
            </form>
            {rootAllowlist.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {rootAllowlist.map((pkg) => (
                  <button
                    key={pkg}
                    type="button"
                    onClick={() => onUpdateRootAllowlist(rootAllowlist.filter((p) => p !== pkg))}
                    className="px-2 py-0.5 rounded bg-rose-950/50 border border-rose-500/30 text-[10px] text-rose-200 hover:bg-rose-900/60"
                    title="Click to remove from root allowlist"
                  >
                    {pkg} ×
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Streaming Action Controls (Shown ONLY when selected device is a Wired USB phone) */}
      {selectedDevice && !selectedDevice.isWireless && modeDevices.length > 0 && (
        <div className="grid grid-cols-2 gap-2.5 pt-1">
        <button
          onClick={onStartStream}
          disabled={isStreaming || !selectedDeviceId || selectedDevice?.status !== 'device'}
          className="relative group/btn flex items-center justify-center gap-1.5 px-2 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-500 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white font-semibold text-xs transition-all shadow-[0_4px_20px_rgba(99,102,241,0.35)] disabled:opacity-40 disabled:cursor-not-allowed disabled:shadow-none overflow-hidden"
        >
          {/* Glass sheen on button hover */}
          <div className="absolute inset-0 w-1/2 h-full bg-white/20 skew-x-12 -translate-x-full group-hover/btn:translate-x-[300%] transition-transform duration-1000 ease-in-out pointer-events-none" />
          <Play className="w-3.5 h-3.5 fill-current" />
          <span>Start Mirror</span>
        </button>

        <button
          onClick={onStopStream}
          disabled={!isStreaming}
          className="flex items-center justify-center gap-1.5 px-2 py-2.5 rounded-xl bg-slate-900/80 hover:bg-rose-950/40 border border-slate-700/80 hover:border-rose-500/40 text-slate-300 hover:text-rose-300 font-semibold text-xs transition-all disabled:opacity-40 disabled:cursor-not-allowed shadow-sm"
        >
          <Square className="w-3.5 h-3.5 fill-current" />
          <span>Stop Stream</span>
        </button>
      </div>
      )}
    </div>
  );
};

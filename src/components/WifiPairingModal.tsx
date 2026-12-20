'use client';

import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Wifi, X, RefreshCw } from 'lucide-react';

export interface WifiPairingPayload {
  ips: string[];
  port: number;
  pairingToken: string;
  certFingerprint: string;
  expiresAt: number;
}

interface WifiPairingModalProps {
  open: boolean;
  pairing: WifiPairingPayload | null;
  onClose: () => void;
  onRegenerate: () => void;
}

export const WifiPairingModal: React.FC<WifiPairingModalProps> = ({
  open,
  pairing,
  onClose,
  onRegenerate,
}) => {
  const [qrUrl, setQrUrl] = useState<string>('');

  useEffect(() => {
    if (!open || !pairing) {
      setQrUrl('');
      return;
    }
    const payload = JSON.stringify({
      ips: pairing.ips,
      port: pairing.port,
      pairingToken: pairing.pairingToken,
      certFingerprint: pairing.certFingerprint,
    });
    void QRCode.toDataURL(payload, { width: 220, margin: 1 })
      .then(setQrUrl)
      .catch(() => setQrUrl(''));
  }, [open, pairing]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="ultra-glass-card rounded-2xl border border-cyan-500/30 w-full max-w-md p-5 flex flex-col gap-4 relative">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-300">
              <Wifi className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Pair Phone via Wi-Fi / Hotspot</h3>
              <p className="text-[11px] text-slate-400">No USB Debugging or Developer Options needed</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800/60 text-slate-300 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-col items-center gap-3 bg-slate-950/70 border border-white/10 rounded-xl p-4">
          {qrUrl ? (
            <img src={qrUrl} alt="Aether Mirror Wi-Fi Pairing QR Code" className="rounded-lg bg-white p-2 w-48 h-48" />
          ) : (
            <div className="w-48 h-48 flex items-center justify-center text-xs text-slate-400">
              Generating QR...
            </div>
          )}
          <p className="text-[11px] text-slate-300 text-center">
            Open the <span className="text-cyan-300 font-semibold">Aether Companion</span> app on your phone (on the same Wi-Fi or Mobile Hotspot) and scan this QR code.
          </p>
        </div>

        {pairing && (
          <div className="bg-slate-950/60 border border-white/10 rounded-xl p-3 text-[11px] font-mono text-slate-300 flex flex-col gap-1">
            <div><span className="text-slate-500">LAN IPs:</span> {pairing.ips.join(', ') || 'None detected'}</div>
            <div><span className="text-slate-500">Port:</span> {pairing.port} (TLS 1.3)</div>
            <div className="truncate"><span className="text-slate-500">Token:</span> {pairing.pairingToken}</div>
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onRegenerate}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 hover:bg-cyan-500/30 text-xs font-semibold"
          >
            <RefreshCw className="w-3.5 h-3.5" /> New QR Code
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-xl bg-slate-800 text-slate-200 hover:bg-slate-700 text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

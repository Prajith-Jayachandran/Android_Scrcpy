'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  Terminal as TerminalIcon,
  ShieldAlert,
  Play,
  Trash2,
  Copy,
  Check,
  Search,
  Layers,
  Globe,
  Key,
  Code2,
  Lock,
  Database,
  Radio,
  Cpu,
  ClipboardCheck,
} from 'lucide-react';
import { DeviceInfo } from '../lib/types';

export interface ReModule {
  id: string;
  number: number;
  title: string;
  subtitle: string;
  category: string;
  icon: React.ReactNode;
  adbNamespace?: 'pm' | 'dumpsys' | 'am' | 'settings' | 'logcat' | 'cmd' | 'su';
  buildArgs?: (pkg: string) => string[];
  mcpHint: string;
}

const RE_MODULES: ReModule[] = [
  {
    id: 'tap-to-source',
    number: 1,
    title: 'Tap-to-Source (UI → Code)',
    subtitle: 'Map foreground Activity & view resource-ids to JADX Java/Kotlin handlers',
    category: 'UI / JADX',
    icon: <Layers className="w-4 h-4 text-cyan-300" />,
    adbNamespace: 'dumpsys',
    buildArgs: () => ['window', 'windows'],
    mcpHint: 'Use dump_ui_tree + jadx_read_source on the active Activity class',
  },
  {
    id: 'exported-components',
    number: 2,
    title: 'Exported Components & Deep Links',
    subtitle: 'Audit exported activities, services & intent-filters without permission guards',
    category: 'Manifest',
    icon: <ShieldAlert className="w-4 h-4 text-amber-300" />,
    adbNamespace: 'dumpsys',
    buildArgs: (pkg) => ['package', pkg],
    mcpHint: 'Use jadx_inspect_manifest to list exported components & URI schemes',
  },
  {
    id: 'network-cleartext',
    number: 3,
    title: 'Network Security & Cleartext',
    subtitle: 'Inspect network_security_config.xml, http:// URLs & TLS pinning',
    category: 'Network',
    icon: <Globe className="w-4 h-4 text-indigo-300" />,
    adbNamespace: 'dumpsys',
    buildArgs: (pkg) => ['netstats', 'detail'],
    mcpHint: 'Audit network_security_config.xml & TrustManager via jadx_security_audit',
  },
  {
    id: 'secret-scanner',
    number: 4,
    title: 'Secret & Firebase Scanner',
    subtitle: 'Scan strings.xml, BuildConfig & assets for leaked API keys or tokens',
    category: 'Secrets',
    icon: <Key className="w-4 h-4 text-rose-300" />,
    adbNamespace: 'pm',
    buildArgs: (pkg) => ['path', pkg],
    mcpHint: 'Pull APK from pm path & scan BuildConfig/strings.xml with JADX MCP',
  },
  {
    id: 'webview-bridge',
    number: 5,
    title: 'WebView & JS-Bridge Mapper',
    subtitle: 'Detect setJavaScriptEnabled, addJavascriptInterface & SSL error overrides',
    category: 'WebView',
    icon: <Code2 className="w-4 h-4 text-purple-300" />,
    adbNamespace: 'dumpsys',
    buildArgs: (pkg) => ['package', pkg],
    mcpHint: 'Search JADX classes for addJavascriptInterface & onReceivedSslError',
  },
  {
    id: 'permission-diff',
    number: 6,
    title: 'Permission vs. Usage Diff',
    subtitle: 'Compare declared manifest permissions with live AppOps runtime usage',
    category: 'Privacy',
    icon: <Lock className="w-4 h-4 text-emerald-300" />,
    adbNamespace: 'dumpsys',
    buildArgs: (pkg) => ['appops', pkg],
    mcpHint: 'Compare dumpsys appops output against jadx_inspect_manifest permissions',
  },
  {
    id: 'storage-backup',
    number: 7,
    title: 'At-Rest Storage & allowBackup',
    subtitle: 'Audit allowBackup, SharedPreferences & SQLite (root allowlist supported)',
    category: 'Storage',
    icon: <Database className="w-4 h-4 text-cyan-300" />,
    adbNamespace: 'dumpsys',
    buildArgs: (pkg) => ['backup'],
    mcpHint: 'Check allowBackup in manifest & inspect allowlisted /data/data/<pkg>',
  },
  {
    id: 'provider-receiver',
    number: 8,
    title: 'Provider & Receiver Guard',
    subtitle: 'Verify ContentProvider URI permissions, openFile() & BroadcastReceiver guards',
    category: 'IPC',
    icon: <Radio className="w-4 h-4 text-amber-300" />,
    adbNamespace: 'dumpsys',
    buildArgs: (pkg) => ['package', pkg],
    mcpHint: 'Inspect exported providers & receivers via jadx_inspect_manifest',
  },
  {
    id: 'crypto-hygiene',
    number: 9,
    title: 'Crypto & Keystore Hygiene',
    subtitle: 'Detect AES/ECB, static IVs, hardcoded keys & weak hashes vs Android KeyStore',
    category: 'Crypto',
    icon: <Cpu className="w-4 h-4 text-indigo-300" />,
    adbNamespace: 'pm',
    buildArgs: (pkg) => ['dump', pkg],
    mcpHint: 'Run jadx_security_audit for Cipher.getInstance & SecretKeySpec usage',
  },
  {
    id: 'owasp-masvs',
    number: 10,
    title: 'OWASP MASVS Scorecard',
    subtitle: 'Combine static JADX + live device posture into a structured audit report',
    category: 'Compliance',
    icon: <ClipboardCheck className="w-4 h-4 text-emerald-300" />,
    adbNamespace: 'settings',
    buildArgs: () => ['get', 'global', 'adb_enabled'],
    mcpHint: 'Run full MASVS checklist across JADX + live MCP device telemetry',
  },
];

interface TerminalLine {
  id: string;
  ts: string;
  kind: 'cmd' | 'out' | 'err' | 'info';
  text: string;
}

interface ReverseEngineerWorkspaceProps {
  device: DeviceInfo | null;
  onRunAdbAction: (namespace: string, args: string[]) => Promise<string>;
  onDetectForeground: () => Promise<string>;
}

export const ReverseEngineerWorkspace: React.FC<ReverseEngineerWorkspaceProps> = ({
  device,
  onRunAdbAction,
  onDetectForeground,
}) => {
  const [targetPkg, setTargetPkg] = useState('com.android.settings');
  const [activeModuleId, setActiveModuleId] = useState<string>(RE_MODULES[0].id);
  const [cmdInput, setCmdInput] = useState('');
  const [running, setRunning] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [lines, setLines] = useState<TerminalLine[]>([
    {
      id: 'init-1',
      ts: new Date().toLocaleTimeString(),
      kind: 'info',
      text: 'Aether Reverse Engineer Studio ready. Select any of the 10 modules or type an allowlisted ADB command (pm, dumpsys, am, settings, logcat, cmd, su).',
    },
    {
      id: 'init-2',
      ts: new Date().toLocaleTimeString(),
      kind: 'info',
      text: 'MCP Server is active on loopback /mcp — AI clients (Antigravity, Claude, Codex) can query this device concurrently.',
    },
  ]);

  const termEndRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    termEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [lines]);

  const appendLine = (kind: TerminalLine['kind'], text: string) => {
    setLines((prev) => [
      ...prev.slice(-140),
      { id: `${Date.now()}-${Math.random()}`, ts: new Date().toLocaleTimeString(), kind, text },
    ]);
  };

  const executeAdb = async (label: string, namespace: string, args: string[]) => {
    if (!device) {
      appendLine('err', 'No device selected. Connect a USB or Wi-Fi device in the sidebar.');
      return;
    }
    if (device.isWireless) {
      appendLine('info', `[${label}] Wireless device selected — ADB shell requires USB debugging. Use MCP tools (context, dump_ui_tree, get_app_monitor) or connect USB for pm/dumpsys.`);
      return;
    }
    setRunning(true);
    appendLine('cmd', `$ adb -s ${device.id} shell ${namespace} ${args.join(' ')}`);
    try {
      const output = await onRunAdbAction(namespace, args);
      const trimmed = (output || '').trim();
      appendLine('out', trimmed ? trimmed.slice(0, 6000) : '(empty output)');
    } catch (err) {
      appendLine('err', (err as Error).message || 'Command failed');
    } finally {
      setRunning(false);
    }
  };

  const handleRunModule = async (mod: ReModule) => {
    setActiveModuleId(mod.id);
    const pkg = targetPkg.trim() || 'com.android.settings';
    appendLine('info', `[Module #${mod.number}: ${mod.title}] MCP Hint: ${mod.mcpHint}`);
    if (mod.adbNamespace && mod.buildArgs) {
      await executeAdb(mod.title, mod.adbNamespace, mod.buildArgs(pkg));
    }
  };

  const handleTerminalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = cmdInput.trim();
    if (!raw) return;
    setCmdInput('');

    if (raw === 'clear') {
      setLines([]);
      return;
    }
    if (raw === 'help') {
      appendLine(
        'info',
        'Allowed namespaces: pm, dumpsys, am, settings, logcat, cmd, su (rooted + allowlisted). Examples: "pm path com.example.app", "dumpsys appops com.example.app", "logcat -d -t 40", "clear".'
      );
      return;
    }

    const parts = raw.split(/\s+/);
    const ns = parts[0];
    const args = parts.slice(1);
    await executeAdb('terminal', ns, args);
  };

  const handleDetectPkg = async () => {
    try {
      const pkg = await onDetectForeground();
      if (pkg) {
        setTargetPkg(pkg);
        appendLine('info', `Detected foreground package: ${pkg}`);
      } else {
        appendLine('err', 'Could not detect foreground package. Ensure phone is unlocked.');
      }
    } catch (err) {
      appendLine('err', (err as Error).message || 'Foreground detection failed');
    }
  };

  const activeModule = RE_MODULES.find((m) => m.id === activeModuleId) || RE_MODULES[0];

  return (
    <div className="w-full max-w-6xl h-full flex flex-col gap-4 overflow-hidden">
      {/* Top Target Package & MCP Audit Bar */}
      <div className="ultra-glass-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-1 min-w-[260px]">
          <Search className="w-4 h-4 text-rose-400 shrink-0" />
          <input
            type="text"
            value={targetPkg}
            onChange={(e) => setTargetPkg(e.target.value)}
            placeholder="Target Android package (e.g. com.example.app)"
            className="neo-well w-full rounded-xl px-3 py-1.5 text-xs font-mono text-slate-100 outline-none focus:border-rose-400"
          />
          <button
            type="button"
            onClick={handleDetectPkg}
            className="btn-3d-hardware px-3 py-1.5 rounded-xl text-rose-200 text-xs font-semibold whitespace-nowrap"
          >
            Detect App
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            const prompt = `Using Aether Mirror MCP for device ${device?.id || '<deviceId>'} and package ${targetPkg}, run ${activeModule.title}: ${activeModule.mcpHint}`;
            navigator.clipboard.writeText(prompt).then(() => {
              setCopiedPrompt(true);
              setTimeout(() => setCopiedPrompt(false), 1800);
            });
          }}
          className="btn-3d-hardware flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-rose-200 text-xs font-semibold"
        >
          {copiedPrompt ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copiedPrompt ? 'Copied MCP Prompt' : 'Copy MCP Audit Prompt'}</span>
        </button>
      </div>

      {/* 10 Reverse Engineering & Security Modules Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
        {RE_MODULES.map((mod) => {
          const isSelected = mod.id === activeModuleId;
          return (
            <button
              key={mod.id}
              type="button"
              onClick={() => handleRunModule(mod)}
              disabled={running}
              className={`text-left rounded-xl p-3 border transition-all flex flex-col gap-1.5 holo-3d-card ${
                isSelected
                  ? 'ultra-glass-card border-rose-400/70 shadow-[0_0_24px_rgba(225,29,72,0.28)]'
                  : 'neo-well hover:border-rose-500/45'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1.5">
                  {mod.icon}
                  <span className="text-[10px] font-mono text-slate-400">#{mod.number}</span>
                </div>
                <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-rose-950/70 border border-rose-500/30 text-rose-200">
                  {mod.category}
                </span>
              </div>
              <div className="text-[11px] font-bold text-slate-100 leading-tight">{mod.title}</div>
              <div className="text-[10px] text-slate-400 line-clamp-2 leading-snug">{mod.subtitle}</div>
            </button>
          );
        })}
      </div>

      {/* Interactive RE / ADB / MCP Terminal (Replaces Canvas in RE Mode) */}
      <div className="flex-1 min-h-[260px] ultra-glass-card rounded-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 bg-[#090406]/90 border-b border-rose-500/20">
          <div className="flex items-center gap-2 text-xs font-semibold text-rose-200">
            <TerminalIcon className="w-4 h-4 text-rose-400" />
            <span className="glitch-title">RE &amp; Security Terminal</span>
            <span className="text-[10px] font-mono text-slate-400">
              {device ? `(${device.model || device.id})` : '(No device)'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleRunModule(activeModule)}
              disabled={running}
              className="btn-3d-hardware flex items-center gap-1 px-2.5 py-1 rounded-lg text-rose-200 text-[11px] font-semibold disabled:opacity-40"
            >
              <Play className="w-3 h-3" />
              <span>Run #{activeModule.number}</span>
            </button>
            <button
              type="button"
              onClick={() => setLines([])}
              className="btn-3d-hardware p-1.5 rounded-lg text-slate-300"
              title="Clear terminal"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 font-mono text-[11px] space-y-1.5 neo-well">
          {lines.map((line) => (
            <div key={line.id} className="whitespace-pre-wrap break-words leading-relaxed">
              <span className="text-slate-600 mr-2">[{line.ts}]</span>
              <span
                className={
                  line.kind === 'cmd'
                    ? 'text-cyan-300 font-semibold'
                    : line.kind === 'err'
                      ? 'text-rose-400'
                      : line.kind === 'info'
                        ? 'text-indigo-300'
                        : 'text-slate-200'
                }
              >
                {line.text}
              </span>
            </div>
          ))}
          <div ref={termEndRef} />
        </div>

        <form onSubmit={handleTerminalSubmit} className="flex items-center gap-2 px-3 py-2.5 bg-slate-950/90 border-t border-white/10">
          <span className="text-cyan-400 font-mono text-xs font-bold">$</span>
          <input
            type="text"
            value={cmdInput}
            onChange={(e) => setCmdInput(e.target.value)}
            placeholder="pm path <pkg> | dumpsys package <pkg> | logcat -d -t 40 | help | clear"
            className="flex-1 bg-transparent text-xs font-mono text-slate-100 outline-none placeholder:text-slate-500"
          />
          <button
            type="submit"
            disabled={running}
            className="px-3 py-1 rounded-lg bg-indigo-500/25 hover:bg-indigo-500/40 border border-indigo-500/40 text-indigo-100 text-xs font-semibold disabled:opacity-40"
          >
            Run
          </button>
        </form>
      </div>
    </div>
  );
};

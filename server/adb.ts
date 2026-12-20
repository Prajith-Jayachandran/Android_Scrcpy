import { execFile, spawn, ChildProcess } from 'child_process';
import { contextFrom, displaySize, guard, inputArgs, Size } from '../src/lib/input';
import type { AdbNamespace, MacroStep } from '../src/lib/types';
import path from 'path';
import fs from 'fs';
import os from 'os';

export interface DeviceInfo {
  id: string;
  status: 'device' | 'unauthorized' | 'offline' | 'unknown';
  model?: string;
  product?: string;
  isWireless?: boolean;
  rooted?: boolean;
  rootMethod?: 'magisk' | 'kernelsu' | 'su' | 'none';
}

export interface UiNode {
  resourceId: string;
  text: string;
  contentDesc: string;
  className: string;
  bounds: [number, number, number, number];
  center: { x: number; y: number };
  clickable: boolean;
  enabled: boolean;
}

const PACKAGE_RE = /^[a-zA-Z][a-zA-Z0-9_.]*$/;
const ALLOWED_ADB_NAMESPACES = new Set<AdbNamespace>([
  'am', 'pm', 'input', 'settings', 'dumpsys', 'cmd', 'wm', 'logcat', 'monkey', 'su',
]);
const SHELL_META_RE = /[;&|`$<>\\]/;

export class AdbManager {
  private adbPath: string;
  private serverJarPath: string;
  private queues = new Map<string, Promise<unknown>>();

  constructor() {
    this.adbPath = this.resolveAdbPath();
    this.serverJarPath = path.resolve(__dirname, '../bin/scrcpy-server.jar');
  }

  private resolveAdbPath(): string {
    const isWin = process.platform === 'win32';
    const exe = isWin ? '.exe' : '';
    const candidates = [
      path.resolve(__dirname, `../bin/adb${exe}`),
      path.resolve(__dirname, '../bin/adb'),
      path.resolve(os.homedir(), `.local/bin/adb${exe}`),
      path.resolve(os.homedir(), '.local/bin/adb'),
      isWin && process.env.LOCALAPPDATA ? path.resolve(process.env.LOCALAPPDATA, 'Android/Sdk/platform-tools/adb.exe') : null,
      '/usr/local/bin/adb',
      '/usr/bin/adb',
      `adb${exe}`,
      'adb'
    ].filter(Boolean) as string[];

    for (const p of candidates) {
      if (fs.existsSync(p)) {
        try {
          if (!isWin) {
            fs.accessSync(p, fs.constants.X_OK);
          }
          return p;
        } catch {}
      }
    }
    return `adb${exe}`;
  }

  public getAdbPath(): string {
    return this.adbPath;
  }

  // Serialize each device independently. A failed command must never be retried
  // after delivery, since doing so could tap a second screen.
  public async ordered<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id);
    const next = (previous || Promise.resolve()).then(task, task);
    this.queues.set(id, next);
    try { return await next; }
    finally { if (this.queues.get(id) === next) this.queues.delete(id); }
  }

  public shell(id: string, ...args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(this.adbPath, ['-s', id, 'shell', ...args], { timeout: 8000 }, (err, stdout, stderr) => {
        const output = stdout + stderr;
        if (/SecurityException|INJECT_EVENTS|permission (?:denied|denial)/i.test(output))
          return reject(Error('Permission denied. On Xiaomi check USB debugging (Security settings), then reboot and reconnect.'));
        if (/unauthorized/i.test(output)) return reject(Error('Authorize USB debugging on the phone'));
        if (err || /exception|error:|failed|no activities found/i.test(output) && args[0] !== 'wm size')
          return reject(Error('ADB command failed or timed out. Check device connection and permissions.'));
        resolve(stdout);
      });
    });
  }

  public async getDeviceScreenSize(id: string, fallback?: Size): Promise<Size> {
    return this.context(id).then(({width,height}) => ({width,height})).catch(() => {
      if (!fallback) throw Error('Display unavailable');
      return fallback;
    });
  }

  public async context(id: string, identifyLauncher = false) {
    return contextFrom(await this.shell(id, 'wm size',
      '; dumpsys window | grep -E "Display: mDisplayId=|^ +init=|mCurrentFocus=|^ +(mShowingLockscreen|isStatusBarKeyguard|mKeyguardShowing|mRotation|showing)=";',
      identifyLauncher ? 'cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME 2>/dev/null; true' : 'true'));
  }

  public async execute(id: string, step: MacroStep, size: Size, replay: boolean, valid: () => boolean) {
    const ctx = replay ? await this.context(id) : undefined;
    if (ctx) guard(step, ctx);
    if (!valid()) throw Error('Stream changed or replay cancelled');
    await this.shell(id, 'input', ...inputArgs(step, ctx || size));
  }

  public async launch(id: string, pkg: string) {
    if (!/^[a-zA-Z][a-zA-Z0-9_.]*$/.test(pkg)) throw Error('Invalid package');
    await this.shell(id, 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1');
  }

  public async getDevices(): Promise<DeviceInfo[]> {
    return new Promise((resolve) => {
      execFile(this.adbPath, ['devices', '-l'], (err, stdout) => {
        if (err || !stdout) {
          return resolve([]);
        }

        const lines = stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        const headerIdx = lines.findIndex(l => l.toLowerCase().startsWith('list of devices attached'));
        const deviceLines = headerIdx !== -1 ? lines.slice(headerIdx + 1) : lines;
        const devices: DeviceInfo[] = [];

        for (const line of deviceLines) {
          if (line.startsWith('*')) continue;
          const parts = line.split(/\s+/);
          if (parts.length >= 2) {
            if (!/\busb:\S+/.test(line) || !/^[\w.-]{1,200}$/.test(parts[0])) continue;
            const id = parts[0];
            const statusStr = parts[1];
            let status: DeviceInfo['status'] = 'unknown';

            if (statusStr === 'device') status = 'device';
            else if (statusStr === 'unauthorized') status = 'unauthorized';
            else if (statusStr === 'offline') status = 'offline';

            const modelMatch = line.match(/model:([^\s]+)/);
            const productMatch = line.match(/product:([^\s]+)/);

            const cachedRoot = this.rootCache.get(id);
            devices.push({
              id,
              status,
              model: modelMatch ? modelMatch[1] : undefined,
              product: productMatch ? productMatch[1] : undefined,
              ...(cachedRoot ? { rooted: cachedRoot.rooted, rootMethod: cachedRoot.method } : {}),
            });
          }
        }
        resolve(devices);
      });
    });
  }

  public async pushServer(deviceId: string): Promise<boolean> {
    if (!fs.existsSync(this.serverJarPath)) {
      console.error(`[ADB] scrcpy-server.jar not found at ${this.serverJarPath}`);
      return false;
    }

    return new Promise((resolve) => {
      execFile(
        this.adbPath,
        ['-s', deviceId, 'push', this.serverJarPath, '/data/local/tmp/scrcpy-server.jar'],
        (err) => {
          if (err) {
            console.warn('Device setup failed');
            resolve(false);
          } else {
            resolve(true);
          }
        }
      );
    });
  }

  public async forwardPort(deviceId: string, scid: string): Promise<number> {
    return new Promise(resolve => {
      execFile(this.adbPath, ['-s', deviceId, 'forward', 'tcp:0', 'localabstract:scrcpy_' + scid],
        {timeout:8000}, (err, stdout) => resolve(err ? 0 : Number(stdout.trim())));
    });
  }

  public async removeForward(deviceId: string, localPort: number): Promise<void> {
    return new Promise((resolve) => {
      execFile(this.adbPath, ['-s', deviceId, 'forward', '--remove', `tcp:${localPort}`], () => {
        resolve();
      });
    });
  }

  public spawnServer(
    deviceId: string,
    scid: string,
    nativeTouch = false,
    audio = false
  ): ChildProcess {
    const args = [
      '-s', deviceId,
      'shell',
      'CLASSPATH=/data/local/tmp/scrcpy-server.jar',
      'app_process',
      '/',
      'com.genymobile.scrcpy.Server',
      '3.1',
      'tunnel_forward=true',
      'video=true',
      'scid=' + scid,
      'audio=' + audio,
      ...(audio ? ['audio_codec=raw','audio_source=playback','audio_dup=true'] : []),
      'clipboard_autosync=false',
      'control=' + nativeTouch,
      'send_dummy_byte=true',
      'send_codec_meta=true',
      'send_frame_meta=true',
      'send_device_meta=false',
      'video_bit_rate=4000000',
      'max_fps=60'
    ];

    return spawn(this.adbPath, args, {stdio:'ignore'});
  }

  // --------------------------------------------------------------------------
  // Feature #7: Dual-Mode Wired & Wireless Link (Wi-Fi 5GHz & TCP/IP)
  // --------------------------------------------------------------------------
  public async getDeviceIp(deviceId: string): Promise<string | null> {
    return new Promise((resolve) => {
      execFile(this.adbPath, ['-s', deviceId, 'shell', 'ip -f inet addr'], (err, stdout) => {
        if (err || !stdout) return resolve(null);

        // Search for non-loopback inet addresses (e.g. wlan0, ap0, eth0)
        const lines = stdout.split(/\r?\n/);
        let foundIp: string | null = null;

        for (const line of lines) {
          if (line.includes('127.0.0.1')) continue;
          const match = line.match(/inet\s+(\d+\.\d+\.\d+\.\d+)\/\d+/);
          if (match) {
            const ip = match[1];
            // Prioritize standard local subnet IPs (192.168.x.x, 10.x.x.x, 172.16-31.x.x)
            if (ip.startsWith('192.168.') || ip.startsWith('10.') || ip.startsWith('172.')) {
              foundIp = ip;
              if (line.includes('wlan') || line.includes('ap')) break;
            }
          }
        }
        resolve(foundIp);
      });
    });
  }

  public async switchToTcpip(deviceId: string, port = 5555): Promise<boolean> {
    return new Promise((resolve) => {
      execFile(this.adbPath, ['-s', deviceId, 'tcpip', port.toString()], (err) => {
        resolve(!err);
      });
    });
  }

  public async connectWireless(ip: string, port = 5555): Promise<{ success: boolean; message: string }> {
    const target = `${ip}:${port}`;
    return new Promise((resolve) => {
      execFile(this.adbPath, ['connect', target], (err, stdout, stderr) => {
        const out = (stdout || stderr || '').trim();
        if (out.includes('connected to') || out.includes('already connected')) {
          resolve({ success: true, message: out });
        } else {
          resolve({ success: false, message: out || (err ? err.message : 'Failed to connect') });
        }
      });
    });
  }

  public async pairWireless(ip: string, port: number, code: string): Promise<{ success: boolean; message: string }> {
    const target = `${ip}:${port}`;
    return new Promise((resolve) => {
      execFile(this.adbPath, ['pair', target, code], (err, stdout, stderr) => {
        const out = (stdout || stderr || '').trim();
        if (out.toLowerCase().includes('successfully paired')) {
          resolve({ success: true, message: out });
        } else {
          resolve({ success: false, message: out || (err ? err.message : 'Pairing failed') });
        }
      });
    });
  }

  public async disconnectWireless(target: string): Promise<boolean> {
    return new Promise((resolve) => {
      execFile(this.adbPath, ['disconnect', target], (err) => {
        resolve(!err);
      });
    });
  }

  // --------------------------------------------------------------------------
  // Feature #3: Context-Aware Game Detection
  // --------------------------------------------------------------------------
  public async getForegroundPackage(deviceId: string): Promise<string | null> {
    return new Promise((resolve) => {
      execFile(
        this.adbPath,
        ['-s', deviceId, 'shell', "dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'"],
        (err, stdout) => {
          if (err || !stdout) return resolve(null);

          // Example: mFocusedApp=ActivityRecord{... com.pubg.imobile/com.epicgames.ue4.SplashActivity ...}
          const match = stdout.match(/([a-zA-Z0-9._]+)\/([a-zA-Z0-9._]+)/);
          if (match && match[1]) {
            return resolve(match[1]);
          }
          resolve(null);
        }
      );
    });
  }

  public async isPackageGame(deviceId: string, packageName: string): Promise<boolean> {
    // Known game package keywords / common titles
    const gameKeywords = [
      'game', 'pubg', 'genshin', 'freefire', 'cod', 'roblox', 'minecraft',
      'subway', 'asphalt', 'clash', 'supercell', 'riot', 'league', 'bgmi',
      'candycrush', 'unity', 'epicgames', 'fortnite', 'ea.gp', 'netease'
    ];
    const lowerPkg = packageName.toLowerCase();
    if (gameKeywords.some(k => lowerPkg.includes(k))) {
      return true;
    }

    return new Promise((resolve) => {
      execFile(
        this.adbPath,
        ['-s', deviceId, 'shell', `dumpsys package ${packageName} | grep -E 'appCategory|category'`],
        (err, stdout) => {
          if (!err && stdout) {
            if (stdout.includes('appCategory=0') || stdout.toLowerCase().includes('appcategory=game')) {
              return resolve(true);
            }
          }
          resolve(false);
        }
      );
    });
  }

  // --------------------------------------------------------------------------
  // Feature #2: Drag & Drop APK Sideloading & Media Push
  // --------------------------------------------------------------------------
  public async installApk(deviceId: string, apkFilePath: string): Promise<{ success: boolean; message: string; packageName?: string }> {
    return new Promise((resolve) => {
      // 1. Install APK with -r (reinstall) and -g (grant all permissions)
      execFile(
        this.adbPath,
        ['-s', deviceId, 'install', '-r', '-g', apkFilePath],
        async (err, stdout, stderr) => {
          const out = (stdout || stderr || '').trim();
          if (err || !out.includes('Success')) {
            return resolve({
              success: false,
              message: out || (err ? err.message : 'Installation failed')
            });
          }

          // 2. Attempt to resolve launcher package and auto-launch
          execFile(
            this.adbPath,
            ['-s', deviceId, 'shell', 'cmd package resolve-activity --brief', apkFilePath],
            (errResolve, outResolve) => {
              let pkg = '';
              if (!errResolve && outResolve) {
                const lines = outResolve.trim().split(/\r?\n/);
                const lastLine = lines[lines.length - 1];
                const match = lastLine.match(/([a-zA-Z0-9._]+)\//);
                if (match) pkg = match[1];
              }

              if (pkg) {
                // Auto launch app
                execFile(this.adbPath, ['-s', deviceId, 'shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']);
              }

              resolve({
                success: true,
                message: 'Successfully installed and auto-launched!',
                packageName: pkg
              });
            }
          );
        }
      );
    });
  }

  public async pushMedia(deviceId: string, localFilePath: string, remoteFileName: string): Promise<{ success: boolean; message: string }> {
    const remotePath = `/sdcard/Download/${remoteFileName}`;
    return new Promise((resolve) => {
      execFile(
        this.adbPath,
        ['-s', deviceId, 'push', localFilePath, remotePath],
        (err, stdout, stderr) => {
          if (err) {
            return resolve({
              success: false,
              message: stderr || err.message
            });
          }

          // Trigger Android Media Scanner so it appears immediately in Photos / Downloads
          execFile(
            this.adbPath,
            [
              '-s',
              deviceId,
              'shell',
              'am',
              'broadcast',
              '-a',
              'android.intent.action.MEDIA_SCANNER_SCAN_FILE',
              '-d',
              `file://${remotePath}`
            ],
            () => {
              resolve({
                success: true,
                message: `Pushed to ${remotePath} and scanned into Android Media Gallery.`
              });
            }
          );
        }
      );
    });
  }

  // --------------------------------------------------------------------------
  // Feature #6: Smart Clipboard Sync (PC to Phone & Phone to PC)
  // --------------------------------------------------------------------------
  public async pasteClipboard(deviceId: string, text: string): Promise<boolean> {
    return new Promise((resolve) => {
      // Escape text safely for Android input
      const escaped = text.replace(/ /g, '%s').replace(/[^a-zA-Z0-9%s._@!#$^&*()-+=~]/g, '');
      execFile(this.adbPath, ['-s', deviceId, 'shell', 'input', 'text', escaped], (err) => {
        resolve(!err);
      });
    });
  }

  public async getClipboard(deviceId: string): Promise<string> {
    return new Promise((resolve) => {
      execFile(this.adbPath, ['-s', deviceId, 'shell', 'cmd clipboard get 2>/dev/null || true'], (err, stdout) => {
        if (!err && stdout && !stdout.includes('No shell command')) {
          return resolve(stdout.trim());
        }
        resolve('');
      });
    });
  }

  // --------------------------------------------------------------------------
  // Audio Destination Control: Mute / Unmute physical device speaker
  // --------------------------------------------------------------------------
  private savedDeviceVolumes: Map<string, number> = new Map();

  public async muteDeviceSpeaker(deviceId: string): Promise<boolean> {
    return new Promise((resolve) => {
      execFile(
        this.adbPath,
        ['-s', deviceId, 'shell', 'cmd', 'media_session', 'volume', '--stream', '3', '--get'],
        (_err, stdout) => {
          if (stdout) {
            const match = stdout.match(/volume is (\d+)/);
            if (match) {
              const vol = parseInt(match[1], 10);
              if (vol >= 0) this.savedDeviceVolumes.set(deviceId, vol);
            }
          }
          if (!this.savedDeviceVolumes.has(deviceId)) return resolve(false);
          execFile(
            this.adbPath,
            [
              '-s',
              deviceId,
              'shell',
              'cmd media_session volume --stream 3 --set 0 2>/dev/null || true; cmd audio set-volume 3 0 2>/dev/null || true'
            ],
            (setErr) => {
              resolve(!setErr);
            }
          );
        }
      );
    });
  }

  public async unmuteDeviceSpeaker(deviceId: string): Promise<boolean> {
    return new Promise((resolve) => {
      const prev = this.savedDeviceVolumes.get(deviceId);
      if (prev === undefined) return resolve(false);
      this.savedDeviceVolumes.delete(deviceId);
      execFile(
        this.adbPath,
        [
          '-s',
          deviceId,
          'shell',
          `cmd media_session volume --stream 3 --set ${prev} 2>/dev/null || true; cmd audio set-volume 3 ${prev} 2>/dev/null || true`
        ],
        (err) => {
          resolve(!err);
        }
      );
    });
  }

  // --------------------------------------------------------------------------
  // Feature #6: Hardware State Mocking (Battery & Airplane Mode)
  // --------------------------------------------------------------------------
  public async setBatteryMock(deviceId: string, level: number, unplug: boolean): Promise<boolean> {
    return new Promise((resolve) => {
      const clampedLevel = Math.max(0, Math.min(100, Math.round(level)));
      const cmd = unplug
        ? `cmd battery unplug; cmd battery set level ${clampedLevel}`
        : `cmd battery set level ${clampedLevel}; cmd battery set ac 1`;
      execFile(this.adbPath, ['-s', deviceId, 'shell', cmd], (err) => {
        resolve(!err);
      });
    });
  }

  public async resetBatteryMock(deviceId: string): Promise<boolean> {
    return new Promise((resolve) => {
      execFile(this.adbPath, ['-s', deviceId, 'shell', 'cmd battery reset'], (err) => {
        resolve(!err);
      });
    });
  }

  public async setAirplaneMode(deviceId: string, enabled: boolean): Promise<boolean> {
    return new Promise((resolve) => {
      const mode = enabled ? 'enable' : 'disable';
      execFile(this.adbPath, ['-s', deviceId, 'shell', `cmd connectivity airplane-mode ${mode}`], (err) => {
        resolve(!err);
      });
    });
  }

  // --------------------------------------------------------------------------
  // Feature #7: Auto-Wake, Unlock & Keep-Awake Guard
  // --------------------------------------------------------------------------
  public async wakeDevice(deviceId: string): Promise<boolean> {
    await this.shell(deviceId, 'input', 'keyevent', '224');
    return true;
  }

  public async setKeepAwake(deviceId: string, stayAwake: boolean): Promise<boolean> {
    return new Promise((resolve) => {
      const val = stayAwake ? 'true' : 'false';
      execFile(this.adbPath, ['-s', deviceId, 'shell', `svc power stayon ${val} 2>/dev/null || true`], (err) => {
        resolve(!err);
      });
    });
  }

  // --------------------------------------------------------------------------
  // Root Detection, Per-Package Allowlist & Deep App Monitoring
  // --------------------------------------------------------------------------
  private rootCache = new Map<string, { rooted: boolean; method: 'magisk' | 'kernelsu' | 'su' | 'none'; checkedAt: number }>();
  private rootAllowlist = new Map<string, Set<string>>();
  private logcatProcs = new Map<string, ChildProcess>();
  private logcatBuffers = new Map<string, string[]>();

  public validatePackage(pkg: string): string {
    if (typeof pkg !== 'string' || !PACKAGE_RE.test(pkg) || pkg.length > 160) {
      throw Error('Invalid Android package name');
    }
    return pkg;
  }

  public sanitizeSubPath(subPath = ''): string {
    if (typeof subPath !== 'string') throw Error('Invalid subpath');
    const clean = subPath.replace(/^\/+/, '').trim();
    if (!clean) return '';
    if (clean.includes('..') || SHELL_META_RE.test(clean) || !/^[\w./-]+$/.test(clean)) {
      throw Error('Invalid or unsafe subpath');
    }
    return clean;
  }

  public getRootAllowlist(deviceId: string): string[] {
    return [...(this.rootAllowlist.get(deviceId) || [])];
  }

  public setRootAllowlist(deviceId: string, packages: string[]): string[] {
    const valid = new Set<string>();
    for (const pkg of packages) valid.add(this.validatePackage(pkg));
    this.rootAllowlist.set(deviceId, valid);
    return [...valid];
  }

  public isPackageAllowed(deviceId: string, pkg: string): boolean {
    this.validatePackage(pkg);
    return this.rootAllowlist.get(deviceId)?.has(pkg) ?? false;
  }

  public getCachedRootStatus(deviceId: string) {
    return this.rootCache.get(deviceId);
  }

  public async checkRoot(deviceId: string, forceRefresh = false): Promise<{ rooted: boolean; method: 'magisk' | 'kernelsu' | 'su' | 'none' }> {
    const cached = this.rootCache.get(deviceId);
    if (!forceRefresh && cached && Date.now() - cached.checkedAt < 5 * 60_000) {
      return { rooted: cached.rooted, method: cached.method };
    }
    const probe = await new Promise<{ rooted: boolean; method: 'magisk' | 'kernelsu' | 'su' | 'none' }>((resolve) => {
      execFile(
        this.adbPath,
        ['-s', deviceId, 'shell', 'su -c id 2>/dev/null; magisk -v 2>/dev/null || true; ls /data/adb/ksud 2>/dev/null || true'],
        { timeout: 5000 },
        (err, stdout = '') => {
          const rooted = !err && /uid=0\(root\)/.test(stdout);
          let method: 'magisk' | 'kernelsu' | 'su' | 'none' = 'none';
          if (rooted) {
            if (/magisk/i.test(stdout)) method = 'magisk';
            else if (/ksud/i.test(stdout)) method = 'kernelsu';
            else method = 'su';
          }
          resolve({ rooted, method });
        }
      );
    });
    this.rootCache.set(deviceId, { ...probe, checkedAt: Date.now() });
    return probe;
  }

  public async getCapabilities(deviceId: string) {
    const [root, sdkOut, ctx] = await Promise.all([
      this.checkRoot(deviceId),
      this.shell(deviceId, 'getprop', 'ro.build.version.sdk').catch(() => ''),
      this.context(deviceId).catch(() => null),
    ]);
    return {
      deviceId,
      sdkVersion: Number.parseInt(sdkOut.trim(), 10) || null,
      rooted: root.rooted,
      rootMethod: root.method,
      allowlistedPackages: this.getRootAllowlist(deviceId),
      context: ctx,
      namespaces: [...ALLOWED_ADB_NAMESPACES].filter(ns => ns !== 'su' || root.rooted),
    };
  }

  public async runDynamicAdb(deviceId: string, namespace: AdbNamespace, args: string[]): Promise<string> {
    if (!ALLOWED_ADB_NAMESPACES.has(namespace)) {
      throw Error(`Disallowed ADB namespace: ${namespace}`);
    }
    if (!Array.isArray(args) || args.length > 32) {
      throw Error('Invalid ADB arguments');
    }
    for (const arg of args) {
      if (typeof arg !== 'string' || arg.length > 512 || SHELL_META_RE.test(arg)) {
        throw Error('Unsafe argument rejected');
      }
    }
    if (namespace === 'su') {
      const root = await this.checkRoot(deviceId);
      if (!root.rooted) throw Error('Device is not rooted');
      const joined = args.join(' ');
      const dataMatch = joined.match(/\/data\/(?:data|user\/\d+)\/([a-zA-Z][a-zA-Z0-9_.]*)/);
      if (dataMatch && !this.isPackageAllowed(deviceId, dataMatch[1])) {
        throw Error(`Package ${dataMatch[1]} is not in the root allowlist`);
      }
    }
    return this.shell(deviceId, namespace, ...args);
  }

  public async dumpUiTree(deviceId: string): Promise<UiNode[]> {
    const raw = await new Promise<string>((resolve, reject) => {
      execFile(
        this.adbPath,
        ['-s', deviceId, 'shell', 'uiautomator dump /data/local/tmp/aether_ui.xml >/dev/null 2>&1 && cat /data/local/tmp/aether_ui.xml; rm -f /data/local/tmp/aether_ui.xml'],
        { timeout: 12000, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          if (err && !stdout) return reject(err);
          resolve(stdout || '');
        }
      );
    });
    const nodes: UiNode[] = [];
    const nodeRe = /<node\b([^>]+?)\/?>/g;
    let match: RegExpExecArray | null;
    while ((match = nodeRe.exec(raw)) !== null) {
      const attrs = match[1];
      const attr = (name: string) => {
        const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`));
        return m ? m[1] : '';
      };
      const boundsMatch = attr('bounds').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
      if (!boundsMatch) continue;
      const b: [number, number, number, number] = [
        Number(boundsMatch[1]),
        Number(boundsMatch[2]),
        Number(boundsMatch[3]),
        Number(boundsMatch[4]),
      ];
      nodes.push({
        resourceId: attr('resource-id'),
        text: attr('text'),
        contentDesc: attr('content-desc'),
        className: attr('class'),
        bounds: b,
        center: { x: Math.round((b[0] + b[2]) / 2), y: Math.round((b[1] + b[3]) / 2) },
        clickable: attr('clickable') === 'true',
        enabled: attr('enabled') !== 'false',
      });
    }
    return nodes;
  }

  public async captureScreenshot(deviceId: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      execFile(
        this.adbPath,
        ['-s', deviceId, 'exec-out', 'screencap', '-p'],
        { encoding: 'buffer', timeout: 8000, maxBuffer: 16 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout?.length) return reject(err || Error('Screenshot failed'));
          resolve(stdout);
        }
      );
    });
  }

  public async listPackages(deviceId: string, thirdPartyOnly = true): Promise<string[]> {
    const args = ['list', 'packages'];
    if (thirdPartyOnly) args.push('-3');
    const out = await this.shell(deviceId, 'pm', ...args);
    return out
      .split(/\r?\n/)
      .map(l => l.replace(/^package:/, '').trim())
      .filter(Boolean);
  }

  public async inspectAppData(deviceId: string, pkg: string, subPath = ''): Promise<{ path: string; entries?: string[]; content?: string }> {
    const safePkg = this.validatePackage(pkg);
    const safeSub = this.sanitizeSubPath(subPath);
    const root = await this.checkRoot(deviceId);
    if (!root.rooted) throw Error('Root access required to inspect /data/data');
    if (!this.isPackageAllowed(deviceId, safePkg)) {
      throw Error(`Package ${safePkg} is not allowlisted for root inspection`);
    }
    const target = `/data/data/${safePkg}${safeSub ? '/' + safeSub : ''}`;
    const check = await this.shell(deviceId, 'su', '-c', `if [ -d "${target}" ]; then ls -la "${target}"; elif [ -f "${target}" ]; then head -c 65536 "${target}"; else echo "__MISSING__"; fi`);
    if (check.trim() === '__MISSING__') throw Error(`Path not found: ${target}`);
    if (check.startsWith('total ') || /\ndrwx|\n-rw/.test(check)) {
      return { path: target, entries: check.split(/\r?\n/).filter(Boolean) };
    }
    return { path: target, content: check };
  }

  public async getAppMonitorSnapshot(deviceId: string, pkg: string) {
    const safePkg = this.validatePackage(pkg);
    const root = await this.checkRoot(deviceId);
    if (!root.rooted) throw Error('Root access required for deep app monitoring');
    if (!this.isPackageAllowed(deviceId, safePkg)) {
      throw Error(`Package ${safePkg} is not allowlisted for root monitoring`);
    }
    const pidOut = await this.shell(deviceId, 'pidof', safePkg).catch(() => '');
    const pid = pidOut.trim().split(/\s+/)[0] || '';
    const meminfo = await this.shell(deviceId, 'dumpsys', 'meminfo', safePkg).catch(() => '');
    let netTcp = '';
    let logs = '';
    if (pid && /^\d+$/.test(pid)) {
      netTcp = await this.shell(deviceId, 'su', '-c', `cat /proc/${pid}/net/tcp /proc/${pid}/net/tcp6 2>/dev/null | head -n 40`).catch(() => '');
      logs = await this.shell(deviceId, 'logcat', '-d', '-t', '40', `--pid=${pid}`).catch(() => '');
    }
    return {
      packageName: safePkg,
      pid: pid || null,
      meminfo: meminfo.slice(0, 8192),
      netTcp,
      recentLogs: logs.split(/\r?\n/).filter(Boolean),
    };
  }

  public startLogcatCollector(deviceId: string) {
    if (this.logcatProcs.has(deviceId)) return;
    const buffer: string[] = [];
    this.logcatBuffers.set(deviceId, buffer);
    const proc = spawn(this.adbPath, ['-s', deviceId, 'logcat', '-v', 'time', '-T', '50'], { stdio: ['ignore', 'pipe', 'ignore'] });
    this.logcatProcs.set(deviceId, proc);
    let partial = '';
    proc.stdout?.on('data', (chunk: Buffer) => {
      partial += chunk.toString('utf8');
      const lines = partial.split(/\r?\n/);
      partial = lines.pop() || '';
      for (const line of lines) {
        if (!line) continue;
        buffer.push(line);
        if (buffer.length > 500) buffer.shift();
      }
    });
    proc.once('exit', () => {
      this.logcatProcs.delete(deviceId);
    });
  }

  public stopLogcatCollector(deviceId: string) {
    const proc = this.logcatProcs.get(deviceId);
    if (proc && !proc.killed) proc.kill();
    this.logcatProcs.delete(deviceId);
  }

  public getLogcatBuffer(deviceId: string, filter?: string, limit = 100): string[] {
    const buf = this.logcatBuffers.get(deviceId) || [];
    const filtered = filter ? buf.filter(l => l.toLowerCase().includes(filter.toLowerCase())) : buf;
    return filtered.slice(-Math.max(1, Math.min(500, limit)));
  }
}

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { AdbManager } from './adb';
import type { Access } from './security';
import type { WifiIngestManager } from './wifi-ingest';
import { sendGesture } from './touch';
import { inputArgs } from '../src/lib/input';
import type { AdbNamespace, MacroStep, MacroWorkflow } from '../src/lib/types';

export interface McpBridgeHooks {
  pushToDashboard: (payload: object) => void;
  getActiveControl?: (deviceId: string) => { socket: import('net').Socket; width: number; height: number } | null;
  wifiIngest?: WifiIngestManager;
}

export interface McpDeps {
  adb: AdbManager;
  access: Access;
  hooks?: McpBridgeHooks;
  boundDeviceId?: string;
}

export function assertDeviceScope(boundDeviceId: string | undefined, targetDeviceId: string) {
  if (boundDeviceId && boundDeviceId !== targetDeviceId) {
    throw Error(`MCP token is scoped to device ${boundDeviceId} and cannot access ${targetDeviceId}`);
  }
}

const VALID_STEP_TYPES = new Set([
  'tap', 'swipe', 'key', 'text', 'delay', 'launch_app',
  'wait_for_package', 'wait_for_text', 'ai_goal', 'adb_action',
]);

const VALID_ADB_NAMESPACES = new Set<AdbNamespace>([
  'am', 'pm', 'input', 'settings', 'dumpsys', 'cmd', 'wm', 'logcat', 'monkey', 'su',
]);

const SHELL_META_RE = /[;&|`$<>\\]/;

/** Validates AI-generated workflow steps against a strict schema before saving or execution. */
export function validateWorkflowSteps(rawSteps: unknown): MacroStep[] {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0 || rawSteps.length > 100) {
    throw Error('Workflow must contain between 1 and 100 steps');
  }
  return rawSteps.map((item, idx) => {
    if (!item || typeof item !== 'object') throw Error(`Invalid step at index ${idx}`);
    const s = item as Record<string, unknown>;
    if (typeof s.type !== 'string' || !VALID_STEP_TYPES.has(s.type)) {
      throw Error(`Unsupported step type at index ${idx}: ${String(s.type)}`);
    }
    const delayMs = typeof s.delayMs === 'number' && Number.isFinite(s.delayMs)
      ? Math.max(0, Math.min(60_000, s.delayMs))
      : 400;
    const step: MacroStep = {
      id: typeof s.id === 'string' && s.id ? s.id : `ai-${Date.now()}-${idx}`,
      type: s.type as MacroStep['type'],
      delayMs,
      aiGenerated: true,
    };
    if (s.type === 'tap') {
      if (typeof s.x !== 'number' || typeof s.y !== 'number') throw Error(`tap step ${idx} requires x, y`);
      step.x = s.x;
      step.y = s.y;
    } else if (s.type === 'swipe') {
      if ([s.x1, s.y1, s.x2, s.y2].some(v => typeof v !== 'number')) {
        throw Error(`swipe step ${idx} requires x1, y1, x2, y2`);
      }
      step.x1 = s.x1 as number;
      step.y1 = s.y1 as number;
      step.x2 = s.x2 as number;
      step.y2 = s.y2 as number;
      step.duration = typeof s.duration === 'number' ? Math.max(30, Math.min(5000, s.duration)) : 250;
    } else if (s.type === 'key') {
      if (typeof s.keyCode !== 'number') throw Error(`key step ${idx} requires keyCode`);
      step.keyCode = s.keyCode;
    } else if (s.type === 'text') {
      if (typeof s.text !== 'string' || s.text.length > 500) throw Error(`text step ${idx} invalid`);
      step.text = s.text;
    } else if (s.type === 'launch_app' || s.type === 'wait_for_package') {
      if (typeof s.packageName !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.]*$/.test(s.packageName)) {
        throw Error(`Invalid packageName at step ${idx}`);
      }
      step.packageName = s.packageName;
    } else if (s.type === 'wait_for_text') {
      if (typeof s.targetText !== 'string' || !s.targetText) throw Error(`wait_for_text step ${idx} requires targetText`);
      step.targetText = s.targetText;
      step.timeoutMs = typeof s.timeoutMs === 'number' ? Math.max(500, Math.min(30_000, s.timeoutMs)) : 5000;
    } else if (s.type === 'ai_goal') {
      if (typeof s.goal !== 'string' || !s.goal.trim() || s.goal.length > 500) {
        throw Error(`ai_goal step ${idx} requires a goal string`);
      }
      step.goal = s.goal.trim();
    } else if (s.type === 'adb_action') {
      if (typeof s.adbNamespace !== 'string' || !VALID_ADB_NAMESPACES.has(s.adbNamespace as AdbNamespace)) {
        throw Error(`Disallowed adbNamespace at step ${idx}`);
      }
      if (!Array.isArray(s.adbArgs) || s.adbArgs.some(a => typeof a !== 'string' || SHELL_META_RE.test(a))) {
        throw Error(`Invalid adbArgs at step ${idx}`);
      }
      step.adbNamespace = s.adbNamespace as AdbNamespace;
      step.adbArgs = s.adbArgs as string[];
    }
    if (typeof s.packageName === 'string' && /^[a-zA-Z][a-zA-Z0-9_.]*$/.test(s.packageName)) {
      step.packageName = s.packageName;
    }
    return step;
  });
}

function requireUnlocked(access: Access) {
  const session = access.current;
  if (!session || !session.valid()) {
    throw Error('Workspace is locked. Unlock Aether Mirror first.');
  }
  return session;
}

async function requireUnlockedDevice(adb: AdbManager, access: Access, deviceId: string, hooks?: McpBridgeHooks) {
  requireUnlocked(access);
  if (deviceId.startsWith('wifi-')) {
    const wDev = hooks?.wifiIngest?.getDeviceState(deviceId);
    if (!wDev) throw Error(`Wireless device ${deviceId} is not connected`);
    return { width: wDev.width, height: wDev.height, locked: false, packageName: 'wireless', activity: '', rotation: 0 };
  }
  const devices = await adb.getDevices();
  const target = devices.find(d => d.id === deviceId && d.status === 'device');
  if (!target) throw Error(`USB device ${deviceId} is not connected or unauthorized`);
  const ctx = await adb.context(deviceId);
  if (ctx.locked) throw Error(`Device ${deviceId} is locked. Unlock the phone first.`);
  return ctx;
}

function textResult(data: unknown) {
  return { content: [{ type: 'text' as const, text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] };
}

export function createAetherMcpServer(deps: McpDeps) {
  const { adb, access, hooks, boundDeviceId } = deps;
  const server = new McpServer({ name: 'aether-mirror', version: '2.0.0' });

  server.tool('list_devices', 'List USB and Wi-Fi connected Android devices and their root status', {}, async () => {
    requireUnlocked(access);
    access.audit('mcp-call');
    const usb = await adb.getDevices();
    const wifi = hooks?.wifiIngest?.getDevices() || [];
    const devices = [...usb, ...wifi].filter(d => !boundDeviceId || d.id === boundDeviceId);
    const enriched = await Promise.all(devices.map(async (d) => {
      if (d.status !== 'device' || d.isWireless) return d;
      const root = await adb.checkRoot(d.id).catch(() => ({ rooted: false, method: 'none' as const }));
      return { ...d, rooted: root.rooted, rootMethod: root.method };
    }));
    return textResult(enriched);
  });

  server.tool(
    'get_capabilities',
    'Get dynamic device capabilities (SDK, root status, allowlisted packages, screen size, namespaces)',
    { deviceId: z.string().min(1) },
    async ({ deviceId }) => {
      requireUnlocked(access);
      assertDeviceScope(boundDeviceId, deviceId);
      access.audit('mcp-call');
      if (deviceId.startsWith('wifi-')) {
        const wDev = hooks?.wifiIngest?.getDeviceState(deviceId);
        if (!wDev) throw Error(`Wireless device ${deviceId} is not connected`);
        return textResult({
          deviceId,
          transport: 'wifi',
          rooted: false,
          rootMethod: 'none',
          screenSize: { width: wDev.width, height: wDev.height },
          namespaces: [],
        });
      }
      return textResult(await adb.getCapabilities(deviceId));
    }
  );

  server.tool(
    'get_context',
    'Get current foreground package, activity, lock state, rotation, and display size',
    { deviceId: z.string().min(1) },
    async ({ deviceId }) => {
      requireUnlocked(access);
      assertDeviceScope(boundDeviceId, deviceId);
      access.audit('mcp-call');
      if (deviceId.startsWith('wifi-')) {
        return textResult(await hooks!.wifiIngest!.requestFromPhone(deviceId, 'context'));
      }
      return textResult(await adb.context(deviceId));
    }
  );

  server.tool(
    'dump_ui_tree',
    'Dump the live Android UI hierarchy in memory (UI Automator over USB, Accessibility over Wi-Fi)',
    { deviceId: z.string().min(1) },
    async ({ deviceId }) => {
      assertDeviceScope(boundDeviceId, deviceId);
      await requireUnlockedDevice(adb, access, deviceId, hooks);
      access.audit('mcp-call');
      if (deviceId.startsWith('wifi-')) {
        const nodes = await hooks!.wifiIngest!.requestFromPhone(deviceId, 'dump_ui_tree');
        return textResult({ count: Array.isArray(nodes) ? nodes.length : 0, nodes });
      }
      const nodes = await adb.dumpUiTree(deviceId);
      return textResult({ count: nodes.length, nodes });
    }
  );

  server.tool(
    'screenshot',
    'Capture the current Android screen as an in-memory PNG image',
    { deviceId: z.string().min(1) },
    async ({ deviceId }) => {
      requireUnlocked(access);
      assertDeviceScope(boundDeviceId, deviceId);
      access.audit('mcp-call');
      if (deviceId.startsWith('wifi-')) {
        const res = await hooks!.wifiIngest!.requestFromPhone<{ data: string }>(deviceId, 'screenshot');
        return { content: [{ type: 'image' as const, data: res.data, mimeType: 'image/png' }] };
      }
      const buf = await adb.captureScreenshot(deviceId);
      return {
        content: [{ type: 'image' as const, data: buf.toString('base64'), mimeType: 'image/png' }],
      };
    }
  );

  server.tool(
    'adb_run',
    'Dynamically execute an allowlisted ADB shell namespace command on a USB device',
    {
      deviceId: z.string().min(1),
      namespace: z.enum(['am', 'pm', 'input', 'settings', 'dumpsys', 'cmd', 'wm', 'logcat', 'monkey', 'su']),
      args: z.array(z.string()).max(32),
    },
    async ({ deviceId, namespace, args }) => {
      assertDeviceScope(boundDeviceId, deviceId);
      if (deviceId.startsWith('wifi-')) throw Error('USB ADB connection required for adb_run');
      await requireUnlockedDevice(adb, access, deviceId, hooks);
      access.audit('mcp-call');
      const output = await adb.runDynamicAdb(deviceId, namespace, args);
      return textResult({ namespace, output });
    }
  );

  server.tool(
    'tap',
    'Tap a physical coordinate (x, y) on the device',
    { deviceId: z.string().min(1), x: z.number(), y: z.number() },
    async ({ deviceId, x, y }) => {
      assertDeviceScope(boundDeviceId, deviceId);
      const ctx = await requireUnlockedDevice(adb, access, deviceId, hooks);
      access.audit('mcp-call');
      if (deviceId.startsWith('wifi-')) {
        hooks!.wifiIngest!.sendInput(deviceId, { type: 'tap', normX: x / ctx.width, normY: y / ctx.height, x, y });
        return textResult({ ok: true, x, y });
      }
      const ctrl = hooks?.getActiveControl?.(deviceId);
      if (ctrl) {
        await sendGesture(ctrl.socket, { id: 'mcp', type: 'tap', delayMs: 0, normX: x / ctx.width, normY: y / ctx.height }, { width: ctrl.width, height: ctrl.height });
      } else {
        await adb.shell(deviceId, 'input', 'tap', String(Math.round(x)), String(Math.round(y)));
      }
      return textResult({ ok: true, x, y });
    }
  );

  server.tool(
    'swipe',
    'Swipe between two coordinates on the device',
    {
      deviceId: z.string().min(1),
      x1: z.number(),
      y1: z.number(),
      x2: z.number(),
      y2: z.number(),
      durationMs: z.number().min(30).max(5000).optional(),
    },
    async ({ deviceId, x1, y1, x2, y2, durationMs = 250 }) => {
      assertDeviceScope(boundDeviceId, deviceId);
      const ctx = await requireUnlockedDevice(adb, access, deviceId, hooks);
      access.audit('mcp-call');
      if (deviceId.startsWith('wifi-')) {
        hooks!.wifiIngest!.sendInput(deviceId, {
          type: 'swipe',
          normX: x1 / ctx.width,
          normY: y1 / ctx.height,
          normX2: x2 / ctx.width,
          normY2: y2 / ctx.height,
          duration: durationMs,
        });
        return textResult({ ok: true });
      }
      await adb.shell(deviceId, 'input', 'swipe', String(Math.round(x1)), String(Math.round(y1)), String(Math.round(x2)), String(Math.round(y2)), String(Math.round(durationMs)));
      return textResult({ ok: true });
    }
  );

  server.tool(
    'press_key',
    'Send an Android keycode (e.g. 3=Home, 4=Back, 66=Enter)',
    { deviceId: z.string().min(1), keyCode: z.number().int() },
    async ({ deviceId, keyCode }) => {
      assertDeviceScope(boundDeviceId, deviceId);
      await requireUnlockedDevice(adb, access, deviceId, hooks);
      access.audit('mcp-call');
      if (deviceId.startsWith('wifi-')) {
        hooks!.wifiIngest!.sendInput(deviceId, { type: 'key', keyCode });
        return textResult({ ok: true, keyCode });
      }
      await adb.shell(deviceId, 'input', 'keyevent', String(keyCode));
      return textResult({ ok: true, keyCode });
    }
  );

  server.tool(
    'input_text',
    'Type text into the focused field on the device',
    { deviceId: z.string().min(1), text: z.string().max(500) },
    async ({ deviceId, text }) => {
      assertDeviceScope(boundDeviceId, deviceId);
      const ctx = await requireUnlockedDevice(adb, access, deviceId, hooks);
      access.audit('mcp-call');
      if (deviceId.startsWith('wifi-')) {
        hooks!.wifiIngest!.sendInput(deviceId, { type: 'text', text });
        return textResult({ ok: true });
      }
      await adb.shell(deviceId, 'input', ...inputArgs({ id: 'mcp', type: 'text', delayMs: 0, text }, ctx));
      return textResult({ ok: true });
    }
  );

  server.tool(
    'launch_app',
    'Launch an Android app by package name',
    { deviceId: z.string().min(1), packageName: z.string().min(1) },
    async ({ deviceId, packageName }) => {
      assertDeviceScope(boundDeviceId, deviceId);
      await requireUnlockedDevice(adb, access, deviceId);
      access.audit('mcp-call');
      await adb.launch(deviceId, packageName);
      return textResult({ ok: true, packageName });
    }
  );

  server.tool(
    'tap_element',
    'Find a UI element by resourceId, text, or contentDesc in the live UI tree and tap its center',
    {
      deviceId: z.string().min(1),
      resourceId: z.string().optional(),
      text: z.string().optional(),
      contentDesc: z.string().optional(),
    },
    async ({ deviceId, resourceId, text, contentDesc }) => {
      if (!resourceId && !text && !contentDesc) throw Error('Provide resourceId, text, or contentDesc');
      assertDeviceScope(boundDeviceId, deviceId);
      const ctx = await requireUnlockedDevice(adb, access, deviceId, hooks);
      access.audit('mcp-call');
      const nodes = deviceId.startsWith('wifi-')
        ? await hooks!.wifiIngest!.requestFromPhone<any[]>(deviceId, 'dump_ui_tree')
        : await adb.dumpUiTree(deviceId);
      const match = nodes.find(n =>
        (resourceId && n.resourceId === resourceId) ||
        (text && String(n.text || '').toLowerCase() === text.toLowerCase()) ||
        (contentDesc && String(n.contentDesc || '').toLowerCase() === contentDesc.toLowerCase())
      );
      if (!match) throw Error('Matching UI element not found on screen');
      if (deviceId.startsWith('wifi-')) {
        hooks!.wifiIngest!.sendInput(deviceId, {
          type: 'tap',
          normX: match.center.x / ctx.width,
          normY: match.center.y / ctx.height,
          x: match.center.x,
          y: match.center.y,
        });
      } else {
        await adb.shell(deviceId, 'input', 'tap', String(match.center.x), String(match.center.y));
      }
      return textResult({ ok: true, tapped: match });
    }
  );

  server.tool(
    'wait_for_element',
    'Poll the UI tree until a matching element appears or timeout expires',
    {
      deviceId: z.string().min(1),
      text: z.string().optional(),
      resourceId: z.string().optional(),
      timeoutMs: z.number().min(500).max(30_000).optional(),
    },
    async ({ deviceId, text, resourceId, timeoutMs = 8000 }) => {
      assertDeviceScope(boundDeviceId, deviceId);
      await requireUnlockedDevice(adb, access, deviceId);
      access.audit('mcp-call');
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const nodes = await adb.dumpUiTree(deviceId);
        const found = nodes.find(n =>
          (resourceId && n.resourceId === resourceId) ||
          (text && n.text.toLowerCase().includes(text.toLowerCase()))
        );
        if (found) return textResult({ found: true, node: found });
        await new Promise(r => setTimeout(r, 600));
      }
      return textResult({ found: false });
    }
  );

  server.tool(
    'list_packages',
    'List installed Android packages on the device',
    { deviceId: z.string().min(1), thirdPartyOnly: z.boolean().optional() },
    async ({ deviceId, thirdPartyOnly = true }) => {
      requireUnlocked(access);
      assertDeviceScope(boundDeviceId, deviceId);
      access.audit('mcp-call');
      return textResult(await adb.listPackages(deviceId, thirdPartyOnly));
    }
  );

  server.tool(
    'inspect_app_data',
    'Inspect /data/data/<pkg> on a rooted device (requires package allowlist)',
    { deviceId: z.string().min(1), packageName: z.string().min(1), subPath: z.string().optional() },
    async ({ deviceId, packageName, subPath = '' }) => {
      requireUnlocked(access);
      assertDeviceScope(boundDeviceId, deviceId);
      access.audit('root-inspect');
      return textResult(await adb.inspectAppData(deviceId, packageName, subPath));
    }
  );

  server.tool(
    'get_app_monitor',
    'Collect live PID, memory, network sockets, and logcat for an allowlisted app on a rooted device',
    { deviceId: z.string().min(1), packageName: z.string().min(1) },
    async ({ deviceId, packageName }) => {
      requireUnlocked(access);
      assertDeviceScope(boundDeviceId, deviceId);
      access.audit('root-inspect');
      return textResult(await adb.getAppMonitorSnapshot(deviceId, packageName));
    }
  );

  server.tool(
    'create_macro_workflow',
    'Validate and push an AI-generated workflow to the Aether Mirror dashboard (starts 30s pre-playback countdown)',
    {
      deviceId: z.string().min(1),
      name: z.string().min(1).max(80),
      steps: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
      autoQueue: z.boolean().optional(),
    },
    async ({ deviceId, name, steps, autoQueue = true }) => {
      requireUnlocked(access);
      assertDeviceScope(boundDeviceId, deviceId);
      access.audit('mcp-call');
      const validated = validateWorkflowSteps(steps);
      const workflow: MacroWorkflow = {
        id: randomUUID(),
        name: name.trim(),
        steps: validated,
        createdAt: Date.now(),
      };
      hooks?.pushToDashboard({
        type: 'macro-workflow-received',
        deviceId,
        workflow,
        autoQueue,
        countdownSeconds: 30,
      });
      return textResult({ ok: true, workflowId: workflow.id, stepCount: validated.length, countdownSeconds: autoQueue ? 30 : 0 });
    }
  );

  server.tool(
    'start_dynamic_session',
    'Notify the dashboard of a live dynamic AI session (triggers 30s safety countdown before execution)',
    { deviceId: z.string().min(1), goal: z.string().min(1).max(500) },
    async ({ deviceId, goal }) => {
      requireUnlocked(access);
      assertDeviceScope(boundDeviceId, deviceId);
      access.audit('mcp-call');
      hooks?.pushToDashboard({
        type: 'dynamic-session-proposed',
        deviceId,
        goal: goal.trim(),
        countdownSeconds: 30,
      });
      return textResult({ ok: true, deviceId, goal, countdownSeconds: 30 });
    }
  );

  // Monitoring Resources
  server.resource('devices', 'android://devices', async (uri) => {
    requireUnlocked(access);
    const devices = (await adb.getDevices()).filter(d => !boundDeviceId || d.id === boundDeviceId);
    return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(devices, null, 2) }] };
  });

  server.resource(
    'device-health',
    new ResourceTemplate('android://{deviceId}/health', { list: undefined }),
    async (uri, { deviceId }) => {
      requireUnlocked(access);
      const id = String(deviceId);
      assertDeviceScope(boundDeviceId, id);
      const [battery, mem, ctx] = await Promise.all([
        adb.shell(id, 'dumpsys', 'battery').catch(() => ''),
        adb.shell(id, 'cat', '/proc/meminfo').catch(() => ''),
        adb.context(id).catch(() => null),
      ]);
      return {
        contents: [{
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify({ deviceId: id, context: ctx, battery, meminfo: mem.split('\n').slice(0, 12).join('\n') }, null, 2),
        }],
      };
    }
  );

  server.resource(
    'device-logcat',
    new ResourceTemplate('android://{deviceId}/logcat', { list: undefined }),
    async (uri, { deviceId }) => {
      requireUnlocked(access);
      const id = String(deviceId);
      assertDeviceScope(boundDeviceId, id);
      adb.startLogcatCollector(id);
      const lines = adb.getLogcatBuffer(id, undefined, 150);
      return { contents: [{ uri: uri.href, mimeType: 'text/plain', text: lines.join('\n') }] };
    }
  );

  server.resource(
    'app-monitor',
    new ResourceTemplate('android://{deviceId}/app/{pkg}/monitor', { list: undefined }),
    async (uri, { deviceId, pkg }) => {
      requireUnlocked(access);
      assertDeviceScope(boundDeviceId, String(deviceId));
      access.audit('root-inspect');
      const snap = await adb.getAppMonitorSnapshot(String(deviceId), String(pkg));
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(snap, null, 2) }] };
    }
  );

  return server;
}

export async function handleMcpHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: McpDeps,
  parsedBody?: unknown
) {
  const server = createAetherMcpServer(deps);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, parsedBody);
}

import type { MacroStep } from './types';

export type Size = { width: number; height: number };
export type Context = Size & { packageName?: string; activity?: string; locked?: boolean; launcher?: string };

function primary(output: string) {
  const blocks = output.split(/Display: mDisplayId=/);
  return blocks.length === 1 ? output : blocks.slice(1).find(block => /^0\b/.test(block)) || '';
}

export function displaySize(output: string, fallback?: Size): Size {
  const current = primary(output).match(/\bcur=(\d+)x(\d+)/);
  if (current && +current[1] && +current[2]) return {width:+current[1],height:+current[2]};
  const match = output.match(/Override size:\s*(\d+)x(\d+)/i) || output.match(/Physical size:\s*(\d+)x(\d+)/i);
  const size = match ? { width: Number(match[1]), height: Number(match[2]) } : fallback;
  if (!size?.width || !size.height) throw Error('Display size unavailable');
  const rotation = output.match(/(?:SurfaceOrientation:\s*|mRotation=(?:ROTATION_)?)(\d+)/);
  const swap = rotation ? [1,3,90,270].includes(Number(rotation[1])) :
    fallback && (fallback.width > fallback.height) !== (size.width > size.height);
  return swap ? { width: size.height, height: size.width } : size;
}

export function contextFrom(output: string): Context {
  const focus = primary(output).match(/mCurrentFocus=[^\n]*?([\w.]+)\/([\w.$]+)/);
  const keyguard = output.match(/^\s*(?:mShowingLockscreen|isStatusBarKeyguard|mKeyguardShowing|showing)=(true|false)\b/m);
  const launcher = output.match(/^([\w.]+)\/[\w.$]+\s*$/m)?.[1];
  return { ...(launcher ? { launcher } : {}), ...displaySize(output), packageName: focus?.[1], activity: focus?.[2],
    locked: keyguard ? keyguard[1] === 'true' : undefined };
}

export function pixel(value: number, extent: number) {
  if (!Number.isFinite(value) || !(extent > 0)) throw Error('Invalid touch coordinates');
  return Math.max(0, Math.min(extent - 1, Math.round(value * extent)));
}

export function normalize(step: MacroStep, size: Size): MacroStep {
  if (step.type === 'tap') return { ...step, normX: step.x! / size.width, normY: step.y! / size.height };
  if (step.type === 'swipe') return { ...step, normX: step.x1! / size.width, normY: step.y1! / size.height,
    normX2: step.x2! / size.width, normY2: step.y2! / size.height };
  return step;
}

export function guard(step: MacroStep, ctx: Context) {
  if (ctx.locked !== false) throw Error('Unlock the phone and verify the lock state before replay');
  if (!step.packageName || ctx.packageName !== step.packageName)
    throw Error(`Expected ${step.packageName || 'recorded app'}, found ${ctx.packageName || 'unknown app'}`);
  if (step.activity && step.activity !== ctx.activity)
    throw Error(`Expected ${step.activity}, found ${ctx.activity || 'unknown activity'}`);
  if (step.source && (step.source.width > step.source.height) !== (ctx.width > ctx.height))
    throw Error('Restore the recorded orientation');
}

export function inputArgs(step: MacroStep, size: Size): string[] {
  const x = (n?: number) => String(pixel(n!, size.width));
  const y = (n?: number) => String(pixel(n!, size.height));
  switch (step.type) {
    case 'tap': return ['tap', x(step.normX), y(step.normY)];
    case 'swipe':
      if (!Number.isFinite(step.duration)) throw Error('Missing swipe duration');
      return ['swipe', x(step.normX), y(step.normY), x(step.normX2), y(step.normY2),
        String(Math.min(5000, Math.max(1, Math.round(step.duration!))))];
    case 'key':
      if (Number.isSafeInteger(step.keyCode)) return ['keyevent', String(step.keyCode)];
      break;
    case 'text':
      if (step.text && /^[\x20-\x7e]+$/.test(step.text))
        return ['text', "'" + step.text.replace(/ /g, '%s').replace(/'/g, "'\\''") + "'"];
      throw Error('ADB typing requires printable ASCII');
  }
  throw Error('Unsupported input step');
}

// Replace only a confirmed transition from the default launcher into another
// package. Keep taps that open folders or switch launcher pages unchanged.
export function bindLaunch(steps: MacroStep[], nextPackage?: string) {
  return steps.map((step,i) => {
    const pkg = i + 1 < steps.length ? steps[i+1].packageName : nextPackage;
    if (!step.fromLauncher || step.type !== 'tap' || !pkg || pkg === step.packageName ||
        pkg === 'android' || pkg === 'com.android.systemui' || pkg.includes('permissioncontroller')) return step;
    const { id, delayMs, deviceId } = step;
    return { id, delayMs, deviceId, type: 'launch_app' as const, packageName: pkg };
  });
}

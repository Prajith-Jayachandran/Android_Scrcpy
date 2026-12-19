'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { MacroStep, MacroErrorPolicy, MacroCondition, MacroWorkflow } from '@/lib/types';
import { readPrivate, writePrivate } from '../lib/secureSession';
import { bindLaunch, Context, Size, guard, normalize, pixel } from '@/lib/input';

type Action = Omit<MacroStep, 'id' | 'delayMs'>;
type Props = {
  deviceId: string;
  streams: string[];
  size?: Size;
  syncAll: boolean;
  request: (id: string, msg: object) => Promise<Context | undefined>;
  cancel: () => void;
  onVerifyText: (text: string, timeout: number) => Promise<boolean>;
  onCompareCanvas: (data?: string) => Promise<number>;
  onTriggerRipple: (x: number,y: number,swipe?: boolean,x2?: number,y2?: number) => void;
  onLog: (message: string) => void;
};

export function useMacroRecorder({ deviceId, streams, size, syncAll, request, cancel,
  onVerifyText, onCompareCanvas, onTriggerRipple, onLog }: Props) {
  const [steps, setSteps] = useState<MacroStep[]>([]);
  const list = useRef<MacroStep[]>([]);
  const [isRecording, setRecording] = useState(false);
  const [isPlaying, setPlaying] = useState(false);
  const [pending, setPending] = useState(0);
  const [currentStepIndex, setIndex] = useState(-1);
  const [speedMultiplier, setSpeedMultiplier] = useState(1);
  const [loopCount, setLoopCount] = useState(1);
  const [syncAllMacroDevices, setSyncAllMacroDevices] = useState(false);
  const [errorPolicy, setErrorPolicy] = useState<MacroErrorPolicy>('pause_prompt');
  const [failedStepId, setFailed] = useState<string | null>(null);
  const [lastErrorMessage, setError] = useState<string | null>(null);
  const [aiCountdown, setAiCountdown] = useState<number | null>(null);
  const [dynamicSessionGoal, setDynamicSessionGoal] = useState<string | null>(null);
  const countdownTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastTime = useRef(0);
  const epoch = useRef(0);
  const run = useRef<AbortController | null>(null);
  const ready = streams.includes(deviceId);
  const targets = syncAllMacroDevices ? streams : [deviceId];
  const binding = JSON.stringify([deviceId, ready, targets]);

  const stopPlayback = useCallback(() => {
    if (countdownTimer.current) {
      clearInterval(countdownTimer.current);
      countdownTimer.current = null;
    }
    setAiCountdown(null);
    if (run.current) {
      run.current.abort();
      run.current = null;
      cancel();
    }
    setPlaying(false);
    setIndex(-1);
  }, [cancel]);

  const cancelAiCountdown = useCallback(() => {
    if (countdownTimer.current) {
      clearInterval(countdownTimer.current);
      countdownTimer.current = null;
    }
    setAiCountdown(null);
    setDynamicSessionGoal(null);
  }, []);

  useEffect(() => {
    setRecording(false);
    setPending(0);
    setFailed(null);
    setError(null);
    let saved: MacroStep[] = [];
    try {
      const parsed = JSON.parse(readPrivate('aether_macro_' + deviceId) || '[]');
      if (Array.isArray(parsed)) saved = parsed;
    } catch { setError('Unable to load saved recording'); }
    list.current = saved;
    setSteps(saved);
    return () => { epoch.current++; stopPlayback(); };
  }, [binding, deviceId, stopPlayback]);

  function save(next: MacroStep[]) {
    list.current = next;
    setSteps(next);
    try { writePrivate('aether_macro_' + deviceId, JSON.stringify(next)); }
    catch { setError('Storage full. Export this macro before switching devices.'); }
  }

  function startRecording() {
    if (!ready || pending || run.current) return;
    if (steps.length && !window.confirm('Replace this macro? Export it first if you want to keep it.')) return;
    save([]);
    setRecording(true);
    setFailed(null);
    setError(null);
    lastTime.current = performance.now();
  }

  function append(action: Action, delayMs = 300) {
    const step = { ...action, deviceId, delayMs, id: Math.random().toString(36).slice(2) };
    save([...list.current, step]);
    return step;
  }

  function input(id: string, action: Action, inspect = false) {
    if (run.current || !streams.includes(id)) return;
    if (size && id === deviceId) action = normalize({ ...action, id:'', delayMs:0 },size);
    const record = id === deviceId && (isRecording || inspect);
    const token = epoch.current;
    let step: MacroStep | undefined;
    if (record) {
      const now = performance.now();
      step = append(action, isRecording ? Math.round(now - lastTime.current) : 300);
      lastTime.current = now;
      setPending(n => n + 1);
    }
    for (const target of syncAll && !inspect ? streams : [id]) {
      const capture = record && target === id;
      request(target, inspect ? { type: 'context' } : { ...action, record: capture })
        .then(ctx => {
          if (!capture || !step || token !== epoch.current) return;
          if (!ctx?.packageName || ctx.locked !== false) throw Error('Cannot verify foreground app');
          const source = size || { width: ctx.width, height: ctx.height };
          const bound = { ...normalize(step, source), source, fromLauncher: ctx.launcher === ctx.packageName, packageName: ctx.packageName, activity: ctx.activity };
          save(list.current.map(item => item === step ? bound : item));
        }).catch(error => {
          if (token !== epoch.current) return;
          if (capture) {
            setRecording(false);
            save(list.current.filter(item => item !== step));
          }
          setError(error.message);
        }).finally(() => {
          if (capture && token === epoch.current) setPending(n => n - 1);
        });
    }
  }

  async function stopRecording() {
    setRecording(false);
    const token = epoch.current;
    setPending(n => n + 1);
    try {
      // The device queue resolves earlier input requests before this read.
      const end = await request(deviceId, {type:'context'});
      if (epoch.current === token) save(bindLaunch(list.current, end?.packageName));
    } catch (error) {
      if (epoch.current === token) setError((error as Error).message);
    } finally {
      if (epoch.current === token) setPending(n => n - 1);
    }
  }

  async function playWorkflow(resume = false) {
    if (!ready || pending || isRecording || !steps.length || run.current) return;
    const controller = new AbortController();
    const signal = controller.signal;
    run.current = controller;
    setPlaying(true);
    setError(null);
    setFailed(null);
    const check = () => signal.throwIfAborted();
    const sleep = (ms: number) => new Promise<void>((resolve, reject) => {
      check();
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
      signal.addEventListener('abort', abort, { once: true });
    });
    const context = async (id: string) => {
      check();
      const ctx = await request(id, { type: 'context' });
      check();
      if (!ctx || ctx.locked !== false) throw Error('Unlock phone or check lock-state detection');
      return ctx;
    };
    async function waitFor(id: string, step: MacroStep) {
      const end = Date.now() + (step.timeoutMs || 5000);
      while (true) {
        const ctx = await context(id);
        try { guard(step, ctx); return ctx; }
        catch (error) {
          if (Date.now() >= end) throw error;
          await sleep(300);
        }
      }
    }
    let index = resume ? Math.max(0, steps.findIndex(s => s.id === failedStepId)) : 0;
    try {
      if (steps.some(s => s.deviceId && s.deviceId !== deviceId)) throw Error('Recording belongs to a different device');
      if (targets.length > 1 && steps.some(s => ['condition','visual_diff','wait_for_text'].includes(s.type)))
        throw Error('Screen verification requires single-device playback');
      if (steps.some(s => ['tap','swipe','text','key'].includes(s.type) && !s.packageName && !s.aiGenerated))
        throw Error('Legacy macro has no app identity. Export it and re-record before replay.');
      for (let loop = 0; loopCount === 0 || loop < loopCount; loop++, index = 0) {
        for (; index < steps.length; index++) {
          const step = steps[index];
          setIndex(index);
          await sleep(Math.max(20, step.delayMs / speedMultiplier));
          check();
          onLog('[Macro] Step ' + (index + 1) + ' ' + step.type + ' ' + (step.packageName || ''));
          if (step.type === 'delay') continue;
          if (step.type === 'adb_action') {
            await Promise.all(targets.map(id => request(id, {
              type: 'adb-action',
              adbNamespace: step.adbNamespace,
              adbArgs: step.adbArgs,
            })));
            continue;
          }
          if (step.type === 'ai_goal') {
            setDynamicSessionGoal(step.goal || 'Dynamic AI goal');
            await context(deviceId);
            continue;
          }
          if (step.type === 'wait_for_text' || step.type === 'visual_diff' || step.type === 'condition') {
            await context(deviceId);
            if (step.type === 'condition' && step.condition) {
              const c = step.condition;
              const found = await onVerifyText(c.targetText, 2500);
              check();
              const branch = (found === (c.conditionType === 'text_present') ? c.onTrue : c.onFalse) || [];
              for (const child of branch) {
                await sleep(child.delayMs / speedMultiplier);
                check();
                await request(deviceId, { ...child, packageName: child.packageName || step.packageName, replay: true });
              }
              continue;
            }
            const ok = step.type === 'visual_diff'
              ? await onCompareCanvas(step.baselineImageData) <= (step.diffThresholdPercent ?? 5)
              : await onVerifyText(step.targetText!, step.timeoutMs || 5000);
            check();
            if (!ok && errorPolicy !== 'skip') {
              if (errorPolicy === 'abort_and_home') await request(deviceId, {type:'key', keyCode:3});
              throw Error(step.type === 'visual_diff' ? 'Screen differs from baseline' : 'Text missing: ' + step.targetText);
            }
            continue;
          }
          const contexts = await Promise.all(targets.map(async id => {
            check();
            if (step.type === 'launch_app') await request(id, { type:'launch_app', packageName:step.packageName, replay:true });
            return waitFor(id, step);
          }));
          check();
          if (step.type === 'launch_app' || step.type === 'wait_for_package') continue;
          const ctx = contexts[targets.indexOf(deviceId)];
          if (step.type === 'tap' || step.type === 'swipe') {
            const swipe = step.type === 'swipe';
            onTriggerRipple(pixel(step.normX!, ctx.width), pixel(step.normY!, ctx.height), swipe,
              swipe ? pixel(step.normX2!, ctx.width) : undefined, swipe ? pixel(step.normY2!, ctx.height) : undefined);
          }
          await Promise.all(targets.map(id => request(id, { ...step, replay:true,
            duration: step.duration && step.duration / speedMultiplier })));
        }
        if (!loopCount || loop + 1 < loopCount) await sleep(500);
      }
    } catch (error) {
      if (!signal.aborted) {
        cancel();
        setFailed(steps[index]?.id || null);
        const message = 'Step ' + (index + 1) + ' · ' + (error as Error).message;
        setError(message);
        onLog(message);
      }
    } finally {
      if (run.current === controller) {
        run.current = null;
        setPlaying(false);
        setIndex(-1);
      }
    }
  }

  async function addConditionStep(condition: MacroCondition) {
    const token = epoch.current;
    try {
      const ctx = await request(deviceId, { type:'context' });
      if (token !== epoch.current) return;
      if (!ctx?.packageName) throw Error('Cannot identify foreground app');
      append({ type:'condition', condition, packageName:ctx.packageName });
    } catch (error) { setError((error as Error).message); }
  }

  function loadAiWorkflow(workflow: MacroWorkflow, autoQueue = true, countdownSeconds = 30) {
    cancelAiCountdown();
    save(workflow.steps);
    setDynamicSessionGoal(`AI Workflow: ${workflow.name}`);
    if (autoQueue && countdownSeconds > 0 && ready) {
      setAiCountdown(countdownSeconds);
      countdownTimer.current = setInterval(() => {
        setAiCountdown((prev) => {
          if (prev === null) return null;
          if (prev <= 1) {
            if (countdownTimer.current) {
              clearInterval(countdownTimer.current);
              countdownTimer.current = null;
            }
            void playWorkflow(false);
            return null;
          }
          return prev - 1;
        });
      }, 1000);
    }
  }

  function proposeDynamicSession(goal: string, countdownSeconds = 30) {
    cancelAiCountdown();
    setDynamicSessionGoal(goal);
    if (countdownSeconds > 0) {
      setAiCountdown(countdownSeconds);
      countdownTimer.current = setInterval(() => {
        setAiCountdown((prev) => {
          if (prev === null) return null;
          if (prev <= 1) {
            if (countdownTimer.current) {
              clearInterval(countdownTimer.current);
              countdownTimer.current = null;
            }
            return null;
          }
          return prev - 1;
        });
      }, 1000);
    }
  }

  function runAiWorkflowNow() {
    if (countdownTimer.current) {
      clearInterval(countdownTimer.current);
      countdownTimer.current = null;
    }
    setAiCountdown(null);
    if (list.current.length > 0) void playWorkflow(false);
  }

  return { steps, pending, isRecording, isPlaying, currentStepIndex, speedMultiplier, loopCount,
    errorPolicy, failedStepId, lastErrorMessage, syncAllMacroDevices, setSyncAllMacroDevices,
    aiCountdown, dynamicSessionGoal, loadAiWorkflow, proposeDynamicSession, cancelAiCountdown, runAiWorkflowNow,
    setErrorPolicy, setSpeedMultiplier, setLoopCount, startRecording, stopRecording,
    playWorkflow, stopPlayback, input, addConditionStep,
    addVisionTriggerStep: (targetText:string) => append({type:'wait_for_text', targetText}),
    addVisualDiffStep: (baselineImageData:string, diffThresholdPercent:number) =>
      append({type:'visual_diff', baselineImageData, diffThresholdPercent}),
    append, deleteStep: (id:string) => save(steps.filter(s => s.id !== id)),
    clearSteps: () => save([]), importSteps: save };
}

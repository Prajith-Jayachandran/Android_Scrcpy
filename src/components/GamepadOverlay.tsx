'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Gamepad2, Crosshair, Move, Settings2, X, Lock, Unlock, Play } from 'lucide-react';
import { readPrivate, writePrivate } from '../lib/secureSession';
import { GamepadButtonConfig, StreamMeta } from '@/lib/types';

interface GamepadOverlayProps {
  isVisible: boolean;
  meta?: StreamMeta | null;
  activePackage?: string;
  onSendKey: (keyCode: number) => void;
  onTap: (x: number, y: number, relX?: number, relY?: number) => void;
  onSwipe: (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    duration: number,
    normX1?: number,
    normY1?: number,
    normX2?: number,
    normY2?: number
  ) => void;
  onClose: () => void;
}

const DEFAULT_BUTTONS: GamepadButtonConfig[] = [
  { id: 'jump', label: 'SPACE', key: ' ', xPercent: 88, yPercent: 78, type: 'button' },
  { id: 'reload', label: 'R', key: 'r', xPercent: 88, yPercent: 62, type: 'button' },
  { id: 'crouch', label: 'C', key: 'c', xPercent: 78, yPercent: 88, type: 'button' },
  { id: 'fire', label: 'FIRE', key: 'f', xPercent: 76, yPercent: 65, type: 'button' },
];

export const GamepadOverlay: React.FC<GamepadOverlayProps> = ({
  isVisible,
  meta,
  activePackage,
  onSendKey,
  onTap,
  onSwipe,
  onClose,
}) => {
  const [isAimLocked, setIsAimLocked] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [buttons, setButtons] = useState<GamepadButtonConfig[]>(DEFAULT_BUTTONS);
  const [activeKeys, setActiveKeys] = useState<Set<string>>(new Set());

  const overlayRef = useRef<HTMLDivElement>(null);
  const lastWasdTimeRef = useRef<{ [key: string]: number }>({});

  // Compute dynamic device screen width and height
  const screenW = meta?.physicalWidth || meta?.width || 1080;
  const screenH = meta?.physicalHeight || meta?.height || 2373;

  // Load custom layout from the vault
  useEffect(() => {
    try {
      const saved = readPrivate('aether_gamepad_layout');
      if (saved) {
        setButtons(JSON.parse(saved));
      }
    } catch (e) {}
  }, []);

  const saveLayout = (newButtons: GamepadButtonConfig[]) => {
    setButtons(newButtons);
    try {
      writePrivate('aether_gamepad_layout', JSON.stringify(newButtons));
    } catch (e) {}
  };

  // Keyboard handler for WASD joystick and action buttons
  useEffect(() => {
    if (!isVisible) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept if user is typing in an input field
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target as HTMLElement)?.isContentEditable
      ) {
        return;
      }

      // Toggle aim lock with F1 or ~
      if (e.key === 'F1' || e.key === '`') {
        e.preventDefault();
        togglePointerLock();
        return;
      }

      const key = e.key.toLowerCase();
      setActiveKeys((prev) => new Set(prev).add(key));

      // Check configured buttons
      const btn = buttons.find((b) => b.key.toLowerCase() === key);
      if (btn) {
        if (e.repeat) return; // Prevent key repeat flooding
        const normX = btn.xPercent / 100;
        const normY = btn.yPercent / 100;
        const targetX = Math.round(normX * screenW);
        const targetY = Math.round(normY * screenH);
        onTap(targetX, targetY, normX, normY);
        return;
      }

      // Dynamic WASD Directional Touch Movement with repeat throttling
      if (['w', 'a', 's', 'd'].includes(key)) {
        const now = Date.now();
        const lastTime = lastWasdTimeRef.current[key] || 0;
        if (now - lastTime < 110) return; // Throttle to prevent swipe queue backlog
        lastWasdTimeRef.current[key] = now;

        const joyNormX = 0.22;
        const joyNormY = 0.78;
        const deltaNorm = 0.08;
        const joyCenterX = Math.round(screenW * joyNormX);
        const joyCenterY = Math.round(screenH * joyNormY);
        const joyDelta = Math.round(Math.min(screenW, screenH) * deltaNorm);

        if (key === 'w') {
          onSwipe(
            joyCenterX,
            joyCenterY,
            joyCenterX,
            joyCenterY - joyDelta,
            40,
            joyNormX,
            joyNormY,
            joyNormX,
            joyNormY - deltaNorm
          );
        } else if (key === 's') {
          onSwipe(
            joyCenterX,
            joyCenterY,
            joyCenterX,
            joyCenterY + joyDelta,
            40,
            joyNormX,
            joyNormY,
            joyNormX,
            joyNormY + deltaNorm
          );
        } else if (key === 'a') {
          onSwipe(
            joyCenterX,
            joyCenterY,
            joyCenterX - joyDelta,
            joyCenterY,
            40,
            joyNormX,
            joyNormY,
            joyNormX - deltaNorm,
            joyNormY
          );
        } else if (key === 'd') {
          onSwipe(
            joyCenterX,
            joyCenterY,
            joyCenterX + joyDelta,
            joyCenterY,
            40,
            joyNormX,
            joyNormY,
            joyNormX + deltaNorm,
            joyNormY
          );
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      setActiveKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [isVisible, buttons, onTap, onSwipe, screenW, screenH]);

  // Mouse Aim Lock (Pointer Lock API)
  const togglePointerLock = () => {
    if (document.pointerLockElement) {
      document.exitPointerLock();
      setIsAimLocked(false);
    } else {
      overlayRef.current?.requestPointerLock();
      setIsAimLocked(true);
    }
  };

  useEffect(() => {
    const handlePointerLockChange = () => {
      setIsAimLocked(!!document.pointerLockElement);
    };

    const handleMouseMove = (e: MouseEvent) => {
      if (!document.pointerLockElement) return;

      // Mouse movements in pointer lock translate into camera swipes in the aim area
      const dx = e.movementX;
      const dy = e.movementY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
        // Camera swipe centered in right half of screen
        const centerX = Math.round(screenW * 0.72);
        const centerY = Math.round(screenH * 0.52);
        const endX = centerX + Math.round(dx * 2.2);
        const endY = centerY + Math.round(dy * 2.2);
        onSwipe(
          centerX,
          centerY,
          endX,
          endY,
          30,
          0.72,
          0.52,
          endX / screenW,
          endY / screenH
        );
      }
    };

    document.addEventListener('pointerlockchange', handlePointerLockChange);
    document.addEventListener('mousemove', handleMouseMove);
    return () => {
      document.removeEventListener('pointerlockchange', handlePointerLockChange);
      document.removeEventListener('mousemove', handleMouseMove);
    };
  }, [onSwipe, screenW, screenH]);

  // Don't render anything if game is not active
  if (!isVisible) return null;

  return (
    <div
      ref={overlayRef}
      className="absolute inset-0 pointer-events-none z-30 select-none overflow-hidden rounded-[2.6rem]"
    >
      {/* Game HUD Top Bar */}
      <div className="absolute top-8 left-4 right-4 flex items-center justify-between pointer-events-auto bg-black/60 backdrop-blur-md px-3.5 py-1.5 rounded-2xl border border-white/10 shadow-lg text-xs">
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_8px_#34d399]" />
          <span className="font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-emerald-400 to-cyan-300 tracking-wider uppercase text-[11px]">
            Game Mode Active
          </span>
          {activePackage && (
            <span className="text-[10px] text-slate-400 font-mono hidden sm:inline">
              ({activePackage})
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Aim Lock Toggle */}
          <button
            onClick={togglePointerLock}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-xl font-semibold text-[11px] transition-all ${
              isAimLocked
                ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                : 'bg-white/10 text-slate-300 hover:text-white hover:bg-white/20'
            }`}
            title="Press F1 to lock mouse aim"
          >
            <Crosshair className="w-3 h-3 text-cyan-400" />
            <span>{isAimLocked ? 'Aim Locked (ESC)' : 'Aim Mode (F1)'}</span>
          </button>

          {/* Edit Layout */}
          <button
            onClick={() => setIsEditing(!isEditing)}
            className={`p-1.5 rounded-xl transition-all ${
              isEditing ? 'bg-indigo-500/30 text-indigo-300' : 'text-slate-400 hover:text-white'
            }`}
            title="Customize on-screen buttons"
          >
            <Settings2 className="w-3.5 h-3.5" />
          </button>

          {/* Close HUD */}
          <button
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-white transition-all"
            title="Hide Gamepad HUD"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Virtual Left Analog Joystick (WASD Indicator) */}
      <div className="absolute left-6 bottom-16 w-28 h-28 rounded-full border-2 border-indigo-400/40 bg-indigo-950/20 backdrop-blur-sm flex items-center justify-center pointer-events-none shadow-[0_0_20px_rgba(99,102,241,0.2)]">
        {/* Direction indicators */}
        <span
          className={`absolute top-2 text-[10px] font-bold font-mono px-1.5 py-0.5 rounded ${
            activeKeys.has('w') ? 'bg-indigo-500 text-white shadow-lg' : 'text-indigo-300/70'
          }`}
        >
          W
        </span>
        <span
          className={`absolute bottom-2 text-[10px] font-bold font-mono px-1.5 py-0.5 rounded ${
            activeKeys.has('s') ? 'bg-indigo-500 text-white shadow-lg' : 'text-indigo-300/70'
          }`}
        >
          S
        </span>
        <span
          className={`absolute left-2 text-[10px] font-bold font-mono px-1.5 py-0.5 rounded ${
            activeKeys.has('a') ? 'bg-indigo-500 text-white shadow-lg' : 'text-indigo-300/70'
          }`}
        >
          A
        </span>
        <span
          className={`absolute right-2 text-[10px] font-bold font-mono px-1.5 py-0.5 rounded ${
            activeKeys.has('d') ? 'bg-indigo-500 text-white shadow-lg' : 'text-indigo-300/70'
          }`}
        >
          D
        </span>
        <div className="w-10 h-10 rounded-full bg-indigo-500/30 border border-indigo-400 flex items-center justify-center text-[10px] font-bold text-white shadow-inner">
          <Move className="w-4 h-4 text-indigo-300 opacity-80" />
        </div>
      </div>

      {/* Action Buttons mapped on screen */}
      {buttons.map((btn) => {
        const isPressed = activeKeys.has(btn.key.toLowerCase());
        return (
          <div
            key={btn.id}
            style={{
              position: 'absolute',
              left: `${btn.xPercent}%`,
              top: `${btn.yPercent}%`,
              transform: 'translate(-50%, -50%)',
            }}
            className={`w-12 h-12 rounded-2xl flex flex-col items-center justify-center border font-bold transition-all pointer-events-auto cursor-pointer ${
              isPressed
                ? 'bg-gradient-to-br from-indigo-500 to-purple-500 text-white border-white shadow-[0_0_20px_rgba(99,102,241,0.8)] scale-95'
                : 'bg-black/50 backdrop-blur-md text-slate-200 border-white/20 hover:border-indigo-400 hover:text-white'
            }`}
            onClick={() => {
              const normX = btn.xPercent / 100;
              const normY = btn.yPercent / 100;
              const targetX = Math.round(normX * screenW);
              const targetY = Math.round(normY * screenH);
              onTap(targetX, targetY, normX, normY);
            }}
          >
            <span className="text-[10px] font-mono leading-none">{btn.label}</span>
            <span className="text-[8px] opacity-60 font-mono mt-0.5">[{btn.key.toUpperCase()}]</span>
          </div>
        );
      })}
    </div>
  );
};

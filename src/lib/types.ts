export interface DeviceInfo {
  id: string;
  status: 'device' | 'unauthorized' | 'offline' | 'unknown';
  model?: string;
  product?: string;
  isWireless?: boolean;
  rooted?: boolean;
  rootMethod?: 'magisk' | 'kernelsu' | 'su' | 'none';
}

export interface StreamMeta {
  codec: string;
  width: number;
  height: number;
  physicalWidth?: number;
  physicalHeight?: number;
  deviceId?: string;
}

export interface LogMessage {
  id: string;
  message: string;
  timestamp: number;
  type?: 'info' | 'error' | 'system';
}

// Feature #8 & Advanced Automation: Macro Types
export type MacroActionType =
  | 'tap'
  | 'swipe'
  | 'key'
  | 'text'
  | 'delay'
  | 'launch_app'
  | 'wait_for_package'
  | 'wait_for_text'
  | 'condition'
  | 'visual_diff'
  | 'ai_goal'
  | 'adb_action';

export type AdbNamespace =
  | 'am'
  | 'pm'
  | 'input'
  | 'settings'
  | 'dumpsys'
  | 'cmd'
  | 'wm'
  | 'logcat'
  | 'monkey'
  | 'su';

export type MacroErrorPolicy = 'abort_and_home' | 'pause_prompt' | 'skip';

export interface MacroCondition {
  conditionType: 'text_present' | 'text_absent';
  targetText: string;
  onTrue: MacroStep[];
  onFalse?: MacroStep[];
}

export interface MacroStep {
  id: string;
  type: MacroActionType;
  delayMs: number; // Delay before executing this step
  // Tap parameters
  x?: number;
  y?: number;
  // Swipe parameters
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  duration?: number;
  // Key parameters
  keyCode?: number;
  // Text parameters
  text?: string;
  // OCR / Vision Trigger parameters
  targetText?: string;
  timeoutMs?: number;
  packageName?: string;
  activity?: string;
  fromLauncher?: boolean;
  deviceId?: string;
  source?: { width: number; height: number };
  normX?: number;
  normY?: number;
  normX2?: number;
  normY2?: number;
  // If/Else Conditional Branching (Feature #2)
  condition?: MacroCondition;
  // Visual Diff Regression (Feature #10)
  baselineImageData?: string;
  diffThresholdPercent?: number;
  // Dynamic AI / MCP execution
  goal?: string;
  adbNamespace?: AdbNamespace;
  adbArgs?: string[];
  aiGenerated?: boolean;
}

export interface MacroWorkflow {
  id: string;
  name: string;
  steps: MacroStep[];
  createdAt: number;
}

// Feature #4: Developer Quick-Fill Vault Snippet
export interface QuickFillSnippet {
  id: string;
  title: string;
  value: string;
  category: 'auth' | 'data' | 'payment' | 'custom';
}

// Feature #6: Hardware State Mocking
export interface HardwareMockState {
  batteryLevel: number;
  isUnplugged: boolean;
  airplaneMode: boolean;
}

// Feature #3: Gamepad Virtual Keys & Layout
export interface GamepadButtonConfig {
  id: string;
  label: string;
  key: string;
  xPercent: number; // 0 to 100% on screen
  yPercent: number;
  type: 'button' | 'joystick' | 'aim';
  actionKeyCode?: number;
}

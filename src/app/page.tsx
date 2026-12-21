'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { DeviceManager } from '@/components/DeviceManager';
import { ControlsSidebar } from '@/components/ControlsSidebar';
import { ScreenViewer } from '@/components/ScreenViewer';
import { DiagnosticsPanel } from '@/components/DiagnosticsPanel';
import { CursorTrail } from '@/components/CursorTrail';
import { DeviceTabBar } from '@/components/DeviceTabBar';
import { NewUsbDeviceModal } from '@/components/NewUsbDeviceModal';
import { WifiPairingModal, type WifiPairingPayload } from '@/components/WifiPairingModal';
import { MacroEditor } from '@/components/MacroEditor';
import { useMultiWebCodecs } from '@/hooks/useMultiWebCodecs';
import { useMacroRecorder } from '@/hooks/useMacroRecorder';
import { useCanvasOcr } from '@/hooks/useCanvasOcr';
import { usePictureInPicture } from '@/hooks/usePictureInPicture';
import { useDeviceAudio } from '@/hooks/useDeviceAudio';
import { useAdaptiveBitrate } from '@/hooks/useAdaptiveBitrate';
import { useSecurityShield } from '@/hooks/useSecurityShield';
import { screenRecorder } from '@/lib/screenRecorder';
import { DeviceInfo, StreamMeta, HardwareMockState, MacroCondition } from '@/lib/types';
import { Context } from '@/lib/input';
import { SecureGate } from '@/components/SecureGate';
import { connect, Connection, fetchMcpToken } from '@/lib/secureSession';
import { Cast, ShieldCheck, KeyRound, RotateCcw, Usb, Wifi } from 'lucide-react';

export default function Home() {
  return <SecureGate>{(session,lock) => <Dashboard session={session} lock={lock}/>}</SecureGate>;
}

function Dashboard({session,lock}:{session:Connection;lock:()=>void}) {
  const clipTimer = useRef<ReturnType<typeof setTimeout>>();
  const [storageError,setStorageError] = useState(false);
  useSecurityShield();

  const wsRef = useRef<WebSocket | null>(null);

  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const selectedDeviceIdRef = useRef<string>('');
  useEffect(() => {
    selectedDeviceIdRef.current = selectedDeviceId;
  }, [selectedDeviceId]);

  const [streamingDeviceIds, setStreamingDeviceIds] = useState<Set<string>>(new Set());
  const [deviceMetas, setDeviceMetas] = useState<Record<string, StreamMeta>>({});
  const [isScanning, setIsScanning] = useState<boolean>(false);

  // Feature #6: Hardware State Mocking
  const [hardwareMockState, setHardwareMockState] = useState<HardwareMockState>({
    batteryLevel: 100,
    isUnplugged: false,
    airplaneMode: false,
  });

  // Feature #1: Point-and-Click Inspector HUD
  const [isInspectMode, setIsInspectMode] = useState<boolean>(false);

  // Feature #8: Live Visual Touch Ripples & Heatmap Vectors
  const [activeRipple, setActiveRipple] = useState<{
    x: number;
    y: number;
    isSwipe?: boolean;
    x2?: number;
    y2?: number;
    id: number;
  } | null>(null);

  // Feature #3: Instant Screen-to-GIF / Clip Recorder State
  const [isRecordingClip, setIsRecordingClip] = useState<boolean>(false);

  // Feature #4: Multi-Device Parallel View Modes ('tabs' or 'split')
  const [viewMode, setViewMode] = useState<'tabs' | 'split'>('tabs');

  // Feature #4: Multi-Device Sync Input Toggle
  const [syncAll, setSyncAll] = useState<boolean>(false);

  const [rootAllowlists, setRootAllowlists] = useState<Record<string, string[]>>({});
  const [mcpCopied, setMcpCopied] = useState(false);
  const [wifiPairingOpen, setWifiPairingOpen] = useState(false);
  const [wifiPairingInfo, setWifiPairingInfo] = useState<WifiPairingPayload | null>(null);
  const [connectionMode, setConnectionMode] = useState<'all' | 'wired' | 'wireless'>('all');
  const [showModePicker, setShowModePicker] = useState<boolean>(true);

  // Feature #3: Context-Aware Game Detection State
  const [isGameActive, setIsGameActive] = useState<boolean>(false);
  const [activePackage, setActivePackage] = useState<string>('');
  const manualGamepadRef = useRef<boolean>(false);

  // USB Multi-Device Link Pop-up Modal State
  const [newUsbModalOpen, setNewUsbModalOpen] = useState<boolean>(false);
  const newUsbModalOpenRef = useRef<boolean>(false);
  useEffect(() => {
    newUsbModalOpenRef.current = newUsbModalOpen;
  }, [newUsbModalOpen]);

  const [detectedUsbDevice, setDetectedUsbDevice] = useState<DeviceInfo | null>(null);
  const isManualRefreshRef = useRef<boolean>(false);
  const knownDeviceIdsRef = useRef<Set<string>>(new Set());
  const isInitialBootRef = useRef<boolean>(true);

  const devicesRef = useRef<DeviceInfo[]>([]);
  useEffect(() => {
    devicesRef.current = devices;
  }, [devices]);

  const addLog = useCallback((message: string) => {
    // Do not emit command payloads, package names or clipboard contents.
  }, []);

  // Multi-Device WebCodecs Decoder Pool (Decodes each device in parallel)
  const { registerCanvas, decodeChunk, resetDecoder, fpsMap } = useMultiWebCodecs();

  // Active Canvas Element Ref Map (Tracks mounted canvas for OCR and PiP sync)
  const selectedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasElementsRef = useRef<Record<string, HTMLCanvasElement>>({});

  useEffect(() => {
    selectedCanvasRef.current = canvasElementsRef.current[selectedDeviceId] || null;
  }, [selectedDeviceId]);

  const handleRegisterCanvas = useCallback(
    (deviceId: string, canvas: HTMLCanvasElement | null) => {
      if (canvas) {
        canvasElementsRef.current[deviceId] = canvas;
        if (deviceId === selectedDeviceIdRef.current) {
          selectedCanvasRef.current = canvas;
        }
      } else {
        delete canvasElementsRef.current[deviceId];
        if (selectedCanvasRef.current === canvasElementsRef.current[deviceId]) {
          selectedCanvasRef.current = null;
        }
      }
      registerCanvas(deviceId, canvas);
    },
    [registerCanvas]
  );

  // Current active device streaming state and fps
  const activeDevice = devices.find((d) => d.id === selectedDeviceId);
  const isStreaming = streamingDeviceIds.has(selectedDeviceId);
  const activeMeta = deviceMetas[selectedDeviceId] || null;
  const currentFps = fpsMap[selectedDeviceId] || 0;

  const [nativeTouch, setNativeTouch] = useState<Record<string,boolean>>({});
  const pendingInputs = useRef(new Map<number, {resolve: (ctx?: Context) => void; reject: (err: Error) => void}>());
  const counter = useRef(0);
  const [appCheck, setAppCheck] = useState<{id:string; message:string} | null>(null);
  useEffect(() => { setAppCheck(null); }, [selectedDeviceId, isStreaming]);
  const request = useCallback((deviceId:string, msg:object) => new Promise<Context | undefined>((resolve,reject) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return reject(Error('Disconnected'));
    const requestId = ++counter.current;
    const timer = setTimeout(() => {
      pendingInputs.current.delete(requestId);
      reject(Error('Input timed out. Check device before retrying.'));
    }, 20000);
    pendingInputs.current.set(requestId, {
      resolve: ctx => { clearTimeout(timer); resolve(ctx); },
      reject: err => { clearTimeout(timer); reject(err); }
    });
    ws.send(JSON.stringify({ ...msg, deviceId, requestId, syncAll:false }));
  }), []);
  const cancel = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN)
      wsRef.current.send(JSON.stringify({type:'cancel-input'}));
  }, []);

  // Feature: Canvas OCR & Vision Triggers
  const ocr = useCanvasOcr({
    canvasRef: selectedCanvasRef as React.RefObject<HTMLCanvasElement>,
    onLog: addLog,
  });

  // Feature #10: Visual Diff Screen Comparator
  const handleCompareCanvas = useCallback(async (baselineDataUrl?: string) => {
    const canvas = selectedCanvasRef.current;
    if (!canvas || !baselineDataUrl) throw Error('Missing screen or baseline');
    return await screenRecorder.compareCanvas(canvas, baselineDataUrl);
  }, []);

  const macroRecorder = useMacroRecorder({
    deviceId: selectedDeviceId,
    size: activeMeta ? {width:activeMeta.physicalWidth || activeMeta.width,height:activeMeta.physicalHeight || activeMeta.height} : undefined,
    streams: devices.filter(d => d.status === 'device' && streamingDeviceIds.has(d.id)).map(d => d.id),
    request, cancel, syncAll,
    onVerifyText: ocr.waitForTextOnCanvas,
    onCompareCanvas: handleCompareCanvas,
    onTriggerRipple: (x, y, isSwipe, x2, y2) =>
      setActiveRipple({ x, y, isSwipe, x2, y2, id: Date.now() }),
    onLog: addLog,
  });
  const macroRecorderRef = useRef(macroRecorder);
  macroRecorderRef.current = macroRecorder;

  // Feature #1: Point-and-Click Inspector Coordinate Receiver
  const handleInspectCoordinate = useCallback(
    (x: number, y: number, relX: number, relY: number) => {
      macroRecorder.input(selectedDeviceId, {type:'tap', x, y}, true);
    },
    [macroRecorder, selectedDeviceId]
  );

  // Feature #10: Capture Visual Diff Baseline
  const handleAddVisualDiffStep = useCallback(() => {
    const canvas = selectedCanvasRef.current;
    if (!canvas || !isStreaming) {
      addLog('[Visual Diff]: Mirror must be streaming to capture baseline snapshot.');
      return;
    }
    const snapshot = screenRecorder.captureSnapshot(canvas);
    if (snapshot) {
      macroRecorder.addVisualDiffStep(snapshot, 5);
      addLog('✔ Visual Diff baseline snapshot captured and added to macro workflow.');
    }
  }, [macroRecorder, isStreaming, addLog]);

  // Feature #3: Instant Screen-to-GIF / Clip Recorder
  const handleCaptureInstantClip = useCallback(async () => {
    const canvas = selectedCanvasRef.current;
    if (!canvas || !isStreaming) {
      addLog('[Recorder]: Screen mirror must be active to record a clip.');
      return;
    }
    if (isRecordingClip) {
      clearTimeout(clipTimer.current);
      const result = await screenRecorder.stopRecording();
      setIsRecordingClip(false);
      if (result) {
        screenRecorder.downloadClip(result);
        addLog(`✔ Saved video clip: ${result.filename}`);
      }
    } else {
      const started = screenRecorder.startRecording(canvas);
      if (started) {
        setIsRecordingClip(true);
        addLog('📹 Recording 5-second screen clip...');
        clipTimer.current = setTimeout(async () => {
          const result = await screenRecorder.stopRecording();
          setIsRecordingClip(false);
          if (result) {
            screenRecorder.downloadClip(result);
            addLog(`✔ Auto-downloaded 5s clip: ${result.filename}`);
          }
        }, 5000);
      }
    }
  }, [isStreaming, isRecordingClip, addLog]);

  // Feature #6: Hardware State Mocking Handlers
  const handleSetBatteryMock = useCallback(
    (level: number, unplug: boolean) => {
      if (!wsRef.current || !selectedDeviceId) return;
      wsRef.current.send(
        JSON.stringify({
          type: 'set-battery-mock',
          deviceId: selectedDeviceId,
          level,
          unplug,
        })
      );
    },
    [selectedDeviceId]
  );

  const handleResetBatteryMock = useCallback(() => {
    if (!wsRef.current || !selectedDeviceId) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'reset-battery-mock',
        deviceId: selectedDeviceId,
      })
    );
  }, [selectedDeviceId]);

  const handleSetAirplaneMode = useCallback(
    (enabled: boolean) => {
      if (!wsRef.current || !selectedDeviceId) return;
      wsRef.current.send(
        JSON.stringify({
          type: 'set-airplane-mode',
          deviceId: selectedDeviceId,
          enabled,
        })
      );
    },
    [selectedDeviceId]
  );

  const sendKey = (keyCode:number) => macroRecorder.input(selectedDeviceId,{type:'key',keyCode});
  const sendText = (text:string) => macroRecorder.input(selectedDeviceId,{type:'text',text});
  const handleTapForDevice = (id:string,x:number,y:number,normX?:number,normY?:number) =>
    macroRecorder.input(id,{type:'tap',x,y,normX,normY});
  const handleSwipeForDevice = (id:string,x1:number,y1:number,x2:number,y2:number,duration:number,
    normX?:number,normY?:number,normX2?:number,normY2?:number) =>
    macroRecorder.input(id,{type:'swipe',x1,y1,x2,y2,duration,normX,normY,normX2,normY2});

  // Feature: Document Picture-in-Picture Pop-out Mode
  const pip = usePictureInPicture({
    deviceId: selectedDeviceId,
    meta: activeMeta,
    canvasRef: selectedCanvasRef as React.RefObject<HTMLCanvasElement>,
    onTap: (targetId, x, y) => handleTapForDevice(targetId, x, y),
    onSwipe: (targetId, x1, y1, x2, y2, d) => handleSwipeForDevice(targetId, x1, y1, x2, y2, d),
    onSendKey: (code) => sendKey(code),
  });

  // Feature: Web Audio API Streamer & Speaker Destination Toggle
  const audio = useDeviceAudio({
    deviceId: selectedDeviceId,
    wsRef,
    onLog: addLog,
  });

  // Feature: Dynamic Adaptive Bitrate & Resolution (ABR) Monitor
  const abr = useAdaptiveBitrate({
    deviceId: selectedDeviceId,
    wsRef,
    onLog: addLog,
  });

  const handlePongRef = useRef(abr.handlePong);
  useEffect(() => {
    handlePongRef.current = abr.handlePong;
  }, [abr.handlePong]);

  // Connect to WebSocket Server
  useEffect(() => {
    const ws = connect(session);
    let last = 0;
    const activity = (event:Event) => {
      if (event.isTrusted && Date.now() - last > 10000 && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({type:'activity'}));
        last = Date.now();
      }
    };
    const storageFailed = () => setStorageError(true);
    window.addEventListener('vault-error',storageFailed);
    window.addEventListener('pointerdown',activity,true);
    window.addEventListener('keydown',activity,true);
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    ws.onopen = () => {
      addLog('WebSocket connection established. Scanning for devices...');
      ws.send(JSON.stringify({ type: 'get-devices' }));
    };

    ws.onmessage = (event) => {
      // Parallel Binary Video Packet from Server
      if (event.data instanceof ArrayBuffer) {
        const view = new Uint8Array(event.data);
        if (view[0] === 0x01) {
          const idLen = view[1];
          let targetDevId = selectedDeviceIdRef.current;
          let flags = 0;
          let pts = 0;
          let naluPayload: Uint8Array;

          if (idLen > 3 && view.length > 11 + idLen) {
            // Multi-device frame tagged with exact target deviceId
            targetDevId = new TextDecoder().decode(view.subarray(2, 2 + idLen));
            flags = view[2 + idLen];
            const dataView = new DataView(event.data);
            pts = Number(dataView.getBigUint64(3 + idLen, false));
            naluPayload = view.subarray(11 + idLen);
          } else {
            // Legacy untagged frame fallback
            flags = view[1];
            const dataView = new DataView(event.data);
            pts = Number(dataView.getBigUint64(2, false));
            naluPayload = view.subarray(10);
          }

          const isKeyFrame = (flags & 0x01) !== 0;
          const isConfig = (flags & 0x02) !== 0;

          // Decodes directly to the corresponding device's independent decoder & canvas in parallel
          decodeChunk(targetDevId, naluPayload, isKeyFrame, isConfig, pts);
        } else if (view[0] === 0x02) {
          // Parallel Binary Audio Packet from Server (Web Audio API Stream)
          const idLen = view[1];
          let targetDevId = selectedDeviceIdRef.current;
          let pcmPayload: Uint8Array;
          if (idLen > 0 && view.length > 10 + idLen) {
            targetDevId = new TextDecoder().decode(view.subarray(2, 2 + idLen));
            pcmPayload = view.subarray(10 + idLen);
          } else {
            pcmPayload = view.subarray(2);
          }
          audio.feedAudioChunk(targetDevId, pcmPayload);
        }
        return;
      }

      // JSON Control/Log messages
      try {
        const msg = JSON.parse(event.data);
        switch (msg.type) {
          case 'display':
            setDeviceMetas(prev => prev[msg.deviceId] ? {...prev,[msg.deviceId]:{...prev[msg.deviceId],
              physicalWidth:msg.width,physicalHeight:msg.height}} : prev);
            break;
          case 'input-result': {
            const item = pendingInputs.current.get(msg.requestId);
            pendingInputs.current.delete(msg.requestId);
            if (msg.error) {
              item?.reject(Error(msg.error));
            } else item?.resolve(msg.ctx);
            break;
          }
          case 'devices': {
            setIsScanning(false);
            const incomingDevices: DeviceInfo[] = msg.devices || [];
            const incomingIds = new Set(incomingDevices.map((d) => d.id));

            // On initial boot, link all currently detected devices directly
            if (isInitialBootRef.current) {
              isInitialBootRef.current = false;
              incomingDevices.forEach((d) => knownDeviceIdsRef.current.add(d.id));
              setDevices(incomingDevices);

              if (incomingDevices.length > 0 && !selectedDeviceIdRef.current) {
                const readyDev = incomingDevices.find((d: DeviceInfo) => d.status === 'device');
                setSelectedDeviceId(readyDev ? readyDev.id : incomingDevices[0].id);
                addLog(`✔ Initialized tool with ${incomingDevices.length} USB device(s).`);
              }
              isManualRefreshRef.current = false;
              break;
            }

            // 1. Clean up disconnected devices from known set
            for (const id of Array.from(knownDeviceIdsRef.current)) {
              if (!incomingIds.has(id)) {
                knownDeviceIdsRef.current.delete(id);
              }
            }

            // Update existing connected devices (handles unplugging & status changes like unauthorized -> device)
            setDevices((prevConnected) => {
              const updated = prevConnected
                .filter((d) => incomingIds.has(d.id))
                .map((d) => {
                  const latest = incomingDevices.find((inc) => inc.id === d.id);
                  if (latest) {
                    if (d.status === 'unauthorized' && latest.status === 'device') {
                      addLog(`✔ Device ${latest.model || latest.id} authorized on phone! Ready to mirror.`);
                    }
                    return latest;
                  }
                  return d;
                });

              const existingIds = new Set(updated.map((d) => d.id));
              const newWireless = incomingDevices.filter((d) => d.isWireless && !existingIds.has(d.id));
              const merged = [...updated, ...newWireless];

              // If currently selected device was disconnected, switch to first remaining
              if (selectedDeviceIdRef.current && !incomingIds.has(selectedDeviceIdRef.current)) {
                const fallback = merged[0];
                setSelectedDeviceId(fallback ? fallback.id : '');
                addLog(`Device ${selectedDeviceIdRef.current} disconnected.`);
              } else if (!selectedDeviceIdRef.current && newWireless.length > 0) {
                setSelectedDeviceId(newWireless[0].id);
              }

              return merged;
            });

            // 2. Check for New Devices (Authorized OR Unauthorized)
            if (isManualRefreshRef.current) {
              isManualRefreshRef.current = false;
              // User clicked refresh: find any physical USB device not yet connected to the tool
              const currentConnectedIds = new Set(devicesRef.current.map((d) => d.id));
              const unlinkedCandidate = incomingDevices.find((d) => !currentConnectedIds.has(d.id));

              if (unlinkedCandidate) {
                setDetectedUsbDevice(unlinkedCandidate);
                setNewUsbModalOpen(true);
                addLog(
                  `Detected new USB device: ${unlinkedCandidate.model || unlinkedCandidate.id} (${unlinkedCandidate.status}). Prompting to connect to tool...`
                );
              } else if (incomingDevices.length > 0) {
                addLog(`✔ Device list refreshed: ${incomingDevices.length} device(s) active and ready.`);
              } else {
                addLog('No USB devices detected. Connect a phone via USB with USB debugging enabled.');
              }
            } else {
              // Automatic 4s background scan:
              // Prompt for any new device that hasn't been acknowledged (not in knownDeviceIdsRef)
              if (!newUsbModalOpenRef.current) {
                const brandNewCandidate = incomingDevices.find(
                  (d) => !d.isWireless && !knownDeviceIdsRef.current.has(d.id)
                );

                if (brandNewCandidate) {
                  setDetectedUsbDevice(brandNewCandidate);
                  setNewUsbModalOpen(true);
                  addLog(
                    `Detected new USB device: ${brandNewCandidate.model || brandNewCandidate.id} (${brandNewCandidate.status}). Prompting to connect to tool...`
                  );
                }
              }
            }
            break;
          }

          case 'meta': {
            const devId = msg.deviceId || selectedDeviceIdRef.current;
            if (devId) {
              if (devId.startsWith('wifi-')) {
                setDevices((prev) => prev.some((d) => d.id === devId) ? prev : [
                  ...prev,
                  { id: devId, status: 'device', model: 'Android Wi-Fi', product: 'Wi-Fi / Hotspot', isWireless: true },
                ]);
              }
              setDeviceMetas((prev) => ({
                ...prev,
                [devId]: {
                  codec: msg.codec,
                  width: msg.width,
                  height: msg.height,
                  physicalWidth: msg.physicalWidth,
                  physicalHeight: msg.physicalHeight,
                  deviceId: devId,
                },
              }));
              setStreamingDeviceIds((prev) => new Set(prev).add(devId));
            }
            break;
          }

          case 'stream-stopped': {
            const stoppedDevId = msg.deviceId || selectedDeviceIdRef.current;
            if (stoppedDevId) {
              setStreamingDeviceIds((prev) => {
                const next = new Set(prev);
                next.delete(stoppedDevId);
                return next;
              });
              if (stoppedDevId === selectedDeviceIdRef.current) audio.resetAudio();
              resetDecoder(stoppedDevId);
            }
            break;
          }

          case 'root-allowlist-updated': {
            if (msg.deviceId && Array.isArray(msg.packages)) {
              setRootAllowlists(prev => ({ ...prev, [msg.deviceId]: msg.packages }));
            }
            break;
          }

          case 'macro-workflow-received': {
            if (msg.workflow && (!msg.deviceId || msg.deviceId === selectedDeviceIdRef.current)) {
              macroRecorderRef.current?.loadAiWorkflow(msg.workflow, msg.autoQueue !== false, msg.countdownSeconds ?? 30);
            }
            break;
          }

          case 'dynamic-session-proposed': {
            if (msg.goal && (!msg.deviceId || msg.deviceId === selectedDeviceIdRef.current)) {
              macroRecorderRef.current?.proposeDynamicSession(msg.goal, msg.countdownSeconds ?? 30);
            }
            break;
          }

          case 'wifi-pairing-info': {
            setWifiPairingInfo({
              ips: msg.ips || [],
              port: msg.port || 3443,
              pairingToken: msg.pairingToken || '',
              certFingerprint: msg.certFingerprint || '',
              expiresAt: msg.expiresAt || Date.now() + 120_000,
            });
            break;
          }

          case 'wifi-paired': {
            if (typeof msg.deviceId === 'string') {
              knownDeviceIdsRef.current.add(msg.deviceId);
              const pairedDevice: DeviceInfo = msg.device || {
                id: msg.deviceId,
                status: 'device',
                model: 'Android Wi-Fi',
                product: 'Wi-Fi / Hotspot',
                isWireless: true,
              };
              setDevices((prev) => prev.some((d) => d.id === msg.deviceId) ? prev : [...prev, pairedDevice]);
              setConnectionMode((prev) => (prev === 'wired' ? 'all' : prev));
              setWifiPairingOpen(false);
              setSelectedDeviceId(msg.deviceId);
              if (wsRef.current?.readyState === WebSocket.OPEN) {
                wsRef.current.send(JSON.stringify({
                  type: 'start-stream',
                  deviceId: msg.deviceId,
                  nativeTouch: nativeTouch[msg.deviceId] ?? true,
                }));
              }
            }
            break;
          }

          case 'hardware-mock-updated': {
            if (msg.deviceId === selectedDeviceIdRef.current) {
              setHardwareMockState((prev) => ({
                ...prev,
                batteryLevel: msg.batteryLevel ?? prev.batteryLevel,
                isUnplugged: msg.isUnplugged ?? prev.isUnplugged,
              }));
              addLog(`[Hardware Mock]: Battery set to ${msg.batteryLevel}% (${msg.isUnplugged ? 'Unplugged' : 'Charging'})`);
            }
            break;
          }

          case 'hardware-mock-reset': {
            if (msg.deviceId === selectedDeviceIdRef.current) {
              setHardwareMockState({ batteryLevel: 100, isUnplugged: false, airplaneMode: false });
              addLog(`[Hardware Mock]: Hardware overrides reset to physical.`);
            }
            break;
          }

          case 'airplane-mode-updated': {
            if (msg.deviceId === selectedDeviceIdRef.current) {
              setHardwareMockState((prev) => ({
                ...prev,
                airplaneMode: msg.airplaneMode ?? prev.airplaneMode,
              }));
              addLog(`[Hardware Mock]: Airplane mode ${msg.airplaneMode ? 'ENABLED' : 'DISABLED'}`);
            }
            break;
          }

          case 'game-mode-status': {
            if (msg.deviceId === selectedDeviceIdRef.current) {
              setActivePackage(msg.package);
              if (msg.isGame) {
                setIsGameActive(true);
              } else if (!manualGamepadRef.current) {
                setIsGameActive(false);
              }
            }
            break;
          }

          case 'pong': {
            if (typeof msg.timestamp === 'number') {
              handlePongRef.current(msg.timestamp);
            }
            break;
          }

          case 'log': {
            addLog(msg.message);
            break;
          }
        }
      } catch (e) {
        console.warn('Non-JSON message received:', event.data);
      }
    };

    ws.onerror = () => {
      addLog('[Error] WebSocket error encountered.');
    };

    ws.onclose = () => {
      for (const item of pendingInputs.current.values()) item.reject(Error('Disconnected'));
      pendingInputs.current.clear();
      addLog('[System] Connection lost. Reload to reconnect.');
      setStreamingDeviceIds(new Set());
      lock();
    };

    return () => {
      window.removeEventListener('vault-error',storageFailed);
      window.removeEventListener('pointerdown',activity,true);
      window.removeEventListener('keydown',activity,true);
      clearTimeout(clipTimer.current);
      screenRecorder.discard();
      ws.onmessage = null;
      ws.onclose = null;
      for (const item of pendingInputs.current.values()) item.reject(Error('Locked'));
      pendingInputs.current.clear();
      ws.close();
      wsRef.current = null;
    };
  }, [addLog, decodeChunk, resetDecoder, session, lock]);

  // Periodic device scanning when not all devices streaming
  useEffect(() => {
    const timer = setInterval(() => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'get-devices' }));
      }
    }, 4000);

    return () => clearInterval(timer);
  }, []);

  // Periodic foreground game detection for active device
  useEffect(() => {
    if (!isStreaming || !selectedDeviceId) return;

    const gameCheckTimer = setInterval(() => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'check-game-mode',
            deviceId: selectedDeviceId,
          })
        );
      }
    }, 3500);

    return () => clearInterval(gameCheckTimer);
  }, [isStreaming, selectedDeviceId]);

  // Manual Refresh Button Action -> Scans USB and triggers prompt
  const handleManualRefresh = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      setIsScanning(true);
      isManualRefreshRef.current = true;
      addLog('Scanning for connected USB devices...');
      wsRef.current.send(JSON.stringify({ type: 'get-devices' }));
    }
  }, [addLog]);

  // Start stream explicitly (does NOT auto-run on tab switch)
  const startStream = useCallback(
    (targetId?: string) => {
      const devId = targetId || selectedDeviceId;
      if (!devId || !wsRef.current) return;
      wsRef.current.send(
        JSON.stringify({
          type: 'start-stream',
          deviceId: devId,
          nativeTouch: nativeTouch[devId] ?? true,
        })
      );
    },
    [selectedDeviceId,nativeTouch]
  );

  // Stop stream explicitly for current device
  const stopStream = useCallback(
    (targetId?: string) => {
      const devId = targetId || selectedDeviceId;
      if (!wsRef.current || !devId) return;
      manualGamepadRef.current = false;
      setIsGameActive(false);
      wsRef.current.send(
        JSON.stringify({
          type: 'stop-stream',
          deviceId: devId,
        })
      );
    },
    [selectedDeviceId]
  );

  // Dropdown Selection: Switches active tab WITHOUT auto-starting mirroring
  const handleSelectDeviceFromDropdown = useCallback((deviceId: string) => {
    if (!deviceId) return;
    manualGamepadRef.current = false;
    setIsGameActive(false);
    setSelectedDeviceId(deviceId);
  }, []);

  // Tab Selection: Switches active tab WITHOUT auto-starting mirroring
  const handleSelectTab = useCallback(
    (newDeviceId: string) => {
      if (newDeviceId === selectedDeviceId) return;
      manualGamepadRef.current = false;
      setIsGameActive(false);
      setSelectedDeviceId(newDeviceId);
    },
    [selectedDeviceId]
  );

  // Manual Gamepad Toggle & Close Handlers
  const handleToggleGamepad = useCallback(() => {
    const nextState = !isGameActive;
    manualGamepadRef.current = nextState;
    setIsGameActive(nextState);
    addLog(nextState ? '🎮 Gamepad Overlay manually ENABLED.' : '🎮 Gamepad Overlay manually DISABLED.');
  }, [isGameActive, addLog]);

  const handleCloseGamepad = useCallback(() => {
    manualGamepadRef.current = false;
    setIsGameActive(false);
    addLog('🎮 Gamepad Overlay closed.');
  }, [addLog]);

  // Synchronized Multi-Boxing Toggle (Replicates touch/key inputs across all devices)
  const handleToggleSync = useCallback(() => {
    const nextState = !syncAll;
    setSyncAll(nextState);
    // Only explicitly started streams participate in synchronization.
  }, [syncAll]);

  // Confirm Pop-up: Connect New USB Device as Tab & Start Mirroring
  const handleConfirmNewUsbLink = useCallback(() => {
    if (!detectedUsbDevice) return;
    const targetId = detectedUsbDevice.id;
    const brand = detectedUsbDevice.model || detectedUsbDevice.product || targetId;
    knownDeviceIdsRef.current.add(targetId);
    setNewUsbModalOpen(false);

    // Add to connected devices list so it appears in the top tab bar and dropdown
    setDevices((prev) => {
      if (prev.some((d) => d.id === targetId)) {
        return prev.map((d) => (d.id === targetId ? detectedUsbDevice : d));
      }
      return [...prev, detectedUsbDevice];
    });

    setSelectedDeviceId(targetId);

    if (detectedUsbDevice.status === 'device') {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'start-stream',
            deviceId: targetId,
            nativeTouch: nativeTouch[targetId] ?? true,
          })
        );
      }
      addLog(`✔ Created new USB link tab for ${brand} and started mirroring!`);
    } else {
      addLog(
        `✔ Added ${brand} as a tab in the tool. Please tap "Allow USB debugging" on the phone screen to enable mirroring.`
      );
    }

    setDetectedUsbDevice(null);
  }, [detectedUsbDevice, addLog]);

  // Cancel Pop-up: Dismiss modal and keep existing tabs untouched
  const handleCancelNewUsbLink = useCallback(() => {
    if (detectedUsbDevice) {
      knownDeviceIdsRef.current.add(detectedUsbDevice.id);
      addLog(
        `Ignored USB device: ${detectedUsbDevice.model || detectedUsbDevice.id}. Click the refresh icon near the dropdown to connect it at any time.`
      );
    }
    setNewUsbModalOpen(false);
    setDetectedUsbDevice(null);
  }, [detectedUsbDevice, addLog]);

  const handleClipboardPaste = (text:string) => {
    if (macroRecorder.isRecording) {
      addLog('Clipboard paste is disabled during recording. Use the text field to record text.');
      return;
    }
    if (!macroRecorder.isPlaying) request(selectedDeviceId,{type:'text', text}).catch(() => {});
  };

  // Tab number calculation for modal
  const targetTabNumber = detectedUsbDevice
    ? devices.findIndex((d) => d.id === detectedUsbDevice.id) !== -1
      ? devices.findIndex((d) => d.id === detectedUsbDevice.id) + 1
      : devices.length + 1
    : devices.length + 1;

  return (
    <main className="relative flex h-screen w-screen bg-[#04060c] overflow-hidden text-slate-100 font-sans select-none">
      {/* Lightweight, GPU-friendly Cursor Trail */}
      <CursorTrail />

      {/* Pop-up: Connect New USB Device Modal */}
      <NewUsbDeviceModal
        isOpen={newUsbModalOpen}
        device={detectedUsbDevice}
        targetTabNumber={targetTabNumber}
        onConfirm={handleConfirmNewUsbLink}
        onCancel={handleCancelNewUsbLink}
      />

      {/* Static 3D Ambient Mesh Glow (Zero CPU/Compositor Load) */}
      <div
        className="absolute inset-0 pointer-events-none z-0"
        style={{
          background:
            'radial-gradient(circle 800px at 25% 15%, rgba(99, 102, 241, 0.12) 0%, transparent 70%), radial-gradient(circle 700px at 80% 85%, rgba(168, 85, 247, 0.08) 0%, transparent 70%)',
        }}
      >
        <div
          className="absolute inset-0 opacity-[0.03]"
          style={{
            backgroundImage:
              'linear-gradient(rgba(255, 255, 255, 0.1) 1px, transparent 1px), linear-gradient(90deg, rgba(255, 255, 255, 0.1) 1px, transparent 1px)',
            backgroundSize: '48px 48px',
          }}
        />
      </div>

      {/* Left Frosted Glass Sidebar */}
      <aside className="w-[360px] flex-shrink-0 ultra-glass p-5 flex flex-col gap-4 [&>*]:shrink-0 overflow-y-auto z-10 border-r border-white/10">
        {/* Brand Header */}
        <div className="flex items-center gap-3.5 pb-3 border-b border-white/10">
          <div className="relative w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-500 via-purple-500 to-pink-500 flex items-center justify-center shadow-[0_0_20px_rgba(99,102,241,0.35)]">
            <Cast className="w-5 h-5 text-white drop-shadow-md" />
            <div className="absolute inset-0 rounded-2xl bg-white/20 blur-[2px] pointer-events-none" />
          </div>
          <div className="flex flex-col">
            <h1 className="text-base font-extrabold tracking-tight text-white flex items-center gap-2">
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-white via-indigo-100 to-indigo-300">
                Aether Mirror
              </span>
              <span className="px-1.5 py-0.5 text-[9px] font-mono font-bold bg-indigo-500/20 text-indigo-300 rounded border border-indigo-500/30">
                PRO 60 FPS
              </span>
            </h1>
            <p className="text-[11px] text-slate-400 font-medium">
              Secure Mode · USB &amp; Wi-Fi
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={lock} title="Stop all streams and lock the workspace"
            className="flex items-center justify-center gap-1.5 rounded-xl border border-emerald-400/20 bg-emerald-400/10 py-2 px-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-400/20">
            <ShieldCheck size={15}/> Lock for privacy
          </button>
          <div className="flex gap-1">
            <button
              type="button"
              disabled={!selectedDeviceId}
              onClick={() => {
                if (!selectedDeviceId) return;
                void fetchMcpToken(selectedDeviceId, false).then(({ token }) =>
                  navigator.clipboard.writeText(token).then(() => {
                    setMcpCopied(true);
                    setTimeout(() => setMcpCopied(false), 2000);
                  })
                ).catch(() => {});
              }}
              title="Copy rotating per-device MCP token (10m TTL)"
              className="flex-1 flex items-center justify-center gap-1.5 rounded-xl border border-cyan-400/20 bg-cyan-400/10 py-2 px-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-400/20 disabled:opacity-40"
            >
              <KeyRound size={14}/> {mcpCopied ? 'Copied!' : 'MCP Token'}
            </button>
            <button
              type="button"
              disabled={!selectedDeviceId}
              onClick={() => {
                if (!selectedDeviceId) return;
                void fetchMcpToken(selectedDeviceId, true).then(({ token }) =>
                  navigator.clipboard.writeText(token).then(() => {
                    setMcpCopied(true);
                    setTimeout(() => setMcpCopied(false), 2000);
                  })
                ).catch(() => {});
              }}
              title="Reset & rotate MCP token for this device"
              className="flex items-center justify-center rounded-xl border border-amber-400/20 bg-amber-400/10 px-2.5 text-amber-200 hover:bg-amber-400/20 disabled:opacity-40"
            >
              <RotateCcw size={14}/>
            </button>
          </div>
        </div>
        {storageError && <p role="alert" className="text-xs text-amber-200">Changes couldn’t be saved. Export your macro before locking.</p>}

        {/* Device Manager Glass Card with Mode Switcher, Dropdown and Refresh */}
        <DeviceManager
          connectionMode={connectionMode}
          onConnectionModeChange={(mode) => {
            setConnectionMode(mode);
            if (mode !== 'all') {
              const match = devices.find((d) => (mode === 'wireless' ? !!d.isWireless : !d.isWireless));
              if (match) setSelectedDeviceId(match.id);
            }
          }}
          devices={devices}
          selectedDeviceId={selectedDeviceId}
          streamingDeviceIds={streamingDeviceIds}
          onSelectDevice={handleSelectDeviceFromDropdown}
          onRefresh={handleManualRefresh}
          isScanning={isScanning}
          isStreaming={isStreaming}
          nativeTouch={nativeTouch[selectedDeviceId] ?? true}
          onNativeTouchChange={enabled => setNativeTouch(prev => ({...prev,[selectedDeviceId]:enabled}))}
          appCheck={appCheck?.id === selectedDeviceId ? appCheck.message : null}
          onCheckApp={async () => {
            const id = selectedDeviceId;
            setAppCheck({id, message:'Checking current app…'});
            try {
              const ctx = await request(id, {type:'context'});
              setAppCheck({id, message:ctx?.locked ? 'Unlock your phone first.' :
                ctx?.packageName || 'Open an app on your phone and try again.'});
            } catch {
              setAppCheck({id, message:'Check the phone connection and try again.'});
            }
          }}
          onStartStream={() => startStream()}
          onStopStream={() => stopStream()}
          rootAllowlist={rootAllowlists[selectedDeviceId] || []}
          onUpdateRootAllowlist={(packages) => {
            if (!wsRef.current || !selectedDeviceId) return;
            wsRef.current.send(JSON.stringify({
              type: 'set-root-allowlist',
              deviceId: selectedDeviceId,
              packages,
            }));
          }}
          onOpenWifiPairing={() => {
            setWifiPairingOpen(true);
            if (wsRef.current?.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({ type: 'create-wifi-pairing' }));
            }
          }}
        />
        <WifiPairingModal
          open={wifiPairingOpen}
          pairing={wifiPairingInfo}
          onClose={() => setWifiPairingOpen(false)}
          onRegenerate={() => {
            if (wsRef.current?.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({ type: 'create-wifi-pairing' }));
            }
          }}
        />
        {showModePicker && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
            <div className="ultra-glass-card rounded-2xl border border-indigo-500/35 w-full max-w-md p-6 flex flex-col gap-4">
              <div>
                <h2 className="text-base font-bold text-white">Choose Connection Mode</h2>
                <p className="text-xs text-slate-400 mt-1">
                  Select how you want to mirror and control your Android device. You can switch anytime from the sidebar dropdown.
                </p>
              </div>
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setConnectionMode('all');
                    setShowModePicker(false);
                  }}
                  className="flex items-center justify-between p-4 rounded-xl bg-gradient-to-r from-indigo-500/20 to-cyan-500/20 hover:from-indigo-500/30 hover:to-cyan-500/30 border border-cyan-400/40 text-white transition-all"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex items-center gap-1 text-cyan-300">
                      <Usb className="w-5 h-5" />
                      <Wifi className="w-5 h-5" />
                    </div>
                    <div className="text-left">
                      <div className="text-xs font-bold">All (Wired + Wireless)</div>
                      <div className="text-[10px] text-slate-300">Connect USB and Wi-Fi phones simultaneously</div>
                    </div>
                  </div>
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-200 border border-cyan-400/30">Recommended</span>
                </button>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setConnectionMode('wired');
                      setShowModePicker(false);
                    }}
                    className="flex flex-col items-center gap-2 p-4 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/40 text-indigo-100 transition-all"
                  >
                    <Usb className="w-6 h-6 text-indigo-300" />
                    <span className="text-xs font-bold">Wired (USB)</span>
                    <span className="text-[10px] text-slate-400 text-center">ADB · Start/Stop Mirror · Root &amp; MCP</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConnectionMode('wireless');
                      setShowModePicker(false);
                      setWifiPairingOpen(true);
                      if (wsRef.current?.readyState === WebSocket.OPEN) {
                        wsRef.current.send(JSON.stringify({ type: 'create-wifi-pairing' }));
                      }
                    }}
                    className="flex flex-col items-center gap-2 p-4 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-100 transition-all"
                  >
                    <Wifi className="w-6 h-6 text-cyan-300" />
                    <span className="text-xs font-bold">Wireless (Wi-Fi)</span>
                    <span className="text-[10px] text-slate-400 text-center">QR Pairing · No Developer Options</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <MacroEditor
          deviceId={selectedDeviceId}
          onRetry={() => macroRecorder.playWorkflow(true)}
          onAddAppStep={type => {
            const packageName = prompt('Android package name', activePackage)?.trim();
            if (packageName) macroRecorder.append({type, packageName});
          }}
          ready={isStreaming && !macroRecorder.pending}
          targetDeviceName={activeDevice ? `${activeDevice.model || activeDevice.product || activeDevice.id}` : undefined}
          isRecording={macroRecorder.isRecording}
          isPlaying={macroRecorder.isPlaying}
          steps={macroRecorder.steps}
          currentStepIndex={macroRecorder.currentStepIndex}
          speedMultiplier={macroRecorder.speedMultiplier}
          loopCount={macroRecorder.loopCount}
          errorPolicy={macroRecorder.errorPolicy}
          failedStepId={macroRecorder.failedStepId}
          lastErrorMessage={macroRecorder.lastErrorMessage}
          isInspectMode={isInspectMode}
          hasMultipleDevices={devices.length > 1}
          syncAllMacroDevices={macroRecorder.syncAllMacroDevices}
          isRecordingClip={isRecordingClip}
          aiCountdown={macroRecorder.aiCountdown}
          dynamicSessionGoal={macroRecorder.dynamicSessionGoal}
          onCancelAiCountdown={macroRecorder.cancelAiCountdown}
          onRunAiWorkflowNow={macroRecorder.runAiWorkflowNow}
          onPlay={() => macroRecorder.playWorkflow()}
          onStopPlayback={macroRecorder.stopPlayback}
          onSetSpeed={macroRecorder.setSpeedMultiplier}
          onSetLoop={macroRecorder.setLoopCount}
          onSetErrorPolicy={macroRecorder.setErrorPolicy}
          onAddVisionTrigger={macroRecorder.addVisionTriggerStep}
          onAddConditionStep={macroRecorder.addConditionStep}
          onAddVisualDiffStep={handleAddVisualDiffStep}
          onToggleInspectMode={() => setIsInspectMode((prev) => !prev)}
          onToggleSyncAllMacroDevices={() => macroRecorder.setSyncAllMacroDevices((prev) => !prev)}
          onCaptureInstantClip={handleCaptureInstantClip}
          onDeleteStep={macroRecorder.deleteStep}
          onClearSteps={macroRecorder.clearSteps}
          onImportSteps={macroRecorder.importSteps}
        />
      </aside>

      {/* Main Viewport: Multi-Device Numbered Tabs & Parallel Stages */}
      <section className="flex-1 flex flex-col items-center justify-between p-4 relative overflow-visible z-10">
        {/* Feature #4: Multi-Device Numbered Tabs with Side-by-Side Split View toggle */}
        <DeviceTabBar
          devices={devices}
          activeDeviceId={selectedDeviceId}
          streamingDeviceIds={streamingDeviceIds}
          syncAll={syncAll}
          viewMode={viewMode}
          isAudioToPc={audio.isAudioToPc}
          audioLevel={audio.audioLevel}
          isPipActive={pip.isPipActive}
          isPipSupported={pip.isPipSupported}
          latencyMs={abr.latencyMs}
          qualityTier={abr.currentTier}
          onSelectTab={handleSelectTab}
          onToggleSync={handleToggleSync}
          onToggleViewMode={() => setViewMode((prev) => (prev === 'tabs' ? 'split' : 'tabs'))}
          onToggleAudio={isStreaming ? audio.toggleAudioDestination : undefined}
          onOpenPip={pip.openPip}
        />

        {/* Parallel Device Display Stages */}
        <div className="flex-1 flex items-center justify-center w-full overflow-y-auto no-scrollbar">
          {devices.length === 0 ? (
            <div className="text-center text-slate-500 text-xs">
              {connectionMode === 'all'
                ? 'Connect a USB device or click Pair QR for Wi-Fi / Hotspot.'
                : connectionMode === 'wireless'
                  ? 'Click Pair QR to connect a phone over Wi-Fi / Hotspot.'
                  : 'Connect a device via USB to start mirroring.'}
            </div>
          ) : viewMode === 'split' ? (
            // Side-by-Side (2 Active at a time in parallel)
            <div className="flex items-center justify-center gap-6 flex-wrap w-full animate-in fade-in duration-200">
              {devices.map((device, idx) => {
                const isSelected = device.id === selectedDeviceId;
                return (
                  <div
                    key={device.id}
                    onClick={() => setSelectedDeviceId(device.id)}
                    className={`transition-all duration-200 cursor-pointer ${
                      isSelected
                        ? 'ring-2 ring-indigo-500/60 rounded-[3.8rem] shadow-[0_0_40px_rgba(99,102,241,0.3)]'
                        : 'opacity-85 hover:opacity-100'
                    }`}
                  >
                    <ScreenViewer
                      onRegisterCanvas={handleRegisterCanvas}
                      activeDeviceId={device.id}
                      deviceName={`Tab #${idx + 1}: ${device.model || device.product || device.id}`}
                      isCompact={true}
                      isStreaming={streamingDeviceIds.has(device.id)}
                      meta={deviceMetas[device.id] || null}
                      isGameActive={isSelected && isGameActive}
                      activePackage={activePackage}
                      isInspectMode={isSelected && isInspectMode}
                      hasMultipleDevices={devices.length > 1}
                      externalRipple={isSelected ? activeRipple : null}
                      onInspectCoordinate={handleInspectCoordinate}
                      onTap={(x, y, rx, ry) => handleTapForDevice(device.id, x, y, rx, ry)}
                      onSwipe={(x1, y1, x2, y2, d, nx1, ny1, nx2, ny2) =>
                        handleSwipeForDevice(device.id, x1, y1, x2, y2, d, nx1, ny1, nx2, ny2)
                      }
                      onSendKey={(code) => macroRecorder.input(device.id,{type:'key',keyCode:code})}
                      onSendText={(text) => macroRecorder.input(device.id,{type:'text',text})}
                      onCloseGamepad={handleCloseGamepad}
                      onNotifyLog={addLog}
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            // Single Tab View (Maintains all canvases mounted in parallel, instant 0ms tab switching)
            <div className="relative w-full flex items-center justify-center">
              {devices.map((device, idx) => {
                const isSelected = device.id === selectedDeviceId;
                return (
                  <div
                    key={device.id}
                    className={`w-full flex items-center justify-center transition-opacity duration-150 ${
                      isSelected ? 'block opacity-100' : 'hidden opacity-0 absolute pointer-events-none'
                    }`}
                  >
                    <ScreenViewer
                      onRegisterCanvas={handleRegisterCanvas}
                      activeDeviceId={device.id}
                      deviceName={`Tab #${idx + 1}: ${device.model || device.product || device.id}`}
                      isCompact={false}
                      isStreaming={streamingDeviceIds.has(device.id)}
                      meta={deviceMetas[device.id] || null}
                      isGameActive={isSelected && isGameActive}
                      activePackage={activePackage}
                      isInspectMode={isSelected && isInspectMode}
                      hasMultipleDevices={devices.length > 1}
                      externalRipple={isSelected ? activeRipple : null}
                      onInspectCoordinate={handleInspectCoordinate}
                      onTap={(x, y, rx, ry) => handleTapForDevice(device.id, x, y, rx, ry)}
                      onSwipe={(x1, y1, x2, y2, d, nx1, ny1, nx2, ny2) =>
                        handleSwipeForDevice(device.id, x1, y1, x2, y2, d, nx1, ny1, nx2, ny2)
                      }
                      onSendKey={sendKey}
                      onSendText={sendText}
                      onCloseGamepad={handleCloseGamepad}
                      onNotifyLog={addLog}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Bottom Status Pill & Engineering Watermark */}
        <div className="mt-2 flex flex-col items-center gap-1.5 z-10 select-none">
          <div className="flex items-center gap-3 text-[11px] text-slate-400 ultra-glass px-4 py-1.5 rounded-full border border-white/5 shadow-sm">
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
              <span>Parallel Hardware Decoders Active</span>
            </span>
            <span className="text-slate-600">•</span>
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-cyan-400" />
              <span>Instantaneous 0ms Tab Switching</span>
            </span>
            {devices.length > 1 && (
              <>
                <span className="text-slate-600">•</span>
                <span className="flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  <span>Side-by-Side Dual Mirror Available</span>
                </span>
              </>
            )}
          </div>

          {/* Proprietary Engineering Watermark */}
          <div className="text-[10px] tracking-wider uppercase font-mono text-slate-400/80 flex items-center gap-1.5">
            <span>This tool is engineered by</span>
            <span className="font-bold text-transparent bg-clip-text bg-gradient-to-r from-indigo-300 via-cyan-300 to-purple-300 tracking-normal px-1.5 py-0.5 rounded bg-white/5 border border-white/10 shadow-sm">
              Prajith-Jayachandran
            </span>
          </div>
        </div>
      </section>

      {/* Right Frosted Glass Sidebar */}
      <aside className="w-[360px] flex-shrink-0 ultra-glass p-5 flex flex-col gap-4 [&>*]:shrink-0 overflow-y-auto z-10 border-l border-white/10">
        {/* Hardware & Navigation Controls with Clipboard & Gamepad toggles */}
        <ControlsSidebar
          isStreaming={isStreaming}
          isGameActive={isGameActive}
          hardwareMockState={hardwareMockState}
          onSendKey={sendKey}
          onSendText={sendText}
          onClipboardPaste={handleClipboardPaste}
          onToggleGamepad={handleToggleGamepad}
          onSetBatteryMock={handleSetBatteryMock}
          onResetBatteryMock={handleResetBatteryMock}
          onSetAirplaneMode={handleSetAirplaneMode}
        />

        <DiagnosticsPanel fps={currentFps} meta={activeMeta} isStreaming={isStreaming} />
      </aside>
    </main>
  );
}

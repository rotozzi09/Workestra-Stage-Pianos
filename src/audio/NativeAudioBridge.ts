import {
  AudioEngineMode,
  AudioMidiSettings,
  ContinuousPadsModuleState,
  DrumPadsModuleState,
  MasterProgramState,
  OrganModuleState,
  PianoModuleState,
  StringsModuleState,
  SynthModuleState,
  TimbreItem,
} from '../types/workstation';

export type NativeTransportKind = 'none' | 'tauri' | 'electron' | 'websocket';

export type NativeModuleSlot =
  | 'pianoA'
  | 'pianoB'
  | 'organA'
  | 'organB'
  | 'synth'
  | 'synthA'
  | 'synthB'
  | 'synthC'
  | 'strings'
  | 'pads'
  | 'drums';

export interface NativeAudioDeviceInfo {
  id: string;
  name: string;
  driver: string; // e.g. 'ASIO' | 'CoreAudio' | 'WASAPI' | 'ALSA'
}

export interface SimdCapabilitiesInfo {
  arch: string;
  simdIsa: string;
  simdWidthBits: number;
  cpuThreads: number;
  osAudioDriver: string;
}

export interface SimdReverbIrResponse {
  sampleRate: number;
  length: number;
  leftBase64: string;
  rightBase64: string;
  elapsedMs: number;
  simdIsa: string;
}

export interface NpnoStrokeDecodeJob {
  strokeIndex: number;
  channels: number;
  frames: number;
  blocks: number;
  seeds0: [number, number, number, number];
  seeds1: [number, number, number, number];
  loopLenFrames: number;
  decayRaw: number;
  audioBase64: string;
}

export interface NpnoStrokeDecodeResult {
  strokeIndex: number;
  channels: number;
  frames: number;
  leftBase64: string;
  rightBase64?: string;
  decayDbPerSec?: number;
}

export interface SimdBenchmarkResult {
  simdIsa: string;
  simdWidthBits: number;
  cpuThreads: number;
  polyphonyVoices: number;
  framesProcessed: number;
  elapsedMs: number;
  throughputMsamplesSec: number;
}

export interface NativeBridgeStatus {
  connected: boolean;
  connecting: boolean;
  transport: NativeTransportKind;
  detectedRuntime: 'tauri' | 'electron' | 'browser';
  backendEngine: string;
  driverName: string;
  sampleRate: number;
  bufferFrames: number;
  activeVoices: number;
  loadedTimbres: string[];
  nativeDevices: NativeAudioDeviceInfo[];
  meters: Record<string, number>;
  simd?: SimdCapabilitiesInfo;
  lastError?: string;
}

export type NativeAudioCommand =
  | { type: 'hello'; protocolVersion: 1; sampleRate: number; bufferFrames: number; deviceId: string }
  | { type: 'noteOn'; module: NativeModuleSlot; midi: number; velocity: number; midiChannel: number }
  | { type: 'noteOff'; module: NativeModuleSlot; midi: number; fromSustain?: boolean }
  | { type: 'sustain'; down: boolean }
  | { type: 'pitchBend'; semitones: number }
  | { type: 'modWheel'; value: number }
  | { type: 'panic' }
  | {
      type: 'loadTimbre';
      timbreId: string;
      name: string;
      format: TimbreItem['format'];
      folderId: TimbreItem['folderId'];
      presetIndex: number;
      bank?: number;
      program?: number;
      binaryBase64?: string;
    }
  | { type: 'selectPreset'; timbreId: string; presetIndex: number; bank?: number; program?: number }
  | { type: 'unloadTimbre'; timbreId: string }
  | { type: 'startPad'; key: string; timbreId: string; addFifth: boolean; addOctave: boolean; level?: number; cutoff?: number }
  | { type: 'stopPad' }
  | {
      type: 'triggerDrumPad';
      padId: number;
      timbreId?: string;
      velocity: number;
      level: number;
      pitch: number;
      pan: number;
      loop: boolean;
      loopTempo: number;
    }
  | { type: 'stopDrumLoops' }
  | {
      type: 'configureAudio';
      sampleRate: number;
      bufferFrames: number;
      deviceId: string;
      masterVolume: number;
      reverbMix: number;
      reverbDecay: number;
      reverbType: AudioMidiSettings['reverbType'];
      compressorEnabled: boolean;
      masterEqEnabled: boolean;
      masterEqBands: [number, number, number, number, number, number, number, number];
    }
  | {
      type: 'syncState';
      piano: PianoModuleState;
      synth: SynthModuleState;
      organ: OrganModuleState;
      strings: StringsModuleState;
      pads: ContinuousPadsModuleState;
      drums: DrumPadsModuleState;
      master: MasterProgramState;
    };

export type NativeTelemetryEvent =
  | {
      type: 'status';
      backendEngine?: string;
      driverName?: string;
      sampleRate?: number;
      bufferFrames?: number;
      activeVoices?: number;
      loadedTimbres?: string[];
      nativeDevices?: NativeAudioDeviceInfo[];
    }
  | {
      type: 'meters';
      meters: Record<string, number>;
      activeVoices?: number;
    }
  | {
      type: 'error';
      message: string;
    };

export interface NativeMidiPortInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: string;
  connection: string;
}

export interface NativeMidiMessageEvent {
  portId: string;
  portName: string;
  bytes: number[];
}

interface ElectronBridgeApi {
  sendAudioCommand?: (cmd: NativeAudioCommand) => void | Promise<void>;
  onAudioTelemetry?: (cb: (ev: NativeTelemetryEvent) => void) => () => void;
  getAudioStatus?: () => Promise<Partial<NativeBridgeStatus> & { available?: boolean }>;
}

interface TauriInternalsApi {
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

interface DesktopWindowGlobals extends Window {
  workestraDesktop?: ElectronBridgeApi;
  __TAURI_INTERNALS__?: TauriInternalsApi;
  __TAURI__?: {
    tauri?: TauriInternalsApi;
    core?: TauriInternalsApi;
    event?: {
      listen?: <T = NativeTelemetryEvent>(
        event: string,
        cb: (ev: { payload: T }) => void
      ) => Promise<() => void>;
    };
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  return bytesToBase64(new Uint8Array(buffer));
}

function base64ToFloat32Array(b64: string): Float32Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Float32Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 4));
}

export class NativeAudioBridge {
  private status: NativeBridgeStatus = {
    connected: false,
    connecting: false,
    transport: 'none',
    detectedRuntime: 'browser',
    backendEngine: 'WebAudio / SpessaSynth (Fallback)',
    driverName: 'Browser AudioContext',
    sampleRate: 48000,
    bufferFrames: 128,
    activeVoices: 0,
    loadedTimbres: [],
    nativeDevices: [],
    meters: {},
  };

  private ws: WebSocket | null = null;
  private electronUnsub: (() => void) | null = null;
  private tauriMidiMsgUnsub: (() => void) | null = null;
  private tauriMidiDevUnsub: (() => void) | null = null;
  private listeners = new Set<(status: NativeBridgeStatus) => void>();
  private uploadedTimbres = new Set<string>();
  private uploadingTimbres = new Set<string>();
  private lastStateJson = '';
  private lastAudioCfgJson = '';
  private lastAutoAttemptMs = 0;
  private tauriHandshakeDone = false;

  constructor() {
    this.status.detectedRuntime = this.detectDesktopRuntime();
    if (this.status.detectedRuntime === 'tauri') {
      this.status.backendEngine = 'CoreAudio / WASAPI + Rust SIMD DSP';
      this.status.driverName = 'Desktop Native Audio';
    }
  }

  public detectDesktopRuntime(): 'tauri' | 'electron' | 'browser' {
    if (typeof window === 'undefined') return 'browser';
    const w = window as DesktopWindowGlobals;
    if (w.__TAURI__?.tauri?.invoke || w.__TAURI_INTERNALS__?.invoke || w.__TAURI__?.core?.invoke) {
      return 'tauri';
    }
    if (w.workestraDesktop?.sendAudioCommand) return 'electron';
    return 'browser';
  }

  private getTauriInvoke(): TauriInternalsApi['invoke'] | undefined {
    if (typeof window === 'undefined') return undefined;
    const w = window as DesktopWindowGlobals;
    return w.__TAURI__?.tauri?.invoke || w.__TAURI_INTERNALS__?.invoke || w.__TAURI__?.core?.invoke;
  }

  public isTauriRuntime(): boolean {
    return this.detectDesktopRuntime() === 'tauri' && Boolean(this.getTauriInvoke());
  }

  public uint8ArrayToBase64(bytes: Uint8Array): string {
    return bytesToBase64(bytes);
  }

  public decodeBase64ToFloat32(b64: string): Float32Array {
    return base64ToFloat32Array(b64);
  }

  public getStatus(): NativeBridgeStatus {
    return this.status;
  }

  public subscribe(cb: (status: NativeBridgeStatus) => void): () => void {
    this.listeners.add(cb);
    cb(this.status);
    return () => this.listeners.delete(cb);
  }

  private emitStatus(patch: Partial<NativeBridgeStatus>) {
    this.status = {
      ...this.status,
      ...patch,
      detectedRuntime: this.detectDesktopRuntime(),
    };
    for (const cb of this.listeners) cb(this.status);
  }

  public isActive(engineMode: AudioEngineMode = 'auto'): boolean {
    if (engineMode === 'web') return false;
    return this.status.connected && this.status.transport !== 'none';
  }

  public isWebForbidden(engineMode: AudioEngineMode = 'auto'): boolean {
    if (engineMode === 'web') return false;
    if (engineMode === 'native-desktop') return true;
    if (this.isActive(engineMode)) return true;
    // In Tauri 'auto' mode, CoreAudio/WASAPI WebAudio + Rust SIMD DSP is the primary engine;
    // never freeze AudioContext, SpessaSynth (.sf2) or Nord (.npno) loading while probing Tauri IPC.
    return this.detectDesktopRuntime() === 'electron' && this.status.connecting;
  }

  /**
   * Automatically initializes IPC when packaged inside Tauri/Electron or when 'native-desktop' mode is selected.
   * For plain browser 'auto' preview mode, avoids noisy WebSocket attempts unless explicitly requested.
   */
  public maybeAutoConnect(settings?: AudioMidiSettings) {
    const mode = settings?.engineMode ?? 'auto';
    if (mode === 'web') {
      if (this.status.connected) this.disconnect();
      return;
    }

    const runtime = this.detectDesktopRuntime();
    if (runtime === 'tauri' && mode === 'auto') {
      if (this.tauriHandshakeDone || this.status.connecting) return;
      this.tauriHandshakeDone = true;
      void this.connect(settings);
      return;
    }

    const shouldAttempt = runtime !== 'browser' || mode === 'native-desktop';
    if (!shouldAttempt || this.status.connected || this.status.connecting) {
      return;
    }

    const nowMs = Date.now();
    if (nowMs - this.lastAutoAttemptMs < 5000) {
      return;
    }
    this.lastAutoAttemptMs = nowMs;
    void this.connect(settings);
  }

  public async connect(settings?: AudioMidiSettings): Promise<{ ok: boolean; error?: string }> {
    const runtime = this.detectDesktopRuntime();
    const sampleRate = settings?.nativeSampleRate ?? 48000;
    const bufferFrames = settings?.nativeBufferFrames ?? 128;
    const deviceId = settings?.selectedNativeDeviceId || 'default';

    this.emitStatus({
      connecting: true,
      lastError: undefined,
      sampleRate,
      bufferFrames,
    });

    // 1. Electron Preload IPC
    if (runtime === 'electron') {
      const api = (window as DesktopWindowGlobals).workestraDesktop;
      if (api?.sendAudioCommand) {
        try {
          const initial = api.getAudioStatus ? await api.getAudioStatus() : {};
          if (initial.available === false && settings?.engineMode !== 'native-desktop') {
            this.emitStatus({
              connected: false,
              connecting: false,
              transport: 'none',
              backendEngine: initial.backendEngine || 'CoreAudio / WASAPI Direto (Electron)',
              driverName: initial.driverName || 'Chromium Low-Latency Audio',
              sampleRate: initial.sampleRate || sampleRate,
              bufferFrames: initial.bufferFrames || bufferFrames,
              nativeDevices: initial.nativeDevices || [],
              lastError: undefined,
            });
            return { ok: false, error: initial.backendEngine };
          }
          if (this.electronUnsub) this.electronUnsub();
          if (api.onAudioTelemetry) {
            this.electronUnsub = api.onAudioTelemetry((ev) => this.handleTelemetry(ev));
          }
          this.emitStatus({
            connected: initial.available !== false,
            connecting: false,
            transport: initial.available !== false ? 'electron' : 'none',
            backendEngine: initial.backendEngine || 'FluidSynth + Nord Native (Electron)',
            driverName: initial.driverName || 'ASIO / CoreAudio',
            sampleRate: initial.sampleRate || sampleRate,
            bufferFrames: initial.bufferFrames || bufferFrames,
            nativeDevices: initial.nativeDevices || [],
            lastError:
              initial.available === false
                ? 'FluidSynth não encontrado no PATH; instale via Homebrew/Chocolatey ou mude Modo de Execução para Auto.'
                : undefined,
          });
          if (initial.available === false) {
            return { ok: false, error: 'FluidSynth não encontrado no sistema.' };
          }
          this.sendCommand({
            type: 'hello',
            protocolVersion: 1,
            sampleRate,
            bufferFrames,
            deviceId,
          });
          return { ok: true };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Falha na ponte IPC Electron';
          this.emitStatus({ connected: false, connecting: false, transport: 'none', lastError: msg });
          return { ok: false, error: msg };
        }
      }
    }

    // 2. Tauri Invoke / Events IPC
    if (runtime === 'tauri') {
      const w = window as DesktopWindowGlobals;
      const invoke = this.getTauriInvoke();
      if (invoke) {
        try {
          interface TauriCmdAck {
            available?: boolean;
            backendEngine?: string;
            driverName?: string;
            sampleRate?: number;
            bufferFrames?: number;
            simd?: SimdCapabilitiesInfo;
          }

          const ack = await invoke<TauriCmdAck>('native_audio_cmd', {
            payload: {
              type: 'hello',
              protocolVersion: 1,
              sampleRate,
              bufferFrames,
              deviceId,
            } satisfies NativeAudioCommand,
          });

          this.tauriHandshakeDone = true;
          if (ack?.available !== true) {
            this.emitStatus({
              connected: false,
              connecting: false,
              transport: 'none',
              backendEngine: ack?.backendEngine || 'Tauri CoreAudio / WASAPI + Rust SIMD DSP',
              driverName: ack?.driverName || 'CoreAudio / WASAPI',
              sampleRate: ack?.sampleRate || sampleRate,
              bufferFrames: ack?.bufferFrames || bufferFrames,
              simd: ack?.simd,
              lastError:
                settings?.engineMode === 'native-desktop'
                  ? 'Motor nativo exclusivo indisponível no Tauri; selecione Auto ou Motor Web.'
                  : undefined,
            });
            return { ok: false, error: ack?.backendEngine };
          }

          if (w.__TAURI__?.event?.listen) {
            const unlisten = await w.__TAURI__.event.listen('native-audio-telemetry', (ev) => {
              this.handleTelemetry(ev.payload);
            });
            this.electronUnsub = unlisten;
          }

          this.emitStatus({
            connected: true,
            connecting: false,
            transport: 'tauri',
            backendEngine: ack?.backendEngine || 'FluidSynth + Nord Native (Tauri Rust)',
            driverName: ack?.driverName || 'ASIO / CoreAudio / WASAPI',
            sampleRate: ack?.sampleRate || sampleRate,
            bufferFrames: ack?.bufferFrames || bufferFrames,
            simd: ack?.simd,
          });
          return { ok: true };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Falha ao invocar backend Tauri';
          this.emitStatus({ connected: false, connecting: false, transport: 'none', lastError: msg });
          return { ok: false, error: msg };
        }
      }
    }

    // 3. Local Native Daemon via WebSocket (ws://127.0.0.1:48910)
    const wsUrl = (settings?.nativeWsUrl || 'ws://127.0.0.1:48910').trim();
    if (!/^wss?:\/\//i.test(wsUrl)) {
      const err = 'URL WebSocket inválida. Use ex.: ws://127.0.0.1:48910';
      this.emitStatus({ connected: false, connecting: false, transport: 'none', lastError: err });
      return { ok: false, error: err };
    }

    return new Promise((resolve) => {
      try {
        if (this.ws) {
          try {
            this.ws.close();
          } catch {
            // ignore
          }
          this.ws = null;
        }

        const socket = new WebSocket(wsUrl);
        let settled = false;

        const timeoutId = window.setTimeout(() => {
          if (!settled) {
            settled = true;
            try {
              socket.close();
            } catch {
              // ignore
            }
            const err = `Nenhum serviço FluidSynth/Nord local respondeu em ${wsUrl}.`;
            this.emitStatus({
              connected: false,
              connecting: false,
              transport: 'none',
              backendEngine:
                settings?.engineMode === 'native-desktop'
                  ? 'Nativo Desconectado (Web Desativado)'
                  : 'WebAudio / SpessaSynth (Fallback)',
              driverName:
                settings?.engineMode === 'native-desktop' ? 'Aguardando Ponte Nativa' : 'Browser AudioContext',
              lastError: err,
            });
            resolve({ ok: false, error: err });
          }
        }, 2500);

        socket.onopen = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          this.ws = socket;
          this.emitStatus({
            connected: true,
            connecting: false,
            transport: 'websocket',
            backendEngine: 'FluidSynth + Nord Daemon (Local)',
            driverName: 'Native Local Audio',
            sampleRate,
            bufferFrames,
            lastError: undefined,
          });
          this.sendCommand({
            type: 'hello',
            protocolVersion: 1,
            sampleRate,
            bufferFrames,
            deviceId,
          });
          resolve({ ok: true });
        };

        socket.onmessage = (msgEv) => {
          if (typeof msgEv.data !== 'string') return;
          try {
            const parsed = JSON.parse(msgEv.data) as NativeTelemetryEvent;
            this.handleTelemetry(parsed);
          } catch {
            // ignore malformed message
          }
        };

        socket.onerror = () => {
          if (!settled) {
            settled = true;
            window.clearTimeout(timeoutId);
            const err = `Não foi possível conectar ao daemon local em ${wsUrl}.`;
            this.emitStatus({
              connected: false,
              connecting: false,
              transport: 'none',
              backendEngine:
                settings?.engineMode === 'native-desktop'
                  ? 'Nativo Desconectado (Web Desativado)'
                  : 'WebAudio / SpessaSynth (Fallback)',
              driverName:
                settings?.engineMode === 'native-desktop' ? 'Aguardando Ponte Nativa' : 'Browser AudioContext',
              lastError: err,
            });
            resolve({ ok: false, error: err });
          }
        };

        socket.onclose = () => {
          if (this.ws === socket) {
            this.ws = null;
            this.uploadedTimbres.clear();
            this.emitStatus({
              connected: false,
              connecting: false,
              transport: 'none',
              backendEngine:
                settings?.engineMode === 'native-desktop'
                  ? 'Nativo Desconectado (Web Desativado)'
                  : 'WebAudio / SpessaSynth (Fallback)',
              driverName:
                settings?.engineMode === 'native-desktop' ? 'Aguardando Ponte Nativa' : 'Browser AudioContext',
              activeVoices: 0,
              meters: {},
            });
          }
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Erro ao abrir WebSocket local';
        this.emitStatus({ connected: false, connecting: false, transport: 'none', lastError: msg });
        resolve({ ok: false, error: msg });
      }
    });
  }

  public disconnect() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.electronUnsub) {
      try {
        this.electronUnsub();
      } catch {
        // ignore
      }
      this.electronUnsub = null;
    }
    this.uploadedTimbres.clear();
    this.lastStateJson = '';
    this.lastAudioCfgJson = '';
    this.emitStatus({
      connected: false,
      connecting: false,
      transport: 'none',
      backendEngine: 'WebAudio / SpessaSynth (Fallback)',
      driverName: 'Browser AudioContext',
      activeVoices: 0,
      meters: {},
    });
  }

  private handleTelemetry(ev: NativeTelemetryEvent) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'meters') {
      this.emitStatus({
        meters: ev.meters || {},
        activeVoices: ev.activeVoices ?? this.status.activeVoices,
      });
    } else if (ev.type === 'status') {
      this.emitStatus({
        backendEngine: ev.backendEngine ?? this.status.backendEngine,
        driverName: ev.driverName ?? this.status.driverName,
        sampleRate: ev.sampleRate ?? this.status.sampleRate,
        bufferFrames: ev.bufferFrames ?? this.status.bufferFrames,
        activeVoices: ev.activeVoices ?? this.status.activeVoices,
        loadedTimbres: ev.loadedTimbres ?? this.status.loadedTimbres,
        nativeDevices: ev.nativeDevices ?? this.status.nativeDevices,
      });
    } else if (ev.type === 'error') {
      this.emitStatus({ lastError: ev.message });
    }
  }

  public sendCommand(cmd: NativeAudioCommand) {
    if (!this.status.connected) return;

    if (this.status.transport === 'websocket' && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(cmd));
      return;
    }

    if (this.status.transport === 'electron') {
      const api = (window as DesktopWindowGlobals).workestraDesktop;
      void api?.sendAudioCommand?.(cmd);
      return;
    }

    if (this.status.transport === 'tauri') {
      const invoke = this.getTauriInvoke();
      void invoke?.('native_audio_cmd', { payload: cmd }).catch(() => {});
    }
  }

  public syncAudioConfiguration(settings: AudioMidiSettings) {
    if (!this.status.connected) return;
    const payload = {
      type: 'configureAudio' as const,
      sampleRate: settings.nativeSampleRate ?? 48000,
      bufferFrames: settings.nativeBufferFrames ?? 128,
      deviceId: settings.selectedNativeDeviceId || 'default',
      masterVolume: settings.masterVolume,
      reverbMix: settings.reverbMix,
      reverbDecay: settings.reverbDecay,
      reverbType: settings.reverbType,
      compressorEnabled: settings.compressorEnabled,
      masterEqEnabled: settings.masterEqEnabled ?? true,
      masterEqBands: (settings.masterEqBands ?? [0, 0, 0, 0, 0, 0, 0, 0]) as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ],
    };
    const sig = JSON.stringify(payload);
    if (sig !== this.lastAudioCfgJson) {
      this.lastAudioCfgJson = sig;
      this.sendCommand(payload);
    }
  }

  public syncModuleStates(params: {
    piano: PianoModuleState;
    synth: SynthModuleState;
    organ: OrganModuleState;
    strings: StringsModuleState;
    pads: ContinuousPadsModuleState;
    drums: DrumPadsModuleState;
    master: MasterProgramState;
  }) {
    if (!this.status.connected) return;
    const payload = {
      type: 'syncState' as const,
      ...params,
    };
    const sig = JSON.stringify(payload);
    if (sig !== this.lastStateJson) {
      this.lastStateJson = sig;
      this.sendCommand(payload);
    }
  }

  public async ensureTimbreTransferred(
    item: TimbreItem,
    loadBinary: (id: string) => Promise<ArrayBuffer | null>
  ): Promise<void> {
    if (!this.status.connected || !item.isUserImported) return;
    if (this.uploadedTimbres.has(item.id) || this.uploadingTimbres.has(item.id)) return;

    this.uploadingTimbres.add(item.id);
    try {
      const bin = await loadBinary(item.id);
      if (!bin) return;
      const presetIdx = item.selectedSf2PresetIndex ?? 0;
      const pInfo = item.sf2PresetInfos?.[presetIdx];
      this.sendCommand({
        type: 'loadTimbre',
        timbreId: item.id,
        name: item.name,
        format: item.format,
        folderId: item.folderId,
        presetIndex: presetIdx,
        bank: pInfo ? (pInfo.isDrum ? 128 : pInfo.bankMSB ?? 0) : 0,
        program: pInfo?.program ?? presetIdx,
        binaryBase64: arrayBufferToBase64(bin),
      });
      this.uploadedTimbres.add(item.id);
    } finally {
      this.uploadingTimbres.delete(item.id);
    }
  }

  public markTimbreUnloaded(id: string) {
    this.uploadedTimbres.delete(id);
    if (this.status.connected) {
      this.sendCommand({ type: 'unloadTimbre', timbreId: id });
    }
  }

  public async fetchSimdCapabilities(): Promise<SimdCapabilitiesInfo | null> {
    const invoke = this.getTauriInvoke();
    if (!invoke) return null;
    try {
      const caps = await invoke<SimdCapabilitiesInfo>('simd_get_capabilities');
      if (caps) {
        this.emitStatus({ simd: caps });
      }
      return caps ?? null;
    } catch {
      return null;
    }
  }

  public async generateReverbIrSimd(
    sampleRate: number,
    durationSec: number,
    decay: number,
    reverbType: string
  ): Promise<{ left: Float32Array; right: Float32Array; elapsedMs: number; simdIsa: string } | null> {
    const invoke = this.getTauriInvoke();
    if (!invoke) return null;
    try {
      const res = await invoke<SimdReverbIrResponse>('simd_generate_reverb_ir', {
        sampleRate: Math.round(sampleRate),
        durationSec,
        decay,
        reverbType,
      });
      if (!res?.leftBase64 || !res?.rightBase64) return null;
      return {
        left: base64ToFloat32Array(res.leftBase64),
        right: base64ToFloat32Array(res.rightBase64),
        elapsedMs: res.elapsedMs,
        simdIsa: res.simdIsa,
      };
    } catch {
      return null;
    }
  }

  public async decodeNpnoStrokesSimd(jobs: NpnoStrokeDecodeJob[]): Promise<NpnoStrokeDecodeResult[] | null> {
    const invoke = this.getTauriInvoke();
    if (!invoke || jobs.length === 0) return null;
    try {
      const res = await invoke<NpnoStrokeDecodeResult[]>('simd_decode_npno_strokes', { jobs });
      return Array.isArray(res) ? res : null;
    } catch {
      return null;
    }
  }

  public async runSimdBenchmark(): Promise<SimdBenchmarkResult | null> {
    const invoke = this.getTauriInvoke();
    if (!invoke) return null;
    try {
      return await invoke<SimdBenchmarkResult>('simd_run_benchmark');
    } catch {
      return null;
    }
  }

  public async startNativeMidiMonitor(
    onMessage: (ev: NativeMidiMessageEvent) => void,
    onDevicesChange: (ports: NativeMidiPortInfo[]) => void
  ): Promise<NativeMidiPortInfo[] | null> {
    const invoke = this.getTauriInvoke();
    const w = typeof window !== 'undefined' ? (window as DesktopWindowGlobals) : undefined;
    const listen = w?.__TAURI__?.event?.listen;
    if (!invoke || !listen) return null;

    try {
      if (this.tauriMidiMsgUnsub) {
        this.tauriMidiMsgUnsub();
        this.tauriMidiMsgUnsub = null;
      }
      if (this.tauriMidiDevUnsub) {
        this.tauriMidiDevUnsub();
        this.tauriMidiDevUnsub = null;
      }

      this.tauriMidiMsgUnsub = await listen<NativeMidiMessageEvent>('native-midi-message', (ev) => {
        if (ev?.payload) onMessage(ev.payload);
      });
      this.tauriMidiDevUnsub = await listen<NativeMidiPortInfo[]>('native-midi-devices', (ev) => {
        if (Array.isArray(ev?.payload)) onDevicesChange(ev.payload);
      });

      const ports = await invoke<NativeMidiPortInfo[]>('midi_start_monitor');
      return Array.isArray(ports) ? ports : [];
    } catch {
      return null;
    }
  }

  public async refreshNativeMidiPorts(): Promise<NativeMidiPortInfo[] | null> {
    const invoke = this.getTauriInvoke();
    if (!invoke) return null;
    try {
      const ports = await invoke<NativeMidiPortInfo[]>('midi_list_ports');
      return Array.isArray(ports) ? ports : [];
    } catch {
      return null;
    }
  }

  public async fetchTextViaTauri(
    url: string,
    headers?: Record<string, string>
  ): Promise<{ status: number; ok: boolean; body: string } | null> {
    const invoke = this.getTauriInvoke();
    if (!invoke) return null;
    try {
      return await invoke<{ status: number; ok: boolean; body: string }>('native_http_get', {
        url,
        headers,
      });
    } catch {
      return null;
    }
  }
}

export const nativeAudioBridge = new NativeAudioBridge();

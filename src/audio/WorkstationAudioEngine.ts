import { WorkletSynthesizer } from 'spessasynth_lib';
import {
  NativeBridgeStatus,
  NativeModuleSlot,
  NpnoStrokeDecodeJob,
  nativeAudioBridge,
} from './NativeAudioBridge';
import {
  AudioMidiSettings,
  ContinuousPadsModuleState,
  DrumPadSlot,
  DrumPadsModuleState,
  KbZoneMask,
  MasterProgramState,
  OrganModuleState,
  PianoModuleState,
  Sf2PresetInfo,
  StringsModuleState,
  SynthModuleState,
  TimbreItem,
} from '../types/workstation';
import {
  decodeAudioDataSafe,
  loadTimbreBinaryFromDB,
  parseSoundBankMetadata,
  parseTimbreFile,
} from '../utils/timbreParser';
import {
  NpnoIndexData,
  NpnoStrokeMeta,
  decodeNpnoStroke,
  extractNpnoStrokeSlice,
  parseNpnoIndex,
} from '../utils/nordDecoder';
import { decodeSfzBundleToAudioBuffers } from '../utils/sfzParser';

type SpessaSlotKey =
  | 'pianoA'
  | 'pianoB'
  | 'organA'
  | 'organB'
  | 'strings'
  | 'synthA'
  | 'synthB'
  | 'synthC'
  | 'pads';
type SstBusKey =
  | 'pianoA'
  | 'pianoB'
  | 'organA'
  | 'organB'
  | 'strings'
  | 'synthA'
  | 'synthB'
  | 'synthC';

const DEFAULT_SPESSA_CHANNELS: Record<SpessaSlotKey, number> = {
  pianoA: 0,
  pianoB: 1,
  organA: 2,
  strings: 3,
  synthA: 4,
  pads: 5,
  synthB: 6,
  synthC: 7,
  organB: 8,
};

interface CachedSampleRegion {
  rootMidi: number;
  lowKey?: number;
  highKey?: number;
  velMin?: number;
  velMax?: number;
  buffer: AudioBuffer;
  loopStart?: number;
  loopEnd?: number;
  gainLinear?: number;
  detuneCents?: number;
  decayDbPerSec?: number;
}

const MAX_VOICES = 48;
const MAX_PCM_CACHE_BYTES = 200 * 1024 * 1024;
const MAX_NPNO_DECODED_STROKES = 72;

interface ActiveVoice {
  stop: (immediate?: boolean) => void;
  midi: number;
  midiInputId?: string;
  module: 'pianoA' | 'pianoB' | 'organA' | 'organB' | 'synthA' | 'synthB' | 'synthC' | 'strings';
  sustained?: boolean;
  spessaCh?: number;
  sstBus?: GainNode;
  timbreId?: string;
  organModel?: OrganModuleState['model'];
  updateOrganTone?: (model: OrganModuleState['model'], drawbars: OrganModuleState['drawbars']) => void;
  setPitchBend?: (semis: number) => void;
  setModWheel?: (val: number) => void;
  updateSynthLive?: () => void;
}

export interface MidiDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: string;
  connection: string;
}

export type AudioInterfaceCategory =
  | 'default'
  | 'usb'
  | 'native'
  | 'bluetooth'
  | 'hdmi'
  | 'virtual'
  | 'external';

export interface AudioOutputDeviceInfo {
  deviceId: string;
  label: string;
  groupId: string;
  category: AudioInterfaceCategory;
  categoryLabel: string;
}

function classifyAudioInterface(
  deviceId: string,
  label: string
): { category: AudioInterfaceCategory; categoryLabel: string } {
  if (deviceId === 'default' || deviceId === 'communications') {
    return {
      category: 'default',
      categoryLabel: deviceId === 'communications' ? 'Comunicações' : 'Padrão do Sistema',
    };
  }
  const low = label.toLowerCase();
  if (
    /usb|scarlett|focusrite|behringer|steinberg|ur\d+|m-audio|presonus|motu|audient|apollo|uad|roland|yamaha|zoom|komplete|tascam|alesis|edirol|dac|external|audio interface|placa|sound blaster|hyperx|logitech|razer|rode/.test(
      low
    )
  ) {
    return { category: 'usb', categoryLabel: 'USB / Interface' };
  }
  if (/bluetooth|airpods|bose|jbl|sony wh|sony wf|buds|headset bt|wireless/.test(low)) {
    return { category: 'bluetooth', categoryLabel: 'Bluetooth' };
  }
  if (/hdmi|displayport|nvidia|amd high|radeon|monitor|lg |samsung |dell |asus /.test(low)) {
    return { category: 'hdmi', categoryLabel: 'HDMI / Monitor' };
  }
  if (/blackhole|loopback|vb-audio|voicemeeter|virtual|cable|asio|jack|pipewire|pulse|soundflower|obs/.test(low)) {
    return { category: 'virtual', categoryLabel: 'Virtual / Roteamento' };
  }
  if (/realtek|high definition|built-in|internal|macbook|imac|speakers|alto-falantes|headphone|fone|conexant|cirrus|idt|alc\d+/.test(low)) {
    return { category: 'native', categoryLabel: 'Nativa / Integrada' };
  }
  return { category: 'external', categoryLabel: 'Interface de Som' };
}

export type MeterKey = 'pianoA' | 'pianoB' | 'organA' | 'organB' | 'synthA' | 'synthB' | 'synthC' | 'strings' | 'pads' | 'drums';

const KEY_SEMITONE_MAP: Record<string, number> = {
  C: 36,
  'C#': 37,
  D: 38,
  'D#': 39,
  E: 40,
  F: 41,
  'F#': 42,
  G: 43,
  'G#': 44,
  A: 45,
  'A#': 46,
  B: 47,
};

const PAD_KEY_TO_SEMITONE: Record<string, number> = {
  C: 0,
  'C#': 1,
  DB: 1,
  D: 2,
  'D#': 3,
  EB: 3,
  E: 4,
  F: 5,
  'F#': 6,
  GB: 6,
  G: 7,
  'G#': 8,
  AB: 8,
  A: 9,
  'A#': 10,
  BB: 10,
  B: 11,
};

function zoneContainsMidi(
  zone: KbZoneMask,
  midi: number,
  splitEnabled: boolean,
  splitStartNote: number,
  splitEndNote: number
): boolean {
  if (!splitEnabled) return true;
  const low = Math.min(splitStartNote, splitEndNote);
  const high = Math.max(splitStartNote, splitEndNote);
  if (zone === 4) return true; // Full / All keyboard (allows playing across entire keyboard)
  if (zone === 1) return midi < low; // Lower section (below split)
  if (zone === 2) return midi >= low && midi <= high; // Middle section (between split points)
  if (zone === 3) return midi > high; // Upper section (above split)
  return true;
}

export class WorkstationAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterHpf: BiquadFilterNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterEqFilters: BiquadFilterNode[] = [];
  private safetyLimiter: DynamicsCompressorNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbHpFilter: BiquadFilterNode | null = null;
  private reverbSendGain: GainNode | null = null;
  private dryGain: GainNode | null = null;
  private reverbSimdSeq = 0;

  private busGains: Record<string, GainNode> = {};
  private modulePanners: Partial<Record<'pianoA' | 'pianoB' | 'strings' | 'synth' | 'organ' | 'pads', StereoPannerNode>> = {};
  private sstBusPairs: Partial<Record<SstBusKey, [GainNode, GainNode]>> = {};
  private activeSstSlot: Record<SstBusKey, 0 | 1> = {
    pianoA: 0,
    pianoB: 0,
    organA: 0,
    organB: 0,
    strings: 0,
    synthA: 0,
    synthB: 0,
    synthC: 0,
  };
  private sstBusSig: Partial<Record<SstBusKey, string>> = {};
  private synthInputBus: GainNode | null = null;
  private synthPanC: StereoPannerNode | null = null;
  private pianoFilterA: BiquadFilterNode | null = null;
  private pianoFilterB: BiquadFilterNode | null = null;
  private stringsFilter: BiquadFilterNode | null = null;
  private stringsChorusLfo: OscillatorNode | null = null;
  private stringsChorusDepthL: GainNode | null = null;
  private stringsChorusDepthR: GainNode | null = null;
  private stringsChorusWetGain: GainNode | null = null;
  private analysers: Record<string, AnalyserNode> = {};
  private meterData = new Float32Array(64);
  private meterByteData = new Uint8Array(64);
  private audioUnlocked = false;
  private activeLatencyConfigSig = '';
  private warmUpStarted = false;
  private lastMeterWakeAt = 0;

  private activeVoices: ActiveVoice[] = [];
  private sustainDown = false;
  private pitchBendSemis = 0;
  private modWheel = 0; // 0..1

  // Sample cache by timbreId + byte budgets for LRU eviction
  private sampleCache = new Map<string, CachedSampleRegion[]>();
  private sampleCacheBytes = new Map<string, number>();
  private npnoCache = new Map<
    string,
    {
      fileBytes: Uint8Array;
      index: NpnoIndexData;
      decodedStrokes: Map<number, CachedSampleRegion>;
    }
  >();
  private loadingTimbres = new Set<string>();
  private loadingPromises = new Map<string, Promise<void>>();
  private npnoBackgroundTimers = new Map<string, number>();

  // SpessaSynth Worklet engine for .sf2 / .sf3 SoundFonts + Dynamic SST Channel Pool
  private spessaSynth: WorkletSynthesizer | null = null;
  private spessaInitPromise: Promise<WorkletSynthesizer | null> | null = null;
  private spessaMeterAnalysers: Record<number, AnalyserNode> = {};
  private activeSpessaChannel: Record<SpessaSlotKey, number> = { ...DEFAULT_SPESSA_CHANNELS };
  private loadedSoundBanks = new Map<string, { bankOffset: number; presets: Sf2PresetInfo[] }>();
  private spessaChannelPatchSig = new Map<number, string>();
  private spessaCCCache = new Map<string, number>();
  private activePadSpessaNotes: number[] = [];
  private activePadSpessaCh = DEFAULT_SPESSA_CHANNELS.pads;
  private activePadFadeTimer: number | null = null;

  // Continuous pad state
  private activePadStopCallbacks: Array<(fadeSec: number) => void> = [];
  private currentPadFilter: BiquadFilterNode | null = null;
  private currentPadBodyFilter: BiquadFilterNode | null = null;
  private currentPadAirFilter: BiquadFilterNode | null = null;
  private currentPadXfadeGain: GainNode | null = null;
  private currentPadDirectGain: GainNode | null = null;
  private currentPadShimmerReverbGain: GainNode | null = null;
  private currentPadLastTimbreId: string | null = null;
  private currentPadLastCharacter: ContinuousPadsModuleState['character'] | null = null;

  private pitchPreserveWorkletPromise: Promise<boolean> | null = null;
  private pitchPreserveWorkletReady = false;

  // Drum loop sources & per-pad loop tempo scheduler
  private drumLoopStops = new Map<
    number,
    {
      mode: 'buffer' | 'worklet' | 'interval';
      active: boolean;
      loopEnabled: boolean;
      bpm: number;
      lastTickMs: number;
      timerId: number | null;
      src?: AudioBufferSourceNode;
      workletNode?: AudioWorkletNode;
      stop: () => void;
      setLoop: (loop: boolean) => void;
      setTempo: (bpm: number, pitchSemis: number) => void;
    }
  >();

  // Piano dedicated effects (independent per channel A & B)
  private pianoDelayNodeA: DelayNode | null = null;
  private pianoFeedbackGainA: GainNode | null = null;
  private pianoDelayMixGainA: GainNode | null = null;
  private pianoReverbSendA: GainNode | null = null;

  private pianoDelayNodeB: DelayNode | null = null;
  private pianoFeedbackGainB: GainNode | null = null;
  private pianoDelayMixGainB: GainNode | null = null;
  private pianoReverbSendB: GainNode | null = null;
  private pianoPulseGainB: GainNode | null = null;
  private pianoPulseLfoOscB: OscillatorNode | null = null;
  private pianoPulseLfoGainB: GainNode | null = null;
  private pianoPulseWaveB: PeriodicWave | null = null;
  private spessaPulseTimerB: number | null = null;
  private spessaPulsePhase = 0;
  private spessaPulseLastMs = 0;

  private synthPulseGain: GainNode | null = null;
  private synthPulseLfoOsc: OscillatorNode | null = null;
  private synthPulseLfoGain: GainNode | null = null;
  private synthPulseWave: PeriodicWave | null = null;
  private spessaSynthPulseTimer: number | null = null;
  private spessaSynthPulsePhase = 0;
  private spessaSynthPulseLastMs = 0;

  // Synth DSP stage (Drive -> Cascaded 24dB/12dB Filter -> LFO -> Vibrato -> Mono/Legato Glide)
  private synthDriveShaper: WaveShaperNode | null = null;
  private synthFilter1: BiquadFilterNode | null = null;
  private synthFilter2: BiquadFilterNode | null = null;
  private synthLfoOsc: OscillatorNode | null = null;
  private synthLfoOscGain: GainNode | null = null;
  private synthShSource: ConstantSourceNode | null = null;
  private synthShGain: GainNode | null = null;
  private synthShTimer: number | null = null;
  private synthShRateHz = 0;
  private synthFilterLfoGain: GainNode | null = null;
  private synthVibLfoOsc: OscillatorNode | null = null;
  private lastSynthDriveVal = -1;
  private lastSynthMidi: number | null = null;

  // Native Organ Engine (B3, VOX, FARF, PIPE1, PIPE2, B3 BASS): Drawbars, Overdrive, Vib/Chorus & Leslie Rotary
  private organWaveCache = new Map<string, PeriodicWave>();
  private organClickBuffer: AudioBuffer | null = null;
  private organFxInput: GainNode | null = null;
  private organDriveShaper: WaveShaperNode | null = null;
  private lastOrganDriveVal = -1;
  private organModelFilter: BiquadFilterNode | null = null;
  private organVibDryGain: GainNode | null = null;
  private organVibWetGain: GainNode | null = null;
  private organVibDelay: DelayNode | null = null;
  private organVibLfo: OscillatorNode | null = null;
  private organVibDepthGain: GainNode | null = null;
  private organLeslieAmpGain: GainNode | null = null;
  private organLeslieHornFilter: BiquadFilterNode | null = null;
  private organLesliePan: StereoPannerNode | null = null;
  private organLeslieLfo: OscillatorNode | null = null;
  private organLeslieAmpModGain: GainNode | null = null;
  private organLeslieFilterModGain: GainNode | null = null;
  private organLesliePanModGain: GainNode | null = null;
  private synthWhiteNoiseBuffer: AudioBuffer | null = null;
  private synthPinkNoiseBuffer: AudioBuffer | null = null;
  private pianoKeyNoisePressBuffer: AudioBuffer | null = null;
  private pianoKeyNoiseReleaseBuffer: AudioBuffer | null = null;
  private pianoPedalNoiseDownBuffer: AudioBuffer | null = null;
  private pianoPedalNoiseUpBuffer: AudioBuffer | null = null;

  // Offline Master Stereo WAV Recorder (taps masterGain internally via AudioWorklet, zero microphone usage)
  private recorderNode: AudioWorkletNode | ScriptProcessorNode | null = null;
  private recorderSilentGain: GainNode | null = null;
  private recorderWorkletLoadedForCtx: AudioContext | null = null;
  private recordingActive = false;
  private recordingLeftChunks: Float32Array[] = [];
  private recordingRightChunks: Float32Array[] = [];
  private recordingSampleCount = 0;
  private recordingSampleRate = 48000;

  // Arpeggiator & fast note race guard
  private pendingNoteOffs = new Set<number>();
  private heldArpNotes = new Set<number>();
  private arpTimer: number | null = null;
  private arpStep = 0;
  private cachedArpKey = '';
  private cachedArpExpanded: number[] = [];
  private cachedArpBounce: number[] = [];
  private lastReverbSig = '';
  private reverbUpdateTimer: number | null = null;
  private lastPreloadSig = '';
  private lastMasterVol = -1;
  private lastMasterRevMix = -1;
  private lastCompEnabled: boolean | null = null;
  private lastMasterEqSig = '';
  private lastKeyNoiseMs = 0;
  private lastBusReady = false;
  private lastSettingsReady = false;

  // Latest state references
  private pianoState!: PianoModuleState;
  private synthState!: SynthModuleState;
  private organState!: OrganModuleState;
  private stringsState!: StringsModuleState;
  private padsState!: ContinuousPadsModuleState;
  private drumsState!: DrumPadsModuleState;
  private masterState!: MasterProgramState;
  private audioSettings!: AudioMidiSettings;
  private timbresById = new Map<string, TimbreItem>();
  private lastTimbresRef: TimbreItem[] | null = null;
  private currentSinkId = 'default';

  // MIDI
  private midiAccess: MIDIAccess | null = null;
  private nativeMidiDevices: MidiDeviceInfo[] = [];
  private nativeMidiActive = false;
  private midiListeners = new Set<(devices: MidiDeviceInfo[]) => void>();
  private midiActivityListeners = new Set<(msg: string) => void>();
  private noteActivityListeners = new Set<(midi: number, on: boolean) => void>();
  private padActivityListeners = new Set<(padId: number) => void>();
  private drumLoopStateListeners = new Set<(playing: boolean) => void>();
  private organRotaryChangeListeners = new Set<(speed: OrganModuleState['rotarySpeed']) => void>();
  private lastDrumLoopPlaying = false;
  private drumPresetPlaybackActive = false;
  private drumPresetLoopPadIds = new Set<number>();
  private rawMidiIntercept: ((ev: { msgType: 'cc' | 'note'; channel: number; number: number; value: number }) => boolean) | null = null;
  private splitNoteCapture: ((midi: number) => void) | null = null;
  private currentSpawningMidiInputId: string | undefined = undefined;
  private nativeActiveNotes: Array<{
    rawMidi: number;
    shiftedMidi: number;
    midiInputId?: string;
    module: NativeModuleSlot;
    sustained: boolean;
  }> = [];

  public getNativeBridgeStatus(): NativeBridgeStatus {
    return nativeAudioBridge.getStatus();
  }

  public subscribeNativeBridgeStatus(cb: (status: NativeBridgeStatus) => void): () => void {
    return nativeAudioBridge.subscribe(cb);
  }

  public isNativeDesktopActive(): boolean {
    return nativeAudioBridge.isActive(this.audioSettings?.engineMode ?? 'auto');
  }

  public isWebEngineDisabled(): boolean {
    return nativeAudioBridge.isWebForbidden(this.audioSettings?.engineMode ?? 'auto');
  }

  private suspendWebEngineIfNeeded() {
    if (!this.isWebEngineDisabled()) return;

    if (this.spessaPulseTimerB !== null) {
      window.clearInterval(this.spessaPulseTimerB);
      this.spessaPulseTimerB = null;
    }
    if (this.spessaSynthPulseTimer !== null) {
      window.clearInterval(this.spessaSynthPulseTimer);
      this.spessaSynthPulseTimer = null;
    }
    if (this.synthShTimer !== null) {
      window.clearInterval(this.synthShTimer);
      this.synthShTimer = null;
    }
    if (!this.isNativeDesktopActive() && this.arpTimer !== null) {
      window.clearInterval(this.arpTimer);
      this.arpTimer = null;
    }

    for (const v of this.activeVoices) {
      try {
        v.stop(true);
      } catch {
        // ignore
      }
    }
    this.activeVoices = [];
    this.spessaSynth?.stopAll(true);

    for (const stopFn of this.activePadStopCallbacks) {
      try {
        stopFn(0.05);
      } catch {
        // ignore
      }
    }
    this.activePadStopCallbacks = [];

    for (const entry of this.drumLoopStops.values()) entry.stop();
    this.drumLoopStops.clear();

    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => {});
    }
  }

  public async connectNativeBridge(): Promise<{ ok: boolean; error?: string }> {
    const res = await nativeAudioBridge.connect(this.audioSettings);
    if (res.ok) {
      this.suspendWebEngineIfNeeded();
      if (this.pianoState) {
        nativeAudioBridge.syncAudioConfiguration(this.audioSettings);
        nativeAudioBridge.syncModuleStates({
          piano: this.pianoState,
          synth: this.synthState,
          organ: this.organState,
          strings: this.stringsState,
          pads: this.padsState,
          drums: this.drumsState,
          master: this.masterState,
        });
      }
    }
    return res;
  }

  public disconnectNativeBridge() {
    this.nativeActiveNotes = [];
    nativeAudioBridge.disconnect();
  }

  public setSplitNoteCapture(cb: ((midi: number) => void) | null) {
    this.splitNoteCapture = cb;
  }

  public supportsOutputDeviceSelection(): boolean {
    if (typeof window === 'undefined') return false;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    return Boolean(AudioCtx && 'setSinkId' in AudioCtx.prototype);
  }

  public supportsSelectAudioOutputPrompt(): boolean {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices) return false;
    return typeof (navigator.mediaDevices as MediaDevices & { selectAudioOutput?: unknown }).selectAudioOutput === 'function';
  }

  public async listAudioOutputDevices(requestPermission = false): Promise<{
    devices: AudioOutputDeviceInfo[];
    labelsAvailable: boolean;
    sinkIdSupported: boolean;
    selectOutputSupported: boolean;
    hiddenCount: number;
    error?: string;
  }> {
    const sinkIdSupported = this.supportsOutputDeviceSelection();
    const selectOutputSupported = this.supportsSelectAudioOutputPrompt();

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
      return {
        devices: [],
        labelsAvailable: false,
        sinkIdSupported,
        selectOutputSupported,
        hiddenCount: 0,
        error: 'Este navegador não disponibiliza listagem de interfaces de áudio.',
      };
    }

    let permError: string | undefined;

    try {
      // Avoid calling getUserMedia so the system / OS never prompts for microphone permission
      const raw = await navigator.mediaDevices.enumerateDevices();
      const outputs = raw.filter((d) => d.kind === 'audiooutput');
      const labelsAvailable = outputs.some((d) => Boolean(d.label && d.label.trim().length > 0));
      const seen = new Set<string>();
      const devices: AudioOutputDeviceInfo[] = [];
      let hiddenCount = 0;

      outputs.forEach((d, idx) => {
        if (!d.deviceId) {
          hiddenCount += 1;
          return;
        }
        if (seen.has(d.deviceId)) return;
        seen.add(d.deviceId);
        const rawLabel = d.label?.trim() || '';
        const fallback =
          d.deviceId === 'default'
            ? 'Saída Padrão do Sistema'
            : d.deviceId === 'communications'
            ? 'Saída de Comunicações do Sistema'
            : `Interface de Áudio ${idx + 1}`;
        const label = rawLabel || fallback;
        const { category, categoryLabel } = classifyAudioInterface(d.deviceId, label);
        devices.push({
          deviceId: d.deviceId,
          label,
          groupId: d.groupId || '',
          category,
          categoryLabel,
        });
      });

      // Sort: default first, then USB/external, native, bluetooth, hdmi, virtual
      const order: Record<AudioInterfaceCategory, number> = {
        default: 0,
        usb: 1,
        external: 2,
        native: 3,
        bluetooth: 4,
        hdmi: 5,
        virtual: 6,
      };
      devices.sort((a, b) => order[a.category] - order[b.category]);

      return {
        devices,
        labelsAvailable,
        sinkIdSupported,
        selectOutputSupported,
        hiddenCount,
        error: !labelsAvailable ? permError : undefined,
      };
    } catch {
      return {
        devices: [],
        labelsAvailable: false,
        sinkIdSupported,
        selectOutputSupported,
        hiddenCount: 0,
        error: 'Não foi possível consultar as interfaces de áudio do sistema.',
      };
    }
  }

  public async promptSelectAudioOutput(): Promise<{
    ok: boolean;
    device?: AudioOutputDeviceInfo;
    error?: string;
  }> {
    const md = navigator.mediaDevices as
      | (MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> })
      | undefined;
    if (!md || typeof md.selectAudioOutput !== 'function') {
      return {
        ok: false,
        error: 'Seleção direta de saída (`selectAudioOutput`) não suportada neste navegador.',
      };
    }
    try {
      const chosen = await md.selectAudioOutput();
      const routeRes = await this.setAudioOutputDevice(chosen.deviceId);
      const label = chosen.label?.trim() || 'Interface Selecionada';
      const { category, categoryLabel } = classifyAudioInterface(chosen.deviceId, label);
      return {
        ok: routeRes.ok,
        device: {
          deviceId: chosen.deviceId,
          label,
          groupId: chosen.groupId || '',
          category,
          categoryLabel,
        },
        error: routeRes.error,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'NotAllowedError') {
        return { ok: false, error: 'Seleção de interface cancelada.' };
      }
      return { ok: false, error: 'Não foi possível autorizar a saída de áudio selecionada.' };
    }
  }

  public async setAudioOutputDevice(deviceId: string): Promise<{ ok: boolean; error?: string }> {
    const target = deviceId || 'default';
    this.currentSinkId = target;
    if (this.isWebEngineDisabled()) {
      return {
        ok: false,
        error: 'Modo Nativo ativo: selecione a interface de áudio ASIO / CoreAudio nas opções nativas.',
      };
    }
    try {
      const ctx = await this.ensureContext(this.audioSettings?.latencyHint || 'interactive');
      if (!ctx) {
        return { ok: false, error: 'Motor Web desativado.' };
      }
      const sinkCtx = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
      if (typeof sinkCtx.setSinkId !== 'function') {
        return {
          ok: false,
          error:
            'Seu navegador não permite trocar a placa de saída direto pela página (use Chrome/Edge ou selecione a placa nos ajustes de Som do sistema).',
        };
      }
      await sinkCtx.setSinkId(target === 'default' ? '' : target);
      return { ok: true };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotFoundError') {
        return {
          ok: false,
          error: 'Interface de áudio não encontrada ou desconectada. Clique em Detectar Placas.',
        };
      }
      if (name === 'NotAllowedError') {
        return {
          ok: false,
          error: 'Permissão necessária para rotear para esta interface. Clique em Detectar Placas.',
        };
      }
      return {
        ok: false,
        error: 'Não foi possível direcionar o áudio para a interface selecionada.',
      };
    }
  }

  private isWebKitAudioHost(): boolean {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    const isAppleWebKit = /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg\//i.test(ua);
    const hasWebkitAudio =
      typeof window !== 'undefined' &&
      !window.AudioContext &&
      Boolean((window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext);
    return isAppleWebKit || hasWebkitAudio;
  }

  private resolveLatencyHintValue(
    latencyHint: AudioMidiSettings['latencyHint'] = 'interactive'
  ): AudioContextLatencyCategory | number {
    if (this.isWebKitAudioHost()) {
      return latencyHint === 'playback' ? 'playback' : latencyHint === 'balanced' ? 'balanced' : 'interactive';
    }
    if (latencyHint === 'ultra-low') return 0.005;
    if (latencyHint === 'interactive') return 'interactive';
    return latencyHint;
  }

  private attachAudioContextLifecycle(ctx: AudioContext) {
    ctx.onstatechange = () => {
      if (this.ctx !== ctx) return;
      this.audioUnlocked = ctx.state === 'running';
    };
    this.audioUnlocked = ctx.state === 'running';
  }

  private createAudioContext(
    latencyHint: AudioMidiSettings['latencyHint'] = 'interactive'
  ): AudioContext {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const preferredSink = this.audioSettings?.selectedAudioOutputId || this.currentSinkId;
    const preferredRate = this.audioSettings?.nativeSampleRate || 48000;
    const hintVal = this.resolveLatencyHintValue(latencyHint);
    const isWebKit = this.isWebKitAudioHost();
    this.activeLatencyConfigSig = `${latencyHint}:${preferredRate}`;

    const attachSink = (ctx: AudioContext) => {
      this.attachAudioContextLifecycle(ctx);
      if (preferredSink && preferredSink !== 'default') {
        const sinkCtx = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
        if (typeof sinkCtx.setSinkId === 'function') {
          void sinkCtx.setSinkId(preferredSink).catch(() => {});
        }
      }
      return ctx;
    };

    // On WKWebView/Safari, forcing sampleRate or sub-5ms latencyHint can stall/silence output
    if (!isWebKit) {
      try {
        const ctx = new AudioCtx({
          latencyHint: hintVal as AudioContextLatencyCategory,
          sampleRate: preferredRate,
        });
        return attachSink(ctx);
      } catch {
        // Fallback below without forced sampleRate
      }
    }
    try {
      const ctx = new AudioCtx({ latencyHint: hintVal as AudioContextLatencyCategory });
      return attachSink(ctx);
    } catch {
      try {
        const ctx = new AudioCtx({ latencyHint: 'interactive' });
        return attachSink(ctx);
      } catch {
        return attachSink(new AudioCtx());
      }
    }
  }

  public async warmUpDesktopAudio() {
    if (this.warmUpStarted || this.isWebEngineDisabled()) return;
    this.warmUpStarted = true;
    try {
      const ctx = await this.ensureContext(this.audioSettings?.latencyHint || 'ultra-low');
      if (!ctx) return;
      this.getOrganClickBuffer(ctx);
      this.getSynthNoiseBuffer(ctx, 'WHT');
      this.getSynthNoiseBuffer(ctx, 'PNK');
      if (ctx.state === 'running') {
        this.audioUnlocked = true;
      }
      // Preload SpessaSynth AudioWorklet module so first SoundFont note has zero worklet spin-up lag
      void this.ensureSpessaSynth();
    } catch {
      // ignore if autoplay is blocked in non-desktop browser preview
    }
  }

  public async rebuildAudioContextForLatency() {
    if (this.isWebEngineDisabled()) return;
    this.panicAllNotesOff();
    if (this.spessaSynth) {
      try {
        this.spessaSynth.stopAll(true);
      } catch {
        // ignore
      }
      this.spessaSynth = null;
      this.spessaInitPromise = null;
      this.spessaChannelPatchSig.clear();
      this.spessaCCCache.clear();
      this.spessaMeterAnalysers = {};
    }
    const prevBanks = Array.from(this.loadedSoundBanks.keys());
    this.loadedSoundBanks.clear();
    this.sampleCache.clear();
    this.sampleCacheBytes.clear();
    this.npnoCache.clear();
    this.organWaveCache.clear();
    this.organClickBuffer = null;
    this.synthWhiteNoiseBuffer = null;
    this.synthPinkNoiseBuffer = null;
    this.pianoKeyNoisePressBuffer = null;
    this.pianoKeyNoiseReleaseBuffer = null;
    this.pianoPedalNoiseDownBuffer = null;
    this.pianoPedalNoiseUpBuffer = null;
    this.audioUnlocked = false;
    this.pianoPulseLfoOscB = null;
    this.synthPulseLfoOsc = null;
    this.synthLfoOsc = null;
    this.synthShSource = null;
    this.synthVibLfoOsc = null;
    this.organVibLfo = null;
    this.organLeslieLfo = null;
    this.stringsChorusLfo = null;
    this.lastMasterVol = -1;
    this.lastMasterRevMix = -1;
    this.lastCompEnabled = null;
    this.lastMasterEqSig = '';
    this.lastReverbSig = '';
    this.lastPreloadSig = '';
    this.lastSettingsReady = false;
    this.lastBusReady = false;
    this.lastOrganDriveVal = -1;
    this.lastSynthDriveVal = -1;

    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch {
        // ignore
      }
      this.ctx = null;
    }

    const nextCtx = await this.ensureContext(this.audioSettings?.latencyHint || 'ultra-low');
    if (nextCtx) {
      for (const tid of prevBanks) {
        const item = this.timbresById.get(tid);
        if (item) void this.preloadTimbreBinary(item);
      }
      if (this.timbresById.size > 0) {
        const preloadIds = [
          this.pianoState?.channelA.timbreId,
          this.pianoState?.channelB.timbreId,
          this.stringsState?.timbreId,
          this.synthState?.channelA.timbreId,
          this.synthState?.channelB.timbreId,
          this.synthState?.channelC.timbreId,
          this.organState?.timbreId,
          this.organState?.channelA.timbreId,
          this.organState?.channelB.timbreId,
          this.padsState?.timbreId,
        ].filter((id): id is string => Boolean(id));
        for (const id of preloadIds) {
          const item = this.timbresById.get(id);
          if (item?.isUserImported) void this.preloadTimbreBinary(item);
        }
      }
    }
  }

  public unlockOnUserGesture() {
    if (this.isWebEngineDisabled()) return;
    try {
      if (!this.ctx) {
        this.ctx = this.createAudioContext(this.audioSettings?.latencyHint || 'interactive');
        this.buildMasterGraph(this.ctx);
      }
      const ctx = this.ctx;
      if (ctx.state !== 'running') {
        void ctx
          .resume()
          .then(() => {
            if (this.ctx === ctx) {
              this.audioUnlocked = ctx.state === 'running';
            }
          })
          .catch(() => {
            if (this.ctx === ctx) {
              this.audioUnlocked = false;
            }
          });
      }
      if (!this.audioUnlocked) {
        const silent = ctx.createBuffer(1, 1, ctx.sampleRate || 48000);
        const src = ctx.createBufferSource();
        src.buffer = silent;
        src.connect(ctx.destination);
        src.onended = () => {
          try {
            src.disconnect();
          } catch {
            // ignore
          }
        };
        src.start(0);
        this.audioUnlocked = ctx.state === 'running';
      }
    } catch {
      // Ignore unlock failures outside active gesture
    }
  }

  public async ensureContext(
    latencyHint: AudioMidiSettings['latencyHint'] = 'interactive'
  ): Promise<AudioContext | null> {
    if (this.isWebEngineDisabled()) {
      this.suspendWebEngineIfNeeded();
      return null;
    }
    if (!this.ctx) {
      this.ctx = this.createAudioContext(latencyHint);
      this.buildMasterGraph(this.ctx);
    }
    const ctx = this.ctx;
    if (ctx.state !== 'running') {
      try {
        await ctx.resume();
      } catch {
        // Will resume cleanly on next user gesture
      }
      this.audioUnlocked = this.ctx === ctx && (ctx.state as AudioContextState) === 'running';
    } else {
      this.audioUnlocked = true;
    }
    return this.ctx;
  }

  private ensurePitchPreserveWorklet(): Promise<boolean> {
    // Tempo-synced interval scheduler handles drum loops reliably offline without extra worklet files
    this.pitchPreserveWorkletReady = false;
    return Promise.resolve(false);
  }

  private async ensureSpessaSynth(): Promise<WorkletSynthesizer | null> {
    if (this.isWebEngineDisabled()) return null;
    if (this.spessaSynth) return this.spessaSynth;
    if (this.spessaInitPromise) return this.spessaInitPromise;

    this.spessaInitPromise = (async () => {
      try {
        const ctx = await this.ensureContext(this.audioSettings?.latencyHint || 'interactive');
        if (!ctx || typeof ctx.audioWorklet === 'undefined' || this.isWebEngineDisabled()) {
          this.spessaInitPromise = null;
          return null;
        }
        const base = import.meta.env.BASE_URL || './';
        const rawProcessorPath = `${base.endsWith('/') ? base : `${base}/`}spessasynth_processor.min.js`;
        const processorUrl =
          typeof window !== 'undefined'
            ? new URL(rawProcessorPath, window.location.href).href
            : rawProcessorPath;
        try {
          await ctx.audioWorklet.addModule(processorUrl);
        } catch {
          // WKWebView custom scheme (tauri://localhost) fallback: fetch and load as same-origin Blob URL
          const resp = await fetch(processorUrl);
          if (!resp.ok) {
            throw new Error(`HTTP ${resp.status} ao carregar worklet SpessaSynth`);
          }
          const code = await resp.text();
          const blobUrl = URL.createObjectURL(
            new Blob([code], { type: 'application/javascript' })
          );
          try {
            await ctx.audioWorklet.addModule(blobUrl);
          } finally {
            window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
          }
        }
        if (this.isWebEngineDisabled()) {
          this.spessaInitPromise = null;
          return null;
        }
        const synth = new WorkletSynthesizer(ctx);
        if (this.dryGain) {
          synth.connect(this.dryGain);
        } else if (this.masterGain) {
          synth.connect(this.masterGain);
        } else {
          synth.connect(ctx.destination);
        }

        // Dedicated non-routed analysers for channel VU meters across all 16 SST channels (no audio doubling)
        for (let ch = 0; ch < 16; ch++) {
          const an = ctx.createAnalyser();
          an.fftSize = 64;
          synth.connectChannel(an, ch);
          this.spessaMeterAnalysers[ch] = an;
        }

        await synth.isReady;
        this.spessaSynth = synth;
        this.syncSpessaChannels();
        return synth;
      } catch {
        this.spessaInitPromise = null;
        return null;
      }
    })();

    return this.spessaInitPromise;
  }

  public getContextInfo(): { state: string; sampleRate: number; baseLatencyMs: number; activeVoices: number } {
    if (this.isWebEngineDisabled()) {
      const ns = nativeAudioBridge.getStatus();
      const bufferMs = ns.sampleRate > 0 ? Math.max(1, Math.round((ns.bufferFrames / ns.sampleRate) * 1000)) : 3;
      return {
        state: this.isNativeDesktopActive()
          ? 'native-desktop'
          : ns.connecting
          ? 'native-connecting'
          : 'native-disconnected',
        sampleRate: ns.sampleRate || this.audioSettings?.nativeSampleRate || 48000,
        baseLatencyMs: bufferMs,
        activeVoices: ns.activeVoices || this.nativeActiveNotes.length,
      };
    }
    const extCtx = this.ctx as (AudioContext & { outputLatency?: number }) | null;
    const baseLat = extCtx?.baseLatency || 0;
    const outLat = extCtx?.outputLatency || 0;
    const totalLat = baseLat > 0 ? baseLat + (outLat > 0 && outLat < 0.12 ? outLat * 0.5 : 0) : outLat;
    return {
      state: this.ctx ? this.ctx.state : 'uninitialized',
      sampleRate: this.ctx ? this.ctx.sampleRate : this.audioSettings?.nativeSampleRate || 48000,
      baseLatencyMs: totalLat > 0 ? Math.max(1, Math.round(totalLat * 1000)) : 4,
      activeVoices: this.activeVoices.length,
    };
  }

  private buildMasterGraph(ctx: AudioContext) {
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0.85;

    // Sub-sonic 28Hz clean-up filter prevents sub-rumble mud across layered basses/pianos
    this.masterHpf = ctx.createBiquadFilter();
    this.masterHpf.type = 'highpass';
    this.masterHpf.frequency.value = 28;
    this.masterHpf.Q.value = 0.707;

    // Musical Mastering Glue Compressor (12ms attack lets piano hammers punch cleanly)
    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -12;
    this.compressor.knee.value = 16;
    this.compressor.ratio.value = 2.5;
    this.compressor.attack.value = 0.012;
    this.compressor.release.value = 0.16;

    // Transparent brickwall safety limiter prevents digital clipping on stacked chords
    this.safetyLimiter = ctx.createDynamicsCompressor();
    this.safetyLimiter.threshold.value = -0.8;
    this.safetyLimiter.knee.value = 3;
    this.safetyLimiter.ratio.value = 20;
    this.safetyLimiter.attack.value = 0.001;
    this.safetyLimiter.release.value = 0.065;

    this.dryGain = ctx.createGain();
    this.dryGain.gain.value = 0.85;

    this.reverbSendGain = ctx.createGain();
    this.reverbSendGain.gain.value = 0.28;

    // Anti-mud high-pass filter before stereo reverb keeps left-hand chords tight & defined
    this.reverbHpFilter = ctx.createBiquadFilter();
    this.reverbHpFilter.type = 'highpass';
    this.reverbHpFilter.frequency.value = 185;
    this.reverbHpFilter.Q.value = 0.707;

    this.reverbNode = ctx.createConvolver();
    this.applyReverbImpulse(
      ctx,
      this.audioSettings?.reverbDecay || 2.6,
      this.audioSettings?.reverbType || 'STAGE'
    );

    this.dryGain.connect(this.masterHpf);
    this.reverbSendGain.connect(this.reverbHpFilter);
    this.reverbHpFilter.connect(this.reverbNode);
    this.reverbNode.connect(this.masterHpf);
    this.masterHpf.connect(this.compressor);

    // Master 8-Band Room/PA EQ (63, 125, 250, 500, 1k, 2k, 4k, 8k Hz)
    const eqFreqs = [63, 125, 250, 500, 1000, 2000, 4000, 8000];
    this.masterEqFilters = eqFreqs.map((freq, idx) => {
      const f = ctx.createBiquadFilter();
      f.type = idx === 0 ? 'lowshelf' : idx === eqFreqs.length - 1 ? 'highshelf' : 'peaking';
      f.frequency.value = freq;
      f.Q.value = idx === 0 || idx === eqFreqs.length - 1 ? 0.707 : 1.35;
      f.gain.value = 0;
      return f;
    });

    let eqPrev: AudioNode = this.compressor;
    for (const eqNode of this.masterEqFilters) {
      eqPrev.connect(eqNode);
      eqPrev = eqNode;
    }
    eqPrev.connect(this.safetyLimiter);
    this.safetyLimiter.connect(this.masterGain);
    this.masterGain.connect(ctx.destination);

    // Dedicated Piano Delay & Reverb Send Chains (independent for CH A & CH B)
    const createPianoFxChain = () => {
      const delay = ctx.createDelay(2.0);
      delay.delayTime.value = 0.35;
      const feedback = ctx.createGain();
      feedback.gain.value = 0.4;
      const delayMix = ctx.createGain();
      delayMix.gain.value = 0.15;

      delay.connect(feedback).connect(delay);
      delay.connect(delayMix).connect(this.dryGain!);

      const revSend = ctx.createGain();
      revSend.gain.value = 0.35;
      if (this.reverbSendGain) {
        revSend.connect(this.reverbSendGain);
      }
      return { delay, feedback, delayMix, revSend };
    };

    const fxA = createPianoFxChain();
    this.pianoDelayNodeA = fxA.delay;
    this.pianoFeedbackGainA = fxA.feedback;
    this.pianoDelayMixGainA = fxA.delayMix;
    this.pianoReverbSendA = fxA.revSend;

    const fxB = createPianoFxChain();
    this.pianoDelayNodeB = fxB.delay;
    this.pianoFeedbackGainB = fxB.feedback;
    this.pianoDelayMixGainB = fxB.delayMix;
    this.pianoReverbSendB = fxB.revSend;

    const busNames: MeterKey[] = [
      'pianoA',
      'pianoB',
      'organA',
      'organB',
      'synthA',
      'synthB',
      'synthC',
      'strings',
      'pads',
      'drums',
    ];
    for (const key of busNames) {
      const g = ctx.createGain();
      g.gain.value = 1;
      const an = ctx.createAnalyser();
      an.fftSize = 64;

      const isSynthBus = key === 'synthA' || key === 'synthB' || key === 'synthC';
      const isOrganBus = key === 'organA' || key === 'organB';

      if (key === 'pianoA') {
        const filterA = ctx.createBiquadFilter();
        filterA.type = 'lowpass';
        filterA.frequency.value = 20000;
        filterA.Q.value = 0.7;
        this.pianoFilterA = filterA;
        g.connect(filterA);
        filterA.connect(an);
        if (this.pianoDelayNodeA) filterA.connect(this.pianoDelayNodeA);
        if (this.pianoReverbSendA) filterA.connect(this.pianoReverbSendA);
      } else if (key === 'pianoB') {
        const filterB = ctx.createBiquadFilter();
        filterB.type = 'lowpass';
        filterB.frequency.value = 20000;
        filterB.Q.value = 0.7;
        this.pianoFilterB = filterB;

        const pulseGainB = ctx.createGain();
        pulseGainB.gain.value = 1;
        this.pianoPulseGainB = pulseGainB;

        const pulseLfoGainB = ctx.createGain();
        pulseLfoGainB.gain.value = 0;
        pulseLfoGainB.connect(pulseGainB.gain);
        this.pianoPulseLfoGainB = pulseLfoGainB;

        g.connect(filterB);
        filterB.connect(pulseGainB);
        pulseGainB.connect(an);
        if (this.pianoDelayNodeB) pulseGainB.connect(this.pianoDelayNodeB);
        if (this.pianoReverbSendB) pulseGainB.connect(this.pianoReverbSendB);
      } else if (isSynthBus) {
        if (key === 'synthC' && typeof ctx.createStereoPanner === 'function') {
          const panC = ctx.createStereoPanner();
          panC.pan.value = 0;
          this.synthPanC = panC;
          g.connect(panC);
          panC.connect(an);
        } else {
          if (key === 'synthC') this.synthPanC = null;
          g.connect(an);
        }
      } else if (key === 'strings') {
        // Dedicated Strings Brightness LP Filter + Rich Stereo Chorus Stage
        const strFilter = ctx.createBiquadFilter();
        strFilter.type = 'lowpass';
        strFilter.frequency.value = 12500;
        strFilter.Q.value = 0.6;
        this.stringsFilter = strFilter;

        g.connect(strFilter);
        strFilter.connect(an);

        const strDelayL = ctx.createDelay(0.05);
        strDelayL.delayTime.value = 0.013;
        const strDelayR = ctx.createDelay(0.05);
        strDelayR.delayTime.value = 0.019;

        const strLfo = ctx.createOscillator();
        strLfo.type = 'sine';
        strLfo.frequency.value = 0.58;
        const depthL = ctx.createGain();
        depthL.gain.value = 0;
        const depthR = ctx.createGain();
        depthR.gain.value = 0;
        strLfo.connect(depthL).connect(strDelayL.delayTime);
        strLfo.connect(depthR).connect(strDelayR.delayTime);
        strLfo.start();

        this.stringsChorusLfo = strLfo;
        this.stringsChorusDepthL = depthL;
        this.stringsChorusDepthR = depthR;

        const chorusWet = ctx.createGain();
        chorusWet.gain.value = 0;
        this.stringsChorusWetGain = chorusWet;

        if (typeof ctx.createChannelMerger === 'function') {
          const merger = ctx.createChannelMerger(2);
          strFilter.connect(strDelayL).connect(merger, 0, 0);
          strFilter.connect(strDelayR).connect(merger, 0, 1);
          merger.connect(chorusWet);
        } else {
          strFilter.connect(strDelayL).connect(chorusWet);
          strFilter.connect(strDelayR).connect(chorusWet);
        }
        chorusWet.connect(an);

        if (typeof ctx.createStereoPanner === 'function') {
          const panner = ctx.createStereoPanner();
          panner.pan.value = 0;
          this.modulePanners.strings = panner;
          an.connect(panner);
          panner.connect(this.dryGain);
          panner.connect(this.reverbSendGain);
        } else {
          an.connect(this.dryGain);
          an.connect(this.reverbSendGain);
        }
      } else {
        g.connect(an);
      }

      if (isSynthBus || isOrganBus || key === 'strings') {
        // synthA/B/C route solely via synthInputBus; organA/B route solely via organFxInput; strings already routed above.
      } else if (
        (key === 'pianoA' || key === 'pianoB' || key === 'pads') &&
        typeof ctx.createStereoPanner === 'function'
      ) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = 0;
        this.modulePanners[key] = panner;
        an.connect(panner);
        panner.connect(this.dryGain);
        if (key !== 'pianoA' && key !== 'pianoB') {
          panner.connect(this.reverbSendGain);
        }
      } else if (key !== 'pianoA' && key !== 'pianoB') {
        an.connect(this.dryGain);
        an.connect(this.reverbSendGain);
      } else {
        an.connect(this.dryGain);
      }
      this.busGains[key] = g;
      this.analysers[key] = an;

      if (
        key === 'pianoA' ||
        key === 'pianoB' ||
        key === 'organA' ||
        key === 'organB' ||
        key === 'strings' ||
        key === 'synthA' ||
        key === 'synthB' ||
        key === 'synthC'
      ) {
        const sst0 = ctx.createGain();
        const sst1 = ctx.createGain();
        sst0.gain.value = 1;
        sst1.gain.value = 1;
        sst0.connect(g);
        sst1.connect(g);
        this.sstBusPairs[key] = [sst0, sst1];
      }
    }

    const synthIn = ctx.createGain();
    synthIn.gain.value = 1;
    this.synthInputBus = synthIn;
    this.analysers.synthA?.connect(synthIn);
    this.analysers.synthB?.connect(synthIn);
    this.analysers.synthC?.connect(synthIn);

    // Synth Drive WaveShaper + Cascaded Dual Filter (oversample switches to 2x only when active)
    const synthDrive = ctx.createWaveShaper();
    synthDrive.oversample = 'none';
    this.synthDriveShaper = synthDrive;

    const sFilter1 = ctx.createBiquadFilter();
    sFilter1.type = 'lowpass';
    sFilter1.frequency.value = 18500;
    sFilter1.Q.value = 0.7;
    this.synthFilter1 = sFilter1;

    const sFilter2 = ctx.createBiquadFilter();
    sFilter2.type = 'lowpass';
    sFilter2.frequency.value = 22000;
    sFilter2.Q.value = 0.0001;
    this.synthFilter2 = sFilter2;

    // Master Synth LFO (TRI/SAW/SQR oscillator + S&H ConstantSource) -> Filter & Live Voice Pitch
    const lfoOsc = ctx.createOscillator();
    lfoOsc.type = 'triangle';
    lfoOsc.frequency.value = 2.5;
    lfoOsc.start();
    this.synthLfoOsc = lfoOsc;

    const lfoOscGain = ctx.createGain();
    lfoOscGain.gain.value = 1;
    this.synthLfoOscGain = lfoOscGain;
    lfoOsc.connect(lfoOscGain);

    const shSource = ctx.createConstantSource();
    shSource.offset.value = 0;
    shSource.start();
    this.synthShSource = shSource;

    const shGain = ctx.createGain();
    shGain.gain.value = 0;
    this.synthShGain = shGain;
    shSource.connect(shGain);

    const filterLfoGain = ctx.createGain();
    filterLfoGain.gain.value = 0;
    this.synthFilterLfoGain = filterLfoGain;
    lfoOscGain.connect(filterLfoGain);
    shGain.connect(filterLfoGain);
    filterLfoGain.connect(sFilter1.frequency);
    filterLfoGain.connect(sFilter2.frequency);

    // Master Synth Vibrato LFO (~5.6 Hz sine)
    const vibOsc = ctx.createOscillator();
    vibOsc.type = 'sine';
    vibOsc.frequency.value = 5.6;
    vibOsc.start();
    this.synthVibLfoOsc = vibOsc;

    const synthPulseGain = ctx.createGain();
    synthPulseGain.gain.value = 1;
    this.synthPulseGain = synthPulseGain;

    const synthPulseLfoGain = ctx.createGain();
    synthPulseLfoGain.gain.value = 0;
    synthPulseLfoGain.connect(synthPulseGain.gain);
    this.synthPulseLfoGain = synthPulseLfoGain;

    synthIn.connect(synthDrive);
    synthDrive.connect(sFilter1);
    sFilter1.connect(sFilter2);
    sFilter2.connect(synthPulseGain);

    if (typeof ctx.createStereoPanner === 'function') {
      const synthMasterPan = ctx.createStereoPanner();
      synthMasterPan.pan.value = 0;
      this.modulePanners.synth = synthMasterPan;
      synthPulseGain.connect(synthMasterPan);
      synthMasterPan.connect(this.dryGain);
      synthMasterPan.connect(this.reverbSendGain);
    } else {
      synthPulseGain.connect(this.dryGain);
      synthPulseGain.connect(this.reverbSendGain);
    }

    // Dedicated Shared Organ FX Stage (Tube Overdrive -> Model EQ -> Scanner Vib/Chorus -> Leslie Rotary -> Pan)
    const organFxIn = ctx.createGain();
    organFxIn.gain.value = 1;
    this.organFxInput = organFxIn;

    const organDrive = ctx.createWaveShaper();
    organDrive.oversample = 'none';
    this.organDriveShaper = organDrive;
    this.lastOrganDriveVal = -1;

    const organFilter = ctx.createBiquadFilter();
    organFilter.type = 'lowpass';
    organFilter.frequency.value = 6800;
    organFilter.Q.value = 0.65;
    this.organModelFilter = organFilter;
    organFxIn.connect(organDrive);
    organDrive.connect(organFilter);

    const vibDry = ctx.createGain();
    vibDry.gain.value = 1;
    this.organVibDryGain = vibDry;

    const vibWet = ctx.createGain();
    vibWet.gain.value = 0;
    this.organVibWetGain = vibWet;

    const vibDelay = ctx.createDelay(0.05);
    vibDelay.delayTime.value = 0.004;
    this.organVibDelay = vibDelay;

    const vibLfo = ctx.createOscillator();
    vibLfo.type = 'sine';
    vibLfo.frequency.value = 6.7;
    const vibDepth = ctx.createGain();
    vibDepth.gain.value = 0;
    vibLfo.connect(vibDepth).connect(vibDelay.delayTime);
    vibLfo.start();
    this.organVibLfo = vibLfo;
    this.organVibDepthGain = vibDepth;

    organFilter.connect(vibDry);
    organFilter.connect(vibDelay).connect(vibWet);

    const leslieAmp = ctx.createGain();
    leslieAmp.gain.value = 1;
    this.organLeslieAmpGain = leslieAmp;
    vibDry.connect(leslieAmp);
    vibWet.connect(leslieAmp);

    const leslieHornFilter = ctx.createBiquadFilter();
    leslieHornFilter.type = 'lowpass';
    leslieHornFilter.frequency.value = 14000;
    leslieHornFilter.Q.value = 0.7;
    this.organLeslieHornFilter = leslieHornFilter;
    leslieAmp.connect(leslieHornFilter);

    const leslieLfo = ctx.createOscillator();
    leslieLfo.type = 'sine';
    leslieLfo.frequency.value = 0.85;
    const leslieAmpMod = ctx.createGain();
    leslieAmpMod.gain.value = 0;
    leslieLfo.connect(leslieAmpMod).connect(leslieAmp.gain);
    const leslieFilterMod = ctx.createGain();
    leslieFilterMod.gain.value = 0;
    leslieLfo.connect(leslieFilterMod).connect(leslieHornFilter.frequency);
    this.organLeslieLfo = leslieLfo;
    this.organLeslieAmpModGain = leslieAmpMod;
    this.organLeslieFilterModGain = leslieFilterMod;

    if (typeof ctx.createStereoPanner === 'function') {
      const lesliePan = ctx.createStereoPanner();
      lesliePan.pan.value = 0;
      const lesliePanMod = ctx.createGain();
      lesliePanMod.gain.value = 0;
      leslieLfo.connect(lesliePanMod).connect(lesliePan.pan);
      this.organLesliePan = lesliePan;
      this.organLesliePanModGain = lesliePanMod;

      const organMasterPan = ctx.createStereoPanner();
      organMasterPan.pan.value = 0;
      this.modulePanners.organ = organMasterPan;

      leslieHornFilter.connect(lesliePan);
      lesliePan.connect(organMasterPan);
      organMasterPan.connect(this.dryGain);
      organMasterPan.connect(this.reverbSendGain);
    } else {
      this.organLesliePan = null;
      this.organLesliePanModGain = null;
      leslieHornFilter.connect(this.dryGain);
      leslieHornFilter.connect(this.reverbSendGain);
    }
    leslieLfo.start();

    // Route organA & organB analysers through the shared Organ FX bus
    for (const oKey of ['organA', 'organB'] as const) {
      const an = this.analysers[oKey];
      if (an) {
        an.connect(organFxIn);
      }
    }

    this.applySettingsToGraph(ctx.currentTime, true);
    this.applyBusGainsToGraph(ctx.currentTime);
    this.updatePianoFilterCutoffs();
    this.updateOrganEffects();
    this.updateStringsEffects();
    this.updateSynthEffects();
  }

  private faderToGain(level: number, curve = 2.0): number {
    const norm = Math.max(0, Math.min(100, level)) / 100;
    return norm <= 0 ? 0 : Math.pow(norm, curve);
  }

  private spessaLevelToCc7(level: number, headroomScale = 0.76): number {
    // GM / SoundFont CC7 uses an internal quadratic curve; scale linearly by module headroom
    const norm = Math.max(0, Math.min(100, level)) / 100;
    if (norm <= 0) return 0;
    return Math.max(1, Math.min(127, Math.round(norm * 127 * headroomScale)));
  }

  private applySettingsToGraph(now: number, immediateReverb = false) {
    if (!this.ctx || !this.masterGain || !this.reverbSendGain || !this.dryGain || !this.audioSettings) {
      return;
    }
    this.lastSettingsReady = true;
    const settings = this.audioSettings;

    if (settings.masterVolume !== this.lastMasterVol) {
      this.lastMasterVol = settings.masterVolume;
      this.masterGain.gain.setTargetAtTime(this.faderToGain(settings.masterVolume, 1.85), now, 0.02);
    }
    if (settings.reverbMix !== this.lastMasterRevMix) {
      this.lastMasterRevMix = settings.reverbMix;
      const mix = settings.reverbMix / 100;
      this.reverbSendGain.gain.setTargetAtTime(mix * 0.65, now, 0.03);
      this.dryGain.gain.setTargetAtTime(1 - mix * 0.25, now, 0.03);
    }

    const compOn = settings.compressorEnabled ?? true;
    if (this.compressor && compOn !== this.lastCompEnabled) {
      this.lastCompEnabled = compOn;
      this.compressor.threshold.setTargetAtTime(compOn ? -12 : 0, now, 0.02);
      this.compressor.ratio.setTargetAtTime(compOn ? 2.5 : 1, now, 0.02);
    }

    const eqEnabled = settings.masterEqEnabled ?? true;
    const eqBands = settings.masterEqBands ?? [0, 0, 0, 0, 0, 0, 0, 0];
    const eqSig = `${eqEnabled ? 1 : 0}:${eqBands.join(',')}`;
    if (this.masterEqFilters.length === 8 && eqSig !== this.lastMasterEqSig) {
      this.lastMasterEqSig = eqSig;
      for (let i = 0; i < 8; i++) {
        const db = eqEnabled ? Math.max(-12, Math.min(12, Number(eqBands[i]) || 0)) : 0;
        this.masterEqFilters[i].gain.setTargetAtTime(db, now, 0.02);
      }
    }

    const revSig = `${settings.reverbDecay}:${settings.reverbType}`;
    if (revSig !== this.lastReverbSig) {
      const isFirst = this.lastReverbSig === '' || immediateReverb;
      this.lastReverbSig = revSig;
      if (this.reverbUpdateTimer !== null) {
        window.clearTimeout(this.reverbUpdateTimer);
        this.reverbUpdateTimer = null;
      }
      if (isFirst) {
        this.updateReverbParams(settings.reverbDecay, settings.reverbType);
      } else {
        this.reverbUpdateTimer = window.setTimeout(() => {
          this.reverbUpdateTimer = null;
          this.updateReverbParams(settings.reverbDecay, settings.reverbType);
        }, 120);
      }
    }

    const nextSink = settings.selectedAudioOutputId || 'default';
    if (nextSink !== this.currentSinkId) {
      void this.setAudioOutputDevice(nextSink);
    }
  }

  private isSynthVoiceModule(mod: ActiveVoice['module']): mod is 'synthA' | 'synthB' | 'synthC' {
    return mod === 'synthA' || mod === 'synthB' || mod === 'synthC';
  }

  private getSynthLayerSource(ch: 'A' | 'B' | 'C') {
    const s = this.synthState;
    const chState = ch === 'A' ? s.channelA : ch === 'B' ? s.channelB : s.channelC;
    const chKey: 'synthA' | 'synthB' | 'synthC' = ch === 'A' ? 'synthA' : ch === 'B' ? 'synthB' : 'synthC';
    const timbreId = chState.timbreId !== undefined ? chState.timbreId : ch === 'A' ? s.timbreId : '';
    const mode = chState.mode ?? (ch === 'A' ? s.mode : 'SAMPLES');
    const waveform = chState.waveform ?? (ch === 'A' ? s.waveform : 'Sample');
    const octaveShift = chState.octaveShift ?? s.octaveShift;
    const kbZone = chState.kbZone ?? s.kbZone;
    return {
      ch,
      chState,
      timbreId,
      mode,
      waveform,
      octaveShift,
      kbZone,
      spessaSlot: chKey as SpessaSlotKey,
      sstKey: chKey as SstBusKey,
      moduleTag: chKey as ActiveVoice['module'],
    };
  }

  private getActiveSstBus(key: SstBusKey): GainNode | undefined {
    const pair = this.sstBusPairs[key];
    if (pair) return pair[this.activeSstSlot[key]];
    return this.busGains[key];
  }

  private hasActiveVoicesOnSstNode(node?: GainNode): boolean {
    if (!node) return false;
    return this.activeVoices.some((v) => v.sstBus === node);
  }

  private applyBusGainsToGraph(now: number, programChanged = false) {
    if (!this.ctx || !this.pianoState || !this.synthState || !this.organState || !this.stringsState || !this.drumsState) {
      return;
    }
    this.lastBusReady = true;
    const piano = this.pianoState;
    const synth = this.synthState;
    const organ = this.organState;
    const strings = this.stringsState;
    const drums = this.drumsState;

    const anySolo = piano.solo || synth.solo || strings.solo;
    const pianoAudible = piano.on && (!anySolo || piano.solo);
    const organAudible = organ.on && !anySolo;
    const stringsAudible = strings.on && (!anySolo || strings.solo);
    const synthAudible = synth.on && (!anySolo || synth.solo);

    const progSig = this.masterState
      ? `${this.masterState.programBank}:${this.masterState.programNumber}:${this.masterState.programName}`
      : 'init';

    const updateSstModuleGain = (
      key: SstBusKey,
      timbreId: string,
      audible: boolean,
      targetGain: number
    ) => {
      const pair = this.sstBusPairs[key];
      if (!pair) {
        this.busGains[key]?.gain.setTargetAtTime(audible ? targetGain : 0, now, 0.015);
        return;
      }
      const nextSig = `${progSig}|${timbreId}|${audible ? 1 : 0}`;
      const prevSig = this.sstBusSig[key];
      let slot = this.activeSstSlot[key];
      if (
        prevSig !== undefined &&
        (programChanged || prevSig !== nextSig) &&
        this.hasActiveVoicesOnSstNode(pair[slot])
      ) {
        // SST: keep old slot's held/sustained voices ringing at their existing level; switch new notes to alternate slot
        slot = slot === 0 ? 1 : 0;
        this.activeSstSlot[key] = slot;
      }
      this.sstBusSig[key] = nextSig;
      pair[slot].gain.setTargetAtTime(audible ? targetGain : 0, now, 0.015);
    };

    updateSstModuleGain(
      'pianoA',
      piano.channelA.timbreId,
      Boolean(pianoAudible && piano.channelA.enabled),
      this.faderToGain(piano.channelA.level)
    );
    updateSstModuleGain(
      'pianoB',
      piano.channelB.timbreId,
      Boolean(pianoAudible && piano.channelB.enabled),
      this.faderToGain(piano.channelB.level)
    );
    const orgSrcA = this.getOrganChannelSource('A');
    const orgSrcB = this.getOrganChannelSource('B');
    updateSstModuleGain(
      'organA',
      orgSrcA.timbreId,
      Boolean(organAudible && organ.channelA.enabled),
      this.faderToGain(organ.channelA.level)
    );
    updateSstModuleGain(
      'organB',
      orgSrcB.timbreId,
      Boolean(organAudible && organ.channelB.enabled),
      this.faderToGain(organ.channelB.level)
    );
    updateSstModuleGain('strings', strings.timbreId, Boolean(stringsAudible), this.faderToGain(strings.level));

    const activeSynthChCount =
      (synth.channelA.enabled ? 1 : 0) +
      (synth.channelB.enabled ? 1 : 0) +
      (synth.channelC.enabled ? 1 : 0);
    const synthSumScale = activeSynthChCount <= 1 ? 0.95 : activeSynthChCount === 2 ? 0.78 : 0.64;

    const srcA = this.getSynthLayerSource('A');
    const srcB = this.getSynthLayerSource('B');
    const srcC = this.getSynthLayerSource('C');
    updateSstModuleGain(
      'synthA',
      `${srcA.timbreId}:${srcA.mode}:${srcA.waveform}`,
      Boolean(synthAudible && synth.channelA.enabled),
      this.faderToGain(synth.channelA.level) * synthSumScale
    );
    updateSstModuleGain(
      'synthB',
      `${srcB.timbreId}:${srcB.mode}:${srcB.waveform}`,
      Boolean(synthAudible && synth.channelB.enabled),
      this.faderToGain(synth.channelB.level) * synthSumScale
    );
    updateSstModuleGain(
      'synthC',
      `${srcC.timbreId}:${srcC.mode}:${srcC.waveform}`,
      Boolean(synthAudible && synth.channelC.enabled),
      this.faderToGain(synth.channelC.level) * synthSumScale
    );

    this.busGains.synthA?.gain.setTargetAtTime(1.0, now, 0.015);
    this.busGains.synthB?.gain.setTargetAtTime(1.0, now, 0.015);
    this.busGains.synthC?.gain.setTargetAtTime(1.0, now, 0.015);

    if (this.synthPanC) {
      this.synthPanC.pan.setTargetAtTime(
        Math.max(-1, Math.min(1, synth.channelC.pan / 50)),
        now,
        0.015
      );
    }

    const lp = this.audioSettings?.layerPan;
    const applyLayerPan = (key: keyof NonNullable<AudioMidiSettings['layerPan']>, val?: number) => {
      const p = this.modulePanners[key];
      if (p) {
        p.pan.setTargetAtTime(Math.max(-1, Math.min(1, (val ?? 0) / 50)), now, 0.015);
      }
    };
    applyLayerPan('pianoA', lp?.pianoA);
    applyLayerPan('pianoB', lp?.pianoB);
    applyLayerPan('strings', lp?.strings);
    applyLayerPan('synth', lp?.synth);
    applyLayerPan('organ', lp?.organ);
    applyLayerPan('pads', lp?.pads);

    this.busGains.drums?.gain.setTargetAtTime(
      drums.on ? this.faderToGain(drums.masterLevel) : 0,
      now,
      0.015
    );
  }

  private createImpulseResponse(
    ctx: AudioContext,
    durationSec: number,
    decay: number,
    type: AudioMidiSettings['reverbType'] = 'STAGE'
  ): AudioBuffer {
    const rate = ctx.sampleRate;
    const preDelaySec =
      type === 'CATHEDRAL' ? 0.036 : type === 'HALL' ? 0.024 : type === 'ROOM' ? 0.008 : 0.015;
    const preDelaySamples = Math.floor(rate * preDelaySec);
    const tailLength = Math.max(Math.floor(rate * 0.35), Math.floor(rate * durationSec));
    const totalLength = preDelaySamples + tailLength;
    const impulse = ctx.createBuffer(2, totalLength, rate);

    // Warm progressive HF damping + smooth diffuse onset avoids grainy white-noise artifacts
    const hfDamp = type === 'ROOM' ? 0.34 : type === 'STAGE' ? 0.44 : type === 'HALL' ? 0.52 : 0.58;
    const stepDecay = Math.exp((-decay * 3.1) / Math.max(1, tailLength));
    const fadeInSamples = Math.max(64, Math.floor(rate * 0.014));
    const earlyTapMs =
      type === 'ROOM'
        ? [5, 9, 14, 19, 24, 31]
        : type === 'STAGE'
        ? [8, 15, 22, 31, 41, 52]
        : [12, 23, 35, 48, 63, 79];

    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      // Stereo early reflections before the diffuse tail blooms
      for (let t = 0; t < earlyTapMs.length; t++) {
        const stereoJitterMs = ch === 0 ? 0 : (t % 2 === 0 ? 2.4 : -1.8);
        const idx = Math.floor(rate * ((earlyTapMs[t] + stereoJitterMs) / 1000));
        if (idx >= 0 && idx < totalLength) {
          const sign = (t + ch) % 2 === 0 ? 1 : -1;
          const amp = 0.22 * Math.pow(0.76, t);
          data[idx] += sign * amp;
          if (idx + 1 < totalLength) data[idx + 1] += sign * amp * 0.45;
        }
      }

      let env = 1.0;
      let lp = 0;
      let lp2 = 0;
      for (let i = 0; i < tailLength; i++) {
        const progress = i / tailLength;
        const atk = i < fadeInSamples ? i / fadeInSamples : 1.0;
        // Progressive smoothing as tail decays simulates natural air/wall high-frequency absorption
        const coeff = Math.min(0.92, hfDamp + progress * 0.36);
        const white = Math.random() * 2 - 1;
        lp = lp * coeff + white * (1 - coeff);
        lp2 = lp2 * 0.35 + lp * 0.65;
        data[preDelaySamples + i] += lp2 * env * atk * 0.85;
        env *= stepDecay;
      }
    }
    return impulse;
  }

  public syncState(params: {
    piano: PianoModuleState;
    synth: SynthModuleState;
    organ: OrganModuleState;
    strings: StringsModuleState;
    pads: ContinuousPadsModuleState;
    drums: DrumPadsModuleState;
    master: MasterProgramState;
    settings: AudioMidiSettings;
    timbres: TimbreItem[];
  }) {
    const prevPiano = this.pianoState;
    const prevSynth = this.synthState;
    const prevOrgan = this.organState;
    const prevStrings = this.stringsState;
    const prevPads = this.padsState;
    const prevDrums = this.drumsState;
    const prevMaster = this.masterState;
    const prevSettings = this.audioSettings;
    const prevTimbres = this.lastTimbresRef;

    const prevSynthOn = prevSynth?.on;
    const prevDrumsOn = prevDrums?.on;
    const prevArp = prevSynth?.arpRun;
    const prevArpRate = prevSynth?.arpRate;
    const prevBpm = prevMaster?.masterClockBpm;
    const programChanged = Boolean(
      prevMaster &&
        (prevMaster.programBank !== params.master.programBank ||
          prevMaster.programNumber !== params.master.programNumber)
    );

    this.pianoState = params.piano;
    this.synthState = params.synth;
    this.organState = params.organ;
    this.stringsState = params.strings;
    this.padsState = params.pads;
    this.drumsState = params.drums;
    this.masterState = params.master;
    this.audioSettings = params.settings;

    let changedPresets: TimbreItem[] = [];
    if (prevTimbres !== params.timbres) {
      const prevPresetIdx = new Map<string, number>();
      for (const [id, item] of this.timbresById.entries()) {
        prevPresetIdx.set(id, item.selectedSf2PresetIndex ?? 0);
      }
      this.lastTimbresRef = params.timbres;
      this.timbresById.clear();
      for (const t of params.timbres) {
        this.timbresById.set(t.id, t);
        if (
          prevPresetIdx.has(t.id) &&
          prevPresetIdx.get(t.id) !== (t.selectedSf2PresetIndex ?? 0)
        ) {
          changedPresets.push(t);
        }
      }
    }

    nativeAudioBridge.maybeAutoConnect(params.settings);
    const webDisabled = this.isWebEngineDisabled();
    if (webDisabled) {
      this.suspendWebEngineIfNeeded();
    }
    if (this.isNativeDesktopActive()) {
      for (const t of changedPresets) {
        const idx = t.selectedSf2PresetIndex ?? 0;
        const pInfo = t.sf2PresetInfos?.[idx];
        nativeAudioBridge.sendCommand({
          type: 'selectPreset',
          timbreId: t.id,
          presetIndex: idx,
          bank: pInfo ? (pInfo.isDrum ? 128 : pInfo.bankMSB ?? 0) : 0,
          program: pInfo?.program ?? idx,
        });
      }
      nativeAudioBridge.syncAudioConfiguration(params.settings);
      nativeAudioBridge.syncModuleStates({
        piano: params.piano,
        synth: params.synth,
        organ: params.organ,
        strings: params.strings,
        pads: params.pads,
        drums: params.drums,
        master: params.master,
      });
      const transferIfActive = (tid?: string) => {
        if (!tid) return;
        const item = this.timbresById.get(tid);
        if (item?.isUserImported) {
          void nativeAudioBridge.ensureTimbreTransferred(item, loadTimbreBinaryFromDB);
        }
      };
      transferIfActive(params.piano.channelA.timbreId);
      transferIfActive(params.piano.channelB.timbreId);
      transferIfActive(params.strings.timbreId);
      transferIfActive(params.synth.timbreId);
      transferIfActive(params.synth.channelA.timbreId);
      transferIfActive(params.synth.channelB.timbreId);
      transferIfActive(params.synth.channelC.timbreId);
      transferIfActive(params.organ.timbreId);
      transferIfActive(params.organ.channelA.timbreId);
      transferIfActive(params.organ.channelB.timbreId);
      transferIfActive(params.pads.timbreId);
      for (const pad of params.drums.pads) transferIfActive(pad.timbreId);

      if (prevSynthOn && !params.synth.on) {
        this.heldArpNotes.clear();
        this.syncArpeggiator();
      }
      if (prevDrumsOn && !params.drums.on) {
        this.stopAllDrumLoops();
      }
      if (
        prevArp !== params.synth.arpRun ||
        prevArpRate !== params.synth.arpRate ||
        prevBpm !== params.master.masterClockBpm
      ) {
        this.syncArpeggiator();
      }
      if (prevPads !== params.pads) {
        if (params.pads.on && params.pads.isPlaying && params.pads.timbreId) {
          if (
            !prevPads ||
            prevPads.selectedKey !== params.pads.selectedKey ||
            prevPads.isPlaying !== params.pads.isPlaying ||
            prevPads.on !== params.pads.on ||
            prevPads.timbreId !== params.pads.timbreId ||
            prevPads.addFifth !== params.pads.addFifth ||
            prevPads.addOctave !== params.pads.addOctave
          ) {
            nativeAudioBridge.sendCommand({
              type: 'startPad',
              key: params.pads.selectedKey,
              timbreId: params.pads.timbreId,
              addFifth: params.pads.addFifth,
              addOctave: params.pads.addOctave,
              level: params.pads.level,
              cutoff: params.pads.cutoff,
            });
          }
        } else if (prevPads?.isPlaying || prevPads?.on) {
          nativeAudioBridge.sendCommand({ type: 'stopPad' });
        }
      }
      return;
    }

    if (webDisabled) {
      return;
    }

    if (this.ctx && this.masterGain && this.reverbSendGain && this.dryGain) {
      const targetLatencySig = `${params.settings.latencyHint}:${params.settings.nativeSampleRate || 48000}`;
      if (this.activeLatencyConfigSig && targetLatencySig !== this.activeLatencyConfigSig) {
        void this.rebuildAudioContextForLatency();
        return;
      }

      const now = this.ctx.currentTime;

      if (!this.lastSettingsReady || prevSettings !== params.settings) {
        this.applySettingsToGraph(now);
      }
      if (!prevStrings || prevStrings !== params.strings) {
        this.updateStringsEffects();
      }

      // SST: Never hard-cut held/sustained voices when switching presets or toggling modules OFF;
      // only stop Synth arpeggiator timer so it stops spawning new notes.
      if (prevSynthOn && !params.synth.on) {
        this.heldArpNotes.clear();
        this.syncArpeggiator();
      }
      if (prevDrumsOn && !params.drums.on) {
        this.stopAllDrumLoops();
      } else if (
        params.drums.on &&
        this.drumLoopStops.size > 0 &&
        prevDrums?.pads !== params.drums.pads
      ) {
        for (const [padId, entry] of Array.from(this.drumLoopStops.entries())) {
          if (this.drumPresetPlaybackActive && this.drumPresetLoopPadIds.has(padId)) {
            continue;
          }
          const prevPad = prevDrums?.pads.find((p) => p.id === padId);
          const nextPad = params.drums.pads.find((p) => p.id === padId);
          if (nextPad) {
            if (prevPad && prevPad.timbreId !== nextPad.timbreId) {
              entry.stop();
              this.drumLoopStops.delete(padId);
              if (nextPad.loop) {
                void this.triggerDrumPad(padId, 0.92);
              }
              continue;
            }
            entry.setLoop(nextPad.loop);
            if (nextPad.loop) {
              entry.setTempo(nextPad.loopTempo ?? 120, nextPad.pitch);
            }
          }
        }
        this.syncDrumLoopPlayingFlag();
      }

      if (
        prevArp !== params.synth.arpRun ||
        prevArpRate !== params.synth.arpRate ||
        prevBpm !== params.master.masterClockBpm
      ) {
        this.syncArpeggiator();
      }

      // Real-time Solo / Bypass / Drums Master Level bus gating with SST preservation & Layer Pan
      if (
        !this.lastBusReady ||
        programChanged ||
        prevPiano !== params.piano ||
        prevSynth !== params.synth ||
        prevOrgan !== params.organ ||
        prevStrings !== params.strings ||
        prevDrums !== params.drums ||
        prevSettings?.layerPan !== params.settings.layerPan
      ) {
        this.applyBusGainsToGraph(now, programChanged);
      }
    }

    // Preload selected user-imported samples (only when timbres or active timbre IDs may have changed)
    if (
      prevTimbres !== params.timbres ||
      prevPiano?.channelA.timbreId !== params.piano.channelA.timbreId ||
      prevPiano?.channelB.timbreId !== params.piano.channelB.timbreId ||
      prevStrings?.timbreId !== params.strings.timbreId ||
      prevSynth?.timbreId !== params.synth.timbreId ||
      prevSynth?.channelA.timbreId !== params.synth.channelA.timbreId ||
      prevSynth?.channelB.timbreId !== params.synth.channelB.timbreId ||
      prevSynth?.channelC.timbreId !== params.synth.channelC.timbreId ||
      prevOrgan?.timbreId !== params.organ.timbreId ||
      prevOrgan?.channelA.timbreId !== params.organ.channelA.timbreId ||
      prevOrgan?.channelB.timbreId !== params.organ.channelB.timbreId ||
      prevPads?.timbreId !== params.pads.timbreId ||
      prevDrums?.pads !== params.drums.pads
    ) {
      const preloadIds = [
        params.piano.channelA.timbreId,
        params.piano.channelB.timbreId,
        params.strings.timbreId,
        params.synth.timbreId,
        params.synth.channelA.timbreId,
        params.synth.channelB.timbreId,
        params.synth.channelC.timbreId,
        params.organ.timbreId,
        params.organ.channelA.timbreId,
        params.organ.channelB.timbreId,
        params.pads.timbreId,
      ];
      let preloadSig = `${preloadIds.join('|')}|${params.timbres.length}`;
      for (let i = 0; i < params.drums.pads.length; i++) {
        const tid = params.drums.pads[i].timbreId;
        if (tid) preloadSig += `|${tid}`;
      }
      const hasPendingUncachedTimbre = preloadIds.some((tid) => {
        if (!tid) return false;
        const item = this.timbresById.get(tid);
        return Boolean(
          item?.isUserImported &&
            !this.sampleCache.has(tid) &&
            !this.npnoCache.has(tid) &&
            !this.loadedSoundBanks.has(tid) &&
            !this.loadingTimbres.has(tid)
        );
      });
      if (preloadSig !== this.lastPreloadSig || hasPendingUncachedTimbre) {
        this.lastPreloadSig = preloadSig;
        const checkPreload = (tid?: string) => {
          if (!tid) return;
          const item = this.timbresById.get(tid);
          if (
            item &&
            item.isUserImported &&
            !this.sampleCache.has(tid) &&
            !this.npnoCache.has(tid) &&
            !this.loadedSoundBanks.has(tid) &&
            !this.loadingTimbres.has(tid)
          ) {
            void this.preloadTimbreBinary(item);
          }
        };
        checkPreload(params.piano.channelA.timbreId);
        checkPreload(params.piano.channelB.timbreId);
        checkPreload(params.strings.timbreId);
        checkPreload(params.synth.timbreId);
        checkPreload(params.synth.channelA.timbreId);
        checkPreload(params.synth.channelB.timbreId);
        checkPreload(params.synth.channelC.timbreId);
        checkPreload(params.organ.timbreId);
        checkPreload(params.organ.channelA.timbreId);
        checkPreload(params.organ.channelB.timbreId);
        checkPreload(params.pads.timbreId);
        for (let i = 0; i < params.drums.pads.length; i++) {
          const tid = params.drums.pads[i].timbreId;
          if (!tid) continue;
          if (this.timbresById.has(tid)) {
            checkPreload(tid);
          } else if (!this.sampleCache.has(tid) && !this.loadingTimbres.has(tid)) {
            void this.ensureDrumPadSampleLoaded(tid);
          }
        }
      }
    }

    if (
      this.loadedSoundBanks.size > 0 &&
      (programChanged ||
        prevPiano !== params.piano ||
        prevSynth !== params.synth ||
        prevOrgan !== params.organ ||
        prevStrings !== params.strings ||
        prevPads !== params.pads ||
        prevSettings !== params.settings ||
        prevTimbres !== params.timbres)
    ) {
      this.syncSpessaChannels(programChanged);
    }

    // Update continuous pads only when pads state changed
    if (prevPads !== params.pads) {
      if (
        !prevPads ||
        prevPads.selectedKey !== params.pads.selectedKey ||
        prevPads.isPlaying !== params.pads.isPlaying ||
        prevPads.on !== params.pads.on ||
        prevPads.timbreId !== params.pads.timbreId ||
        prevPads.character !== params.pads.character ||
        prevPads.addFifth !== params.pads.addFifth ||
        prevPads.addOctave !== params.pads.addOctave ||
        (prevPads.shimmer > 0.05) !== (params.pads.shimmer > 0.05)
      ) {
        this.updateContinuousPadAudio();
      } else if (this.ctx && this.busGains.pads) {
        const now = this.ctx.currentTime;
        this.busGains.pads.gain.setTargetAtTime(
          params.pads.on && params.pads.isPlaying ? this.faderToGain(params.pads.level) * 0.52 : 0,
          now,
          0.04
        );
        if (this.currentPadFilter) {
          this.currentPadFilter.frequency.setTargetAtTime(
            this.computePadCutoffHz(params.pads.cutoff, params.pads.character),
            now,
            0.025
          );
        }
        const charAirOffset =
          params.pads.character === 'AIRY'
            ? 5.5
            : params.pads.character === 'SHIMMER'
            ? 6.5
            : params.pads.character === 'WARM'
            ? -2.0
            : params.pads.character === 'SUB OCT'
            ? -1.0
            : 0;
        const charRevOffset =
          params.pads.character === 'AIRY'
            ? 0.16
            : params.pads.character === 'SHIMMER'
            ? 0.28
            : 0;
        if (this.currentPadAirFilter) {
          const targetGain =
            (Math.max(0, Math.min(10, params.pads.shimmer)) / 10) * 9.0 + charAirOffset;
          this.currentPadAirFilter.gain.setTargetAtTime(targetGain, now, 0.03);
        }
        if (this.currentPadShimmerReverbGain) {
          const targetRev =
            (Math.max(0, Math.min(10, params.pads.shimmer)) / 10) * 0.55 + charRevOffset;
          this.currentPadShimmerReverbGain.gain.setTargetAtTime(targetRev, now, 0.03);
        }
        if (this.currentPadXfadeGain && this.currentPadDirectGain) {
          const normXfade = (Math.max(1, Math.min(8, params.pads.crossfadeTime)) - 1) / 7;
          this.currentPadXfadeGain.gain.setTargetAtTime(normXfade * 0.85, now, 0.03);
          this.currentPadDirectGain.gain.setTargetAtTime(1.0 - normXfade * 0.45, now, 0.03);
        }
      }
    }

    if (
      !prevSynth ||
      prevSynth !== params.synth ||
      prevPiano?.solo !== params.piano.solo ||
      prevStrings?.solo !== params.strings.solo
    ) {
      this.updateSynthEffects();
    }

    if (
      !prevSynth ||
      prevSynth.pulse !== params.synth.pulse ||
      prevSynth.channelB?.pulse !== params.synth.channelB?.pulse ||
      prevSynth.on !== params.synth.on ||
      prevSynth.solo !== params.synth.solo ||
      prevPiano?.solo !== params.piano.solo ||
      prevStrings?.solo !== params.strings.solo ||
      prevSynth.channelA?.enabled !== params.synth.channelA?.enabled ||
      prevSynth.channelB?.enabled !== params.synth.channelB?.enabled ||
      prevSynth.channelC?.enabled !== params.synth.channelC?.enabled
    ) {
      this.updateSynthPulse();
    }

    if (
      !prevPiano ||
      prevPiano !== params.piano ||
      prevSynth?.solo !== params.synth.solo ||
      prevStrings?.solo !== params.strings.solo ||
      prevSettings?.reverbMix !== params.settings.reverbMix
    ) {
      this.updatePianoFilterCutoffs();
    }

    if (!prevOrgan || prevOrgan !== params.organ) {
      this.updateOrganEffects();
      const drawbarsChanged =
        !prevOrgan ||
        prevOrgan.drawbars !== params.organ.drawbars ||
        prevOrgan.channelA.drawbars !== params.organ.channelA.drawbars ||
        prevOrgan.channelB.drawbars !== params.organ.channelB.drawbars;
      if (prevOrgan && drawbarsChanged) {
        const srcA = this.getOrganChannelSource('A');
        const srcB = this.getOrganChannelSource('B');
        for (const v of this.activeVoices) {
          if (v.module === 'organA' && v.organModel === srcA.model) {
            v.updateOrganTone?.(srcA.model, srcA.drawbars);
          } else if (v.module === 'organB' && v.organModel === srcB.model) {
            v.updateOrganTone?.(srcB.model, srcB.drawbars);
          }
        }
      }
    }
  }

  private stopModuleVoices(modules: ActiveVoice['module'][]) {
    for (let i = this.activeVoices.length - 1; i >= 0; i--) {
      if (modules.includes(this.activeVoices[i].module)) {
        this.activeVoices[i].stop(true);
        this.activeVoices.splice(i, 1);
      }
    }
  }

  private registerActiveVoice(voice: ActiveVoice) {
    if (!voice.midiInputId && this.currentSpawningMidiInputId) {
      voice.midiInputId = this.currentSpawningMidiInputId;
    }
    // 1. Prevent same-note stacking ("sem encavalar / sem embolar")
    const maxPerNote = voice.module === 'pianoA' || voice.module === 'pianoB' ? 2 : 1;
    let matchCount = 0;
    let oldestMatchIdx = -1;
    let oldestSustMatchIdx = -1;
    for (let i = 0; i < this.activeVoices.length; i++) {
      const v = this.activeVoices[i];
      if (v.module === voice.module && v.midi === voice.midi) {
        matchCount++;
        if (oldestMatchIdx < 0) oldestMatchIdx = i;
        if (v.sustained && oldestSustMatchIdx < 0) oldestSustMatchIdx = i;
      }
    }
    if (matchCount >= maxPerNote) {
      const dropMatchIdx = oldestSustMatchIdx >= 0 ? oldestSustMatchIdx : oldestMatchIdx;
      if (dropMatchIdx >= 0) {
        const [dup] = this.activeVoices.splice(dropMatchIdx, 1);
        dup?.stop(true);
      }
    }

    // 2. Smart musical voice stealing under MAX_VOICES ceiling
    while (this.activeVoices.length >= MAX_VOICES) {
      let dropIdx = this.activeVoices.findIndex(
        (v) =>
          v.sustained &&
          (v.module === 'pianoA' || v.module === 'pianoB' || this.isSynthVoiceModule(v.module))
      );
      if (dropIdx < 0) dropIdx = this.activeVoices.findIndex((v) => v.sustained);
      if (dropIdx < 0) dropIdx = 0;
      const [oldest] = this.activeVoices.splice(dropIdx, 1);
      oldest?.stop(true);
    }
    this.activeVoices.push(voice);
  }

  public updatePianoFilterCutoffs() {
    if (!this.ctx || !this.pianoState) return;
    const now = this.ctx.currentTime;
    this.updatePianoEffects();

    const toneScale = (tone?: PianoModuleState['channelA']['timbreTone']) =>
      tone === 'BRIGHT'
        ? 1.25
        : tone === 'SOFT'
        ? 0.65
        : tone === 'FELT'
        ? 0.36
        : tone === 'DYNO1'
        ? 1.15
        : tone === 'DYNO2'
        ? 1.35
        : 1.0;

    // Cutoff A (0..10): exponential map from 120 Hz to 20000 Hz
    if (this.pianoFilterA) {
      const cutA = Math.max(0, Math.min(10, this.pianoState.channelA.filterCutoff ?? 10));
      const baseA = cutA >= 9.95 ? 20000 : Math.max(120, Math.min(20000, 120 * Math.pow(20000 / 120, cutA / 10)));
      const freqA = Math.max(120, Math.min(20000, baseA * toneScale(this.pianoState.channelA.timbreTone)));
      this.pianoFilterA.frequency.setTargetAtTime(freqA, now, 0.015);
    }

    // Cutoff B (0..10): exponential map from 120 Hz to 20000 Hz
    if (this.pianoFilterB) {
      const cutB = Math.max(0, Math.min(10, this.pianoState.channelB.filterCutoff ?? 10));
      const baseB = cutB >= 9.95 ? 20000 : Math.max(120, Math.min(20000, 120 * Math.pow(20000 / 120, cutB / 10)));
      const freqB = Math.max(120, Math.min(20000, baseB * toneScale(this.pianoState.channelB.timbreTone)));
      this.pianoFilterB.frequency.setTargetAtTime(freqB, now, 0.015);
    }

    if (this.spessaSynth) {
      const cutA = Math.max(0, Math.min(10, this.pianoState.channelA.filterCutoff ?? 10));
      const cutB = Math.max(0, Math.min(10, this.pianoState.channelB.filterCutoff ?? 10));
      const feltScaleA = this.pianoState.channelA.timbreTone === 'FELT' ? 0.52 : 1.0;
      const feltScaleB = this.pianoState.channelB.timbreTone === 'FELT' ? 0.52 : 1.0;
      this.sendSpessaCC(this.activeSpessaChannel.pianoA, 74, (cutA / 10) * 127 * feltScaleA);
      this.sendSpessaCC(this.activeSpessaChannel.pianoB, 74, (cutB / 10) * 127 * feltScaleB);
      this.sendSpessaCC(this.activeSpessaChannel.pianoA, 67, this.pianoState.channelA.timbreTone === 'FELT' ? 112 : 0);
      this.sendSpessaCC(this.activeSpessaChannel.pianoB, 67, this.pianoState.channelB.timbreTone === 'FELT' ? 112 : 0);
    }
  }

  private buildOrganDriveCurve(amount: number): Float32Array<ArrayBuffer> {
    const k = Math.max(0, Math.min(1, amount)) * 14;
    const samples = 256;
    const curve = new Float32Array(new ArrayBuffer(samples * 4));
    const bias = 0.14 * Math.min(1, amount);
    const biasOffset = Math.tanh(bias);
    const norm = Math.tanh(1 + k + bias) - biasOffset || 1;
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1;
      curve[i] = k < 0.05 ? x : (Math.tanh(x * (1 + k) + bias) - biasOffset) / norm;
    }
    return curve;
  }

  private updateOrganEffects() {
    if (!this.ctx || !this.organState) return;
    const now = this.ctx.currentTime;
    const o = this.organState;

    // 0. Tube Overdrive Preamp
    if (this.organDriveShaper) {
      const driveAmt = Math.max(0, Math.min(10, o.overdrive ?? 0)) / 10;
      const rounded = Math.round(driveAmt * 25);
      if (rounded !== this.lastOrganDriveVal) {
        this.lastOrganDriveVal = rounded;
        const activeDrive = driveAmt > 0.03;
        this.organDriveShaper.oversample = activeDrive ? '2x' : 'none';
        this.organDriveShaper.curve = activeDrive ? this.buildOrganDriveCurve(driveAmt) : null;
      }
    }

    // 1. Organ Model Analog Voicing Filter
    const filterModel = o.channelA.enabled
      ? this.getOrganChannelSource('A').model
      : o.channelB.enabled
      ? this.getOrganChannelSource('B').model
      : this.getOrganChannelSource('A').model;
    if (this.organModelFilter) {
      if (filterModel === 'FARF') {
        this.organModelFilter.type = 'peaking';
        this.organModelFilter.frequency.setTargetAtTime(1650, now, 0.02);
        this.organModelFilter.Q.setTargetAtTime(1.35, now, 0.02);
        this.organModelFilter.gain.setTargetAtTime(4.2, now, 0.02);
      } else {
        this.organModelFilter.type = 'lowpass';
        this.organModelFilter.gain.setTargetAtTime(0, now, 0.02);
        const cutoff =
          filterModel === 'B3 BASS'
            ? 4200
            : filterModel === 'B3'
            ? 6800
            : filterModel === 'PIPE1'
            ? 9200
            : filterModel === 'VOX'
            ? 10600
            : 11800; // PIPE2
        const qVal = filterModel === 'VOX' ? 1.05 : 0.65;
        this.organModelFilter.frequency.setTargetAtTime(cutoff, now, 0.02);
        this.organModelFilter.Q.setTargetAtTime(qVal, now, 0.02);
      }
    }

    // 2. Scanner Vibrato / Chorus (V1-V3, C1-C3)
    if (this.organVibDryGain && this.organVibWetGain && this.organVibDepthGain && this.organVibLfo) {
      if (!o.vibChorusOn) {
        this.organVibDryGain.gain.setTargetAtTime(1.0, now, 0.015);
        this.organVibWetGain.gain.setTargetAtTime(0.0, now, 0.015);
        this.organVibDepthGain.gain.setTargetAtTime(0.0, now, 0.015);
      } else {
        const isChorus = o.vibChorusType.startsWith('C');
        const level = o.vibChorusType.endsWith('1') ? 1 : o.vibChorusType.endsWith('2') ? 2 : 3;
        const depthSec = level === 1 ? 0.00024 : level === 2 ? 0.00044 : 0.00068;
        this.organVibLfo.frequency.setTargetAtTime(6.65, now, 0.02);
        this.organVibDryGain.gain.setTargetAtTime(isChorus ? 0.62 : 0.0, now, 0.018);
        this.organVibWetGain.gain.setTargetAtTime(isChorus ? 0.56 : 1.0, now, 0.018);
        this.organVibDepthGain.gain.setTargetAtTime(depthSec, now, 0.018);
      }
    }

    // 3. Leslie Rotary Speaker (STOP / SLOW / FAST with mechanical rotor inertia)
    if (
      this.organLeslieLfo &&
      this.organLeslieAmpModGain &&
      this.organLeslieHornFilter &&
      this.organLeslieFilterModGain
    ) {
      if (o.rotarySpeed === 'STOP') {
        this.organLeslieLfo.frequency.setTargetAtTime(0.05, now, 0.25);
        this.organLeslieAmpModGain.gain.setTargetAtTime(0, now, 0.08);
        this.organLeslieHornFilter.frequency.setTargetAtTime(14000, now, 0.08);
        this.organLeslieFilterModGain.gain.setTargetAtTime(0, now, 0.08);
        this.organLesliePanModGain?.gain.setTargetAtTime(0, now, 0.08);
      } else if (o.rotarySpeed === 'SLOW') {
        this.organLeslieLfo.frequency.setTargetAtTime(0.82, now, 0.55);
        this.organLeslieAmpModGain.gain.setTargetAtTime(0.11, now, 0.1);
        this.organLeslieHornFilter.frequency.setTargetAtTime(5200, now, 0.08);
        this.organLeslieFilterModGain.gain.setTargetAtTime(750, now, 0.1);
        this.organLesliePanModGain?.gain.setTargetAtTime(0.48, now, 0.1);
      } else {
        // FAST Tremolo
        this.organLeslieLfo.frequency.setTargetAtTime(6.35, now, 0.45);
        this.organLeslieAmpModGain.gain.setTargetAtTime(0.22, now, 0.08);
        this.organLeslieHornFilter.frequency.setTargetAtTime(4800, now, 0.08);
        this.organLeslieFilterModGain.gain.setTargetAtTime(1450, now, 0.08);
        this.organLesliePanModGain?.gain.setTargetAtTime(0.82, now, 0.08);
      }
    }
  }

  public updatePianoEffects() {
    if (!this.ctx || !this.pianoState) return;
    const now = this.ctx.currentTime;

    const revA = (this.pianoState.channelA.reverbMix ?? this.pianoState.reverbMix ?? 35) / 100;
    const dMixA = (this.pianoState.channelA.delayMix ?? this.pianoState.delayMix ?? 15) / 100;
    const dTimeA = 0.1 + ((this.pianoState.channelA.delayTime ?? this.pianoState.delayTime ?? 4) / 10) * 0.7;

    if (this.pianoDelayMixGainA && this.pianoDelayNodeA && this.pianoReverbSendA) {
      this.pianoDelayMixGainA.gain.setTargetAtTime(dMixA * 0.65, now, 0.03);
      this.pianoDelayNodeA.delayTime.setTargetAtTime(dTimeA, now, 0.05);
      this.pianoReverbSendA.gain.setTargetAtTime(revA * 1.0, now, 0.03);
    }

    const revB = (this.pianoState.channelB.reverbMix ?? this.pianoState.reverbMix ?? 35) / 100;
    const dMixB = (this.pianoState.channelB.delayMix ?? this.pianoState.delayMix ?? 15) / 100;
    const dTimeB = 0.1 + ((this.pianoState.channelB.delayTime ?? this.pianoState.delayTime ?? 4) / 10) * 0.7;

    if (this.pianoDelayMixGainB && this.pianoDelayNodeB && this.pianoReverbSendB) {
      this.pianoDelayMixGainB.gain.setTargetAtTime(dMixB * 0.65, now, 0.03);
      this.pianoDelayNodeB.delayTime.setTargetAtTime(dTimeB, now, 0.05);
      this.pianoReverbSendB.gain.setTargetAtTime(revB * 1.0, now, 0.03);
    }

    if (this.spessaSynth) {
      const masterRevFactor = Math.max(0, Math.min(1, (this.audioSettings?.reverbMix ?? 28) / 100));
      this.sendSpessaCC(this.activeSpessaChannel.pianoA, 91, revA * masterRevFactor * 127);
      this.sendSpessaCC(this.activeSpessaChannel.pianoB, 91, revB * masterRevFactor * 127);
    }

    this.updatePianoChannelBPulse();
    this.updateSynthPulse();
  }

  private computeSynthFilterHz(freqVal: number): number {
    const clamped = Math.max(0, Math.min(10, freqVal));
    return 75 * Math.pow(18500 / 75, clamped / 10);
  }

  private buildSynthDriveCurve(amount: number): Float32Array<ArrayBuffer> {
    const k = Math.max(0, Math.min(1, amount)) * 18;
    const samples = 256;
    const curve = new Float32Array(new ArrayBuffer(samples * 4));
    const norm = Math.tanh(k) || 1;
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1;
      curve[i] = k < 0.05 ? x : Math.tanh(x * (1 + k)) / Math.max(1, norm * 0.85);
    }
    return curve;
  }

  private updateSynthEffects() {
    const s = this.synthState;
    if (!s) return;

    if (this.ctx) {
      const now = this.ctx.currentTime;

      // 1. Harmonic Drive (OSC CTRL when any enabled Synth layer is in SAMPLES mode)
      if (this.synthDriveShaper) {
        const anySamplesLayer = (['A', 'B', 'C'] as const).some((c) => {
          const src = this.getSynthLayerSource(c);
          return src.chState.enabled && src.mode === 'SAMPLES';
        });
        const driveAmt = anySamplesLayer ? Math.max(0, Math.min(10, s.oscCtrl)) / 10 : 0;
        const rounded = Math.round(driveAmt * 25);
        if (rounded !== this.lastSynthDriveVal) {
          this.lastSynthDriveVal = rounded;
          const activeDrive = driveAmt > 0.03;
          this.synthDriveShaper.oversample = activeDrive ? '2x' : 'none';
          this.synthDriveShaper.curve = activeDrive ? this.buildSynthDriveCurve(driveAmt) : null;
        }
      }

      // 2. Cascaded Filter (ON/OFF + LP24/LP12/HP24/BP12 + FREQ + RES)
      const baseFreq = this.computeSynthFilterHz(s.filterFreq);
      const resQ = 0.65 + (Math.max(0, Math.min(10, s.filterRes)) / 10) * 13.5;

      if (this.synthFilter1 && this.synthFilter2) {
        if (!s.filterOn) {
          this.synthFilter1.type = 'lowpass';
          this.synthFilter1.frequency.setTargetAtTime(22000, now, 0.015);
          this.synthFilter1.Q.setTargetAtTime(0.0001, now, 0.015);
          this.synthFilter2.type = 'lowpass';
          this.synthFilter2.frequency.setTargetAtTime(22000, now, 0.015);
          this.synthFilter2.Q.setTargetAtTime(0.0001, now, 0.015);
        } else if (s.filterType === 'LP12') {
          this.synthFilter1.type = 'lowpass';
          this.synthFilter1.frequency.setTargetAtTime(baseFreq, now, 0.015);
          this.synthFilter1.Q.setTargetAtTime(resQ, now, 0.015);
          this.synthFilter2.type = 'lowpass';
          this.synthFilter2.frequency.setTargetAtTime(22000, now, 0.015);
          this.synthFilter2.Q.setTargetAtTime(0.0001, now, 0.015);
        } else if (s.filterType === 'HP24') {
          this.synthFilter1.type = 'highpass';
          this.synthFilter1.frequency.setTargetAtTime(baseFreq, now, 0.015);
          this.synthFilter1.Q.setTargetAtTime(resQ * 0.72, now, 0.015);
          this.synthFilter2.type = 'highpass';
          this.synthFilter2.frequency.setTargetAtTime(baseFreq, now, 0.015);
          this.synthFilter2.Q.setTargetAtTime(resQ * 0.48, now, 0.015);
        } else if (s.filterType === 'BP12') {
          this.synthFilter1.type = 'bandpass';
          this.synthFilter1.frequency.setTargetAtTime(baseFreq, now, 0.015);
          this.synthFilter1.Q.setTargetAtTime(Math.max(0.9, resQ * 0.75), now, 0.015);
          this.synthFilter2.type = 'lowpass';
          this.synthFilter2.frequency.setTargetAtTime(22000, now, 0.015);
          this.synthFilter2.Q.setTargetAtTime(0.0001, now, 0.015);
        } else {
          // LP24: dual cascaded 12dB lowpass stages
          this.synthFilter1.type = 'lowpass';
          this.synthFilter1.frequency.setTargetAtTime(baseFreq, now, 0.015);
          this.synthFilter1.Q.setTargetAtTime(resQ * 0.85, now, 0.015);
          this.synthFilter2.type = 'lowpass';
          this.synthFilter2.frequency.setTargetAtTime(baseFreq, now, 0.015);
          this.synthFilter2.Q.setTargetAtTime(resQ * 0.52, now, 0.015);
        }
      }

      // 3. LFO (WF: TRI / SAW / SQR / S&H, RATE, MOD)
      const rateHz = 0.2 + Math.pow(Math.max(0, Math.min(10, s.lfoRate)) / 10, 1.45) * 14.8;
      const isSH = s.lfoWaveform === 'S&H';
      if (this.synthLfoOsc && this.synthLfoOscGain && this.synthShGain) {
        if (!isSH) {
          this.synthLfoOsc.type =
            s.lfoWaveform === 'SAW'
              ? 'sawtooth'
              : s.lfoWaveform === 'SQR'
              ? 'square'
              : 'triangle';
          this.synthLfoOsc.frequency.setTargetAtTime(rateHz, now, 0.02);
          this.synthLfoOscGain.gain.setTargetAtTime(1, now, 0.015);
          this.synthShGain.gain.setTargetAtTime(0, now, 0.015);
          if (this.synthShTimer !== null) {
            window.clearInterval(this.synthShTimer);
            this.synthShTimer = null;
          }
        } else {
          this.synthLfoOscGain.gain.setTargetAtTime(0, now, 0.015);
          this.synthShGain.gain.setTargetAtTime(1, now, 0.015);
          const stepMs = Math.max(40, Math.round(1000 / rateHz));
          if (this.synthShTimer === null || Math.abs(this.synthShRateHz - rateHz) > 0.25) {
            if (this.synthShTimer !== null) window.clearInterval(this.synthShTimer);
            this.synthShRateHz = rateHz;
            this.synthShTimer = window.setInterval(() => {
              if (!this.ctx || !this.synthShSource || !this.synthState) return;
              if (this.synthState.lfoModAmt <= 0.05 && this.synthState.vibratoMode === 'OFF') return;
              this.synthShSource.offset.setValueAtTime(Math.random() * 2 - 1, this.ctx.currentTime);
            }, stepMs);
          }
        }
      }

      if (this.synthFilterLfoGain) {
        const modNorm = Math.max(0, Math.min(10, s.lfoModAmt)) / 10;
        const lfoHzDepth = s.filterOn && modNorm > 0.005 ? baseFreq * 0.72 * modNorm : 0;
        this.synthFilterLfoGain.gain.setTargetAtTime(lfoHzDepth, now, 0.02);
      }

      // 4. Update live held Synth voices (DETUNE, VIBRATO, LFO MOD)
      for (const v of this.activeVoices) {
        if (this.isSynthVoiceModule(v.module)) {
          v.updateSynthLive?.();
        }
      }
    }

    // 5. Sync SoundFont Synth CCs on any active Synth A / B / C SoundFont slot
    if (this.spessaSynth) {
      const cutCc = s.filterOn ? (Math.max(0, Math.min(10, s.filterFreq)) / 10) * 127 : 127;
      const resCc = s.filterOn ? (Math.max(0, Math.min(10, s.filterRes)) / 10) * 127 : 0;
      const detCc = Math.min(
        127,
        (Math.max(0, Math.min(10, s.detune)) / 10) * 85 + s.unison * 14
      );
      const choCc = s.unison * 32;
      const portOn = s.voiceMode !== 'POLY' && s.glide > 0.08 ? 127 : 0;
      const portTime = (Math.max(0, Math.min(10, s.glide)) / 10) * 127;
      const vibCc =
        s.vibratoMode === 'ON'
          ? 56
          : s.vibratoMode === 'DLY'
          ? 36
          : s.vibratoMode === 'WHL'
          ? Math.round(this.modWheel * 127)
          : Math.round((Math.max(0, Math.min(10, s.lfoModAmt)) / 10) * 35);
      const atkCc = s.ampEnvelope === 'PAD' ? 92 : s.ampEnvelope === 'PLUCK' ? 12 : 20;
      const relCc = s.ampEnvelope === 'PAD' ? 96 : s.ampEnvelope === 'PLUCK' ? 38 : 64;

      for (const layerCh of ['A', 'B', 'C'] as const) {
        const src = this.getSynthLayerSource(layerCh);
        if (!src.timbreId || !this.loadedSoundBanks.has(src.timbreId)) continue;
        const ch = this.activeSpessaChannel[src.spessaSlot];
        this.sendSpessaCC(ch, 74, cutCc);
        this.sendSpessaCC(ch, 71, resCc);
        this.sendSpessaCC(ch, 94, detCc);
        this.sendSpessaCC(ch, 93, choCc);
        this.sendSpessaCC(ch, 65, portOn);
        this.sendSpessaCC(ch, 5, portTime);
        this.sendSpessaCC(ch, 1, vibCc);
        this.sendSpessaCC(ch, 73, atkCc);
        this.sendSpessaCC(ch, 72, relCc);
      }
    }
  }

  private updateSynthPulse() {
    if (!this.ctx || !this.synthState) return;
    const now = this.ctx.currentTime;
    const pulseVal = Math.max(0, Math.min(10, this.synthState.pulse ?? this.synthState.channelB?.pulse ?? 0));
    const anySolo = this.pianoState?.solo || this.synthState.solo || this.stringsState?.solo;
    const synthAudible = this.synthState.on && (!anySolo || this.synthState.solo);
    const active = pulseVal > 0.05 && synthAudible;

    const norm = pulseVal / 10;
    const rateHz = 1.6 + Math.pow(norm, 1.55) * 28.4; // 1.6 Hz .. 30.0 Hz fast rhythmic chopper
    // Gated chopper depth: scales from 0.26 up to 0.50 for full rhythmic gate punch at max
    const depth = active ? 0.26 + norm * 0.24 : 0;
    const baseGain = active ? 1.0 - depth : 1.0;

    if (this.synthPulseGain && this.synthPulseLfoGain) {
      if (active) {
        if (!this.synthPulseWave) {
          const imag = new Float32Array([0, 1.0, 0, 0.42, 0, 0.25, 0, 0.16, 0, 0.10, 0, 0.06]);
          const real = new Float32Array(imag.length);
          this.synthPulseWave = this.ctx.createPeriodicWave(real, imag, { disableNormalization: false });
        }
        if (!this.synthPulseLfoOsc) {
          const osc = this.ctx.createOscillator();
          osc.setPeriodicWave(this.synthPulseWave);
          osc.frequency.setValueAtTime(rateHz, now);
          osc.connect(this.synthPulseLfoGain);
          try {
            osc.start(now);
          } catch {
            // ignore
          }
          this.synthPulseLfoOsc = osc;
        } else {
          this.synthPulseLfoOsc.frequency.setTargetAtTime(rateHz, now, 0.02);
        }
        this.synthPulseGain.gain.setTargetAtTime(baseGain, now, 0.02);
        this.synthPulseLfoGain.gain.setTargetAtTime(depth, now, 0.02);
      } else {
        this.synthPulseLfoGain.gain.setTargetAtTime(0, now, 0.015);
        this.synthPulseGain.gain.setTargetAtTime(1.0, now, 0.02);
        if (this.synthPulseLfoOsc) {
          const oldOsc = this.synthPulseLfoOsc;
          this.synthPulseLfoOsc = null;
          try {
            oldOsc.stop(now + 0.05);
            oldOsc.onended = () => {
              try {
                oldOsc.disconnect();
              } catch {
                // ignore
              }
            };
          } catch {
            // ignore
          }
        }
      }
    }

    const spessaSynthLayers = (['A', 'B', 'C'] as const)
      .map((c) => this.getSynthLayerSource(c))
      .filter((src) => Boolean(src.timbreId && this.loadedSoundBanks.has(src.timbreId)));
    const spessaSynthActive = active && Boolean(this.spessaSynth) && spessaSynthLayers.length > 0;

    if (spessaSynthActive) {
      if (this.spessaSynthPulseTimer === null) {
        this.spessaSynthPulsePhase = 0;
        this.spessaSynthPulseLastMs = performance.now();
        this.spessaSynthPulseTimer = window.setInterval(() => {
          if (!this.synthState || !this.spessaSynth) return;
          const pVal = Math.max(0, Math.min(10, this.synthState.pulse ?? this.synthState.channelB?.pulse ?? 0));
          if (pVal <= 0.05 || !this.synthState.on) return;
          const tNow = performance.now();
          const dt = Math.min(0.08, Math.max(0, (tNow - this.spessaSynthPulseLastMs) / 1000));
          this.spessaSynthPulseLastMs = tNow;
          const n = pVal / 10;
          const hz = 1.6 + Math.pow(n, 1.55) * 28.4;
          const d = 0.26 + n * 0.24;
          const b = 1.0 - d;
          this.spessaSynthPulsePhase = (this.spessaSynthPulsePhase + dt * hz * Math.PI * 2) % (Math.PI * 2);
          const w = this.spessaSynthPulsePhase;
          const rawShape =
            Math.sin(w) + 0.42 * Math.sin(3 * w) + 0.25 * Math.sin(5 * w) + 0.16 * Math.sin(7 * w);
          const normShape = Math.max(-1, Math.min(1, rawShape * 0.85));
          const modFactor = Math.max(0.01, Math.min(1, b + d * normShape));

          for (const layerCh of ['A', 'B', 'C'] as const) {
            const src = this.getSynthLayerSource(layerCh);
            if (!src.timbreId || !this.loadedSoundBanks.has(src.timbreId)) continue;
            const ch = this.activeSpessaChannel[src.spessaSlot];
            if (!this.activeVoices.some((v) => v.spessaCh === ch)) continue;
            this.sendSpessaCC(ch, 11, Math.round(modFactor * 127));
          }
        }, 30);
      }
    } else {
      if (this.spessaSynthPulseTimer !== null) {
        window.clearInterval(this.spessaSynthPulseTimer);
        this.spessaSynthPulseTimer = null;
      }
      if (this.spessaSynth && this.synthState) {
        for (const src of spessaSynthLayers) {
          const ch = this.activeSpessaChannel[src.spessaSlot];
          this.sendSpessaCC(ch, 11, 127);
        }
      }
    }
  }

  private updatePianoChannelBPulse() {
    if (!this.ctx || !this.pianoState) return;
    const now = this.ctx.currentTime;
    const pulseVal = Math.max(0, Math.min(10, this.pianoState.channelB.pulse ?? 0));
    const anySolo = this.pianoState.solo || this.synthState?.solo || this.stringsState?.solo;
    const pianoBAudible =
      this.pianoState.on && (!anySolo || this.pianoState.solo) && this.pianoState.channelB.enabled;
    const active = pulseVal > 0.05 && pianoBAudible;

    const norm = pulseVal / 10;
    const rateHz = 1.6 + Math.pow(norm, 1.25) * 14.4; // 1.6 Hz .. 16.0 Hz
    const depth = active ? 0.24 + norm * 0.25 : 0;
    const baseGain = active ? 1.0 - depth : 1.0;

    if (this.pianoPulseGainB && this.pianoPulseLfoGainB) {
      if (active) {
        if (!this.pianoPulseWaveB) {
          const imag = new Float32Array([0, 1.0, 0, 0.36, 0, 0.16, 0, 0.06]);
          const real = new Float32Array(imag.length);
          this.pianoPulseWaveB = this.ctx.createPeriodicWave(real, imag, { disableNormalization: false });
        }
        if (!this.pianoPulseLfoOscB) {
          const osc = this.ctx.createOscillator();
          osc.setPeriodicWave(this.pianoPulseWaveB);
          osc.frequency.setValueAtTime(rateHz, now);
          osc.connect(this.pianoPulseLfoGainB);
          try {
            osc.start(now);
          } catch {
            // ignore
          }
          this.pianoPulseLfoOscB = osc;
        } else {
          this.pianoPulseLfoOscB.frequency.setTargetAtTime(rateHz, now, 0.02);
        }
        this.pianoPulseGainB.gain.setTargetAtTime(baseGain, now, 0.02);
        this.pianoPulseLfoGainB.gain.setTargetAtTime(depth, now, 0.02);
      } else {
        this.pianoPulseLfoGainB.gain.setTargetAtTime(0, now, 0.015);
        this.pianoPulseGainB.gain.setTargetAtTime(1.0, now, 0.02);
        if (this.pianoPulseLfoOscB) {
          const oldOsc = this.pianoPulseLfoOscB;
          this.pianoPulseLfoOscB = null;
          try {
            oldOsc.stop(now + 0.05);
            oldOsc.onended = () => {
              try {
                oldOsc.disconnect();
              } catch {
                // ignore
              }
            };
          } catch {
            // ignore
          }
        }
      }
    }

    const spessaBActive =
      active && Boolean(this.spessaSynth) && this.loadedSoundBanks.has(this.pianoState.channelB.timbreId);

    if (spessaBActive) {
      if (this.spessaPulseTimerB === null) {
        this.spessaPulsePhase = 0;
        this.spessaPulseLastMs = performance.now();
        this.spessaPulseTimerB = window.setInterval(() => {
          if (!this.pianoState || !this.spessaSynth) return;
          const ch = this.activeSpessaChannel.pianoB;
          if (!this.activeVoices.some((v) => v.spessaCh === ch)) return;
          const pVal = Math.max(0, Math.min(10, this.pianoState.channelB.pulse ?? 0));
          if (pVal <= 0.05 || !this.pianoState.on || !this.pianoState.channelB.enabled) return;
          const tNow = performance.now();
          const dt = Math.min(0.08, Math.max(0, (tNow - this.spessaPulseLastMs) / 1000));
          this.spessaPulseLastMs = tNow;
          const n = pVal / 10;
          const hz = 1.6 + Math.pow(n, 1.25) * 14.4;
          const d = 0.24 + n * 0.25;
          const b = 1.0 - d;
          this.spessaPulsePhase = (this.spessaPulsePhase + dt * hz * Math.PI * 2) % (Math.PI * 2);
          const w = this.spessaPulsePhase;
          const rawShape = Math.sin(w) + 0.36 * Math.sin(3 * w) + 0.16 * Math.sin(5 * w);
          const normShape = Math.max(-1, Math.min(1, rawShape * 0.88));
          const modFactor = Math.max(0.02, Math.min(1, b + d * normShape));

          this.sendSpessaCC(ch, 11, Math.round(modFactor * 127));
        }, 34);
      }
    } else {
      if (this.spessaPulseTimerB !== null) {
        window.clearInterval(this.spessaPulseTimerB);
        this.spessaPulseTimerB = null;
      }
      if (this.spessaSynth && this.pianoState && this.loadedSoundBanks.has(this.pianoState.channelB.timbreId)) {
        const ch = this.activeSpessaChannel.pianoB;
        this.sendSpessaCC(ch, 11, 127);
      }
    }
  }

  private sendSpessaCC(ch: number, cc: number, val: number) {
    if (!this.spessaSynth) return;
    const clamped = Math.max(0, Math.min(127, Math.round(val)));
    const key = `${ch}:${cc}`;
    if (this.spessaCCCache.get(key) === clamped) return;
    this.spessaCCCache.set(key, clamped);
    this.spessaSynth.controllerChange(
      ch,
      cc as Parameters<WorkletSynthesizer['controllerChange']>[1],
      clamped
    );
  }

  private hasActiveVoicesOnSpessaChannel(ch: number): boolean {
    if (this.activeVoices.some((v) => v.spessaCh === ch)) return true;
    return this.activePadSpessaNotes.length > 0 && this.activePadSpessaCh === ch;
  }

  private allocateSpessaChannel(currentCh: number, slotKey: SpessaSlotKey): number {
    if (!this.hasActiveVoicesOnSpessaChannel(currentCh)) {
      return currentCh;
    }
    const assigned = new Set<number>(Object.values(this.activeSpessaChannel));
    let nextCh = -1;
    // 1. Prefer completely free channel not currently assigned to another module
    for (let ch = 0; ch < 16; ch++) {
      if (!assigned.has(ch) && !this.hasActiveVoicesOnSpessaChannel(ch)) {
        nextCh = ch;
        break;
      }
    }
    // 2. Fallback to any idle channel
    if (nextCh < 0) {
      for (let ch = 0; ch < 16; ch++) {
        if (ch !== currentCh && !this.hasActiveVoicesOnSpessaChannel(ch)) {
          nextCh = ch;
          break;
        }
      }
    }
    // 3. Fallback to least-loaded channel (different from currentCh)
    if (nextCh < 0) {
      let bestCount = Infinity;
      for (let ch = 0; ch < 16; ch++) {
        if (ch === currentCh) continue;
        const count = this.activeVoices.filter((v) => v.spessaCh === ch).length;
        if (count < bestCount) {
          bestCount = count;
          nextCh = ch;
        }
      }
    }
    if (nextCh < 0) return currentCh;

    this.activeSpessaChannel[slotKey] = nextCh;
    this.spessaChannelPatchSig.delete(nextCh);
    // Clear cached CCs on newly allocated channel so all bank/volume/filter settings resend cleanly
    for (const k of Array.from(this.spessaCCCache.keys())) {
      if (k.startsWith(`${nextCh}:`)) this.spessaCCCache.delete(k);
    }
    return nextCh;
  }

  private syncSpessaChannels(programChanged = false) {
    const synth = this.spessaSynth;
    if (!synth || !this.pianoState || this.loadedSoundBanks.size === 0) return;

    const anySolo = this.pianoState.solo || this.synthState.solo || this.stringsState.solo;
    const pianoAudible = this.pianoState.on && (!anySolo || this.pianoState.solo);
    const organAudible = this.organState.on && !anySolo;
    const stringsAudible = this.stringsState.on && (!anySolo || this.stringsState.solo);
    const synthAudible = this.synthState.on && (!anySolo || this.synthState.solo);

    const reverbCc = Math.max(0, Math.min(100, this.audioSettings?.reverbMix ?? 28)) * 1.27;
    const orgSrcA = this.getOrganChannelSource('A');
    const orgSrcB = this.getOrganChannelSource('B');

    const synthSrcA = this.getSynthLayerSource('A');
    const synthSrcB = this.getSynthLayerSource('B');
    const synthSrcC = this.getSynthLayerSource('C');

    const slotConfigs: Array<{ key: SpessaSlotKey; timbreId: string; level: number }> = [
      {
        key: 'pianoA',
        timbreId: this.pianoState.channelA.timbreId,
        level: pianoAudible && this.pianoState.channelA.enabled ? this.pianoState.channelA.level : 0,
      },
      {
        key: 'pianoB',
        timbreId: this.pianoState.channelB.timbreId,
        level: pianoAudible && this.pianoState.channelB.enabled ? this.pianoState.channelB.level : 0,
      },
      {
        key: 'organA',
        timbreId: orgSrcA.timbreId,
        level: organAudible && this.organState.channelA.enabled ? this.organState.channelA.level : 0,
      },
      {
        key: 'organB',
        timbreId: orgSrcB.timbreId,
        level: organAudible && this.organState.channelB.enabled ? this.organState.channelB.level : 0,
      },
      {
        key: 'strings',
        timbreId: this.stringsState.timbreId,
        level: stringsAudible ? this.stringsState.level : 0,
      },
      {
        key: 'synthA',
        timbreId: synthSrcA.timbreId,
        level: synthAudible && this.synthState.channelA.enabled ? this.synthState.channelA.level : 0,
      },
      {
        key: 'synthB',
        timbreId: synthSrcB.timbreId,
        level: synthAudible && this.synthState.channelB.enabled ? this.synthState.channelB.level : 0,
      },
      {
        key: 'synthC',
        timbreId: synthSrcC.timbreId,
        level: synthAudible && this.synthState.channelC.enabled ? this.synthState.channelC.level : 0,
      },
      {
        key: 'pads',
        timbreId: this.padsState.timbreId,
        level: this.padsState.on && this.padsState.isPlaying ? this.padsState.level : 0,
      },
    ];

    for (const slot of slotConfigs) {
      let ch = this.activeSpessaChannel[slot.key];
      const bank = this.loadedSoundBanks.get(slot.timbreId);
      if (!bank || bank.presets.length === 0) {
        // If module switched away from SoundFont (to .npno/.nsmp4 or disabled) while notes ring on ch,
        // allocate a fresh channel for future SoundFonts and let old notes ring out naturally!
        if (this.hasActiveVoicesOnSpessaChannel(ch)) {
          this.allocateSpessaChannel(ch, slot.key);
        } else {
          this.sendSpessaCC(ch, 7, 0);
        }
        continue;
      }

      const timbre = this.timbresById.get(slot.timbreId);
      const presetIdx = Math.max(0, Math.min(timbre?.selectedSf2PresetIndex ?? 0, bank.presets.length - 1));
      const preset = bank.presets[presetIdx];
      const sig = `${slot.timbreId}:${presetIdx}:${bank.bankOffset}`;
      const patchChanged = this.spessaChannelPatchSig.get(ch) !== sig;
      const muteDropping = slot.level === 0 && (this.spessaCCCache.get(`${ch}:7`) ?? 0) > 0;

      if (
        (patchChanged || programChanged || muteDropping) &&
        this.spessaChannelPatchSig.has(ch) &&
        this.hasActiveVoicesOnSpessaChannel(ch)
      ) {
        ch = this.allocateSpessaChannel(ch, slot.key);
      }

      if (this.spessaChannelPatchSig.get(ch) !== sig) {
        this.spessaChannelPatchSig.set(ch, sig);
        synth.midiChannels[ch]?.setDrums(Boolean(preset.isDrum));
        const effectiveMsb = preset.isDrum
          ? bank.bankOffset
          : Math.min(127, (preset.bankMSB ?? 0) + bank.bankOffset);
        synth.controllerChange(ch, 0, effectiveMsb);
        synth.controllerChange(ch, 32, preset.bankLSB ?? 0);
        synth.programChange(ch, preset.program ?? 0);
        this.spessaCCCache.set(`${ch}:0`, effectiveMsb);
        this.spessaCCCache.set(`${ch}:32`, preset.bankLSB ?? 0);
      }

      const spessaHeadroom = slot.key === 'pads' ? 0.64 : 0.76;
      this.sendSpessaCC(ch, 7, this.spessaLevelToCc7(slot.level, spessaHeadroom));
      if (slot.key !== 'pianoA' && slot.key !== 'pianoB') {
        this.sendSpessaCC(ch, 91, reverbCc);
      }
    }

    if (this.pianoState) {
      const cutA = Math.max(0, Math.min(10, this.pianoState.channelA.filterCutoff ?? 10));
      const cutB = Math.max(0, Math.min(10, this.pianoState.channelB.filterCutoff ?? 10));
      const feltA = this.pianoState.channelA.timbreTone === 'FELT';
      const feltB = this.pianoState.channelB.timbreTone === 'FELT';
      const strResBoost = this.pianoState.stringRes ? 16 : 0;
      const masterRevFactor = Math.max(0, Math.min(1, (this.audioSettings?.reverbMix ?? 28) / 100));
      const revA = Math.max(0, Math.min(100, this.pianoState.channelA.reverbMix ?? this.pianoState.reverbMix ?? 35));
      const revB = Math.max(0, Math.min(100, this.pianoState.channelB.reverbMix ?? this.pianoState.reverbMix ?? 35));
      this.sendSpessaCC(this.activeSpessaChannel.pianoA, 74, (cutA / 10) * 127 * (feltA ? 0.52 : 1));
      this.sendSpessaCC(this.activeSpessaChannel.pianoB, 74, (cutB / 10) * 127 * (feltB ? 0.52 : 1));
      this.sendSpessaCC(this.activeSpessaChannel.pianoA, 67, feltA ? 112 : 0);
      this.sendSpessaCC(this.activeSpessaChannel.pianoB, 67, feltB ? 112 : 0);
      this.sendSpessaCC(this.activeSpessaChannel.pianoA, 72, this.pianoState.softRelease ? 88 : 64);
      this.sendSpessaCC(this.activeSpessaChannel.pianoB, 72, this.pianoState.softRelease ? 88 : 64);
      this.sendSpessaCC(
        this.activeSpessaChannel.pianoA,
        91,
        Math.min(127, (revA / 100) * masterRevFactor * 127 + strResBoost)
      );
      this.sendSpessaCC(
        this.activeSpessaChannel.pianoB,
        91,
        Math.min(127, (revB / 100) * masterRevFactor * 127 + strResBoost)
      );
    }
    if (this.stringsState) {
      this.sendSpessaCC(this.activeSpessaChannel.strings, 93, (this.stringsState.chorusLevel / 3) * 127);
    }
    if (this.organState) {
      const vibCc = this.organState.vibChorusOn ? 75 : 0;
      this.sendSpessaCC(this.activeSpessaChannel.organA, 93, vibCc);
      this.sendSpessaCC(this.activeSpessaChannel.organB, 93, vibCc);
    }
    if (this.padsState) {
      this.sendSpessaCC(
        this.activeSpessaChannel.pads,
        74,
        (Math.max(0, Math.min(10, this.padsState.cutoff)) / 10) * 127
      );
    }
    this.updateSynthEffects();
  }

  private updateStringsEffects() {
    if (!this.ctx || !this.stringsState) return;
    const now = this.ctx.currentTime;
    const st = this.stringsState;

    if (this.stringsFilter) {
      const brightNorm = Math.max(0, Math.min(10, st.brightness ?? 7)) / 10;
      const modeScale =
        st.ensembleMode === 'CHAMBER'
          ? 0.92
          : st.ensembleMode === 'SOLO'
          ? 1.08
          : st.ensembleMode === 'SYNTH STR'
          ? 1.15
          : 1.0;
      const cutoff = Math.min(19500, (1400 + Math.pow(brightNorm, 1.35) * 14500) * modeScale);
      this.stringsFilter.frequency.setTargetAtTime(cutoff, now, 0.025);
      this.stringsFilter.Q.setTargetAtTime(st.ensembleMode === 'SYNTH STR' ? 1.1 : 0.65, now, 0.025);
    }

    if (this.stringsChorusWetGain && this.stringsChorusDepthL && this.stringsChorusDepthR && this.stringsChorusLfo) {
      const chorusLv = st.chorusLevel ?? 0;
      const ensBonus = st.ensembleMode === 'SYMPHONIC' ? 0.16 : st.ensembleMode === 'SYNTH STR' ? 0.22 : 0;
      const wet = chorusLv === 0 ? ensBonus : Math.min(0.68, 0.18 + chorusLv * 0.14 + ensBonus);
      const depth = chorusLv === 0 && ensBonus === 0 ? 0 : 0.0018 + chorusLv * 0.0014;
      const rateHz = chorusLv === 3 ? 0.72 : chorusLv === 2 ? 0.56 : 0.42;

      this.stringsChorusLfo.frequency.setTargetAtTime(rateHz, now, 0.04);
      this.stringsChorusDepthL.gain.setTargetAtTime(depth, now, 0.03);
      this.stringsChorusDepthR.gain.setTargetAtTime(-depth * 0.95, now, 0.03);
      this.stringsChorusWetGain.gain.setTargetAtTime(wet, now, 0.03);
    }
  }

  private applyReverbImpulse(
    ctx: AudioContext,
    decay: number,
    type: AudioMidiSettings['reverbType']
  ) {
    if (!this.reverbNode) return;
    this.lastReverbSig = `${decay}:${type}`;
    const mult = type === 'CATHEDRAL' ? 1.5 : type === 'HALL' ? 1.2 : type === 'ROOM' ? 0.6 : 1.0;
    const durationSec = decay * mult;
    this.reverbNode.buffer = this.createImpulseResponse(ctx, durationSec, 2.2, type);

    if (nativeAudioBridge.isTauriRuntime()) {
      const seq = ++this.reverbSimdSeq;
      const targetConvolver = this.reverbNode;
      void nativeAudioBridge
        .generateReverbIrSimd(ctx.sampleRate, durationSec, 2.2, type)
        .then((res) => {
          if (!res || seq !== this.reverbSimdSeq || this.reverbNode !== targetConvolver) return;
          if (this.ctx !== ctx || ctx.state === 'closed') return;
          const ir = ctx.createBuffer(2, res.left.length, ctx.sampleRate);
          ir.getChannelData(0).set(res.left);
          ir.getChannelData(1).set(res.right);
          targetConvolver.buffer = ir;
        });
    }
  }

  public updateReverbParams(decay: number, type: AudioMidiSettings['reverbType']) {
    if (!this.ctx || !this.reverbNode) return;
    this.applyReverbImpulse(this.ctx, decay, type);
  }

  public unloadTimbre(id: string) {
    const bgTimer = this.npnoBackgroundTimers.get(id);
    if (bgTimer !== undefined) {
      window.clearTimeout(bgTimer);
      this.npnoBackgroundTimers.delete(id);
    }
    this.sampleCache.delete(id);
    this.sampleCacheBytes.delete(id);
    this.npnoCache.delete(id);
    const hadBank = this.loadedSoundBanks.delete(id);
    if (hadBank && this.spessaSynth) {
      try {
        void this.spessaSynth.soundBankManager.deleteSoundBank(id).catch(() => {});
      } catch {
        // ignore if bank already removed
      }
      for (const [ch, sig] of Array.from(this.spessaChannelPatchSig.entries())) {
        if (sig.startsWith(`${id}:`)) {
          this.spessaChannelPatchSig.delete(ch);
        }
      }
    }
    nativeAudioBridge.markTimbreUnloaded(id);
  }

  private getProtectedTimbreIds(keepId = ''): Set<string> {
    const activeIds = new Set<string>();
    if (keepId) activeIds.add(keepId);
    if (this.pianoState?.channelA.timbreId) activeIds.add(this.pianoState.channelA.timbreId);
    if (this.pianoState?.channelB.timbreId) activeIds.add(this.pianoState.channelB.timbreId);
    if (this.stringsState?.timbreId) activeIds.add(this.stringsState.timbreId);
    if (this.synthState?.timbreId) activeIds.add(this.synthState.timbreId);
    if (this.synthState?.channelA.timbreId) activeIds.add(this.synthState.channelA.timbreId);
    if (this.synthState?.channelB.timbreId) activeIds.add(this.synthState.channelB.timbreId);
    if (this.synthState?.channelC.timbreId) activeIds.add(this.synthState.channelC.timbreId);
    if (this.organState?.timbreId) activeIds.add(this.organState.timbreId);
    if (this.organState?.channelA.timbreId) activeIds.add(this.organState.channelA.timbreId);
    if (this.organState?.channelB.timbreId) activeIds.add(this.organState.channelB.timbreId);
    if (this.padsState?.timbreId) activeIds.add(this.padsState.timbreId);
    if (this.drumsState?.pads) {
      for (const p of this.drumsState.pads) {
        if (p.timbreId) activeIds.add(p.timbreId);
      }
    }
    for (const v of this.activeVoices) {
      if (v.timbreId) activeIds.add(v.timbreId);
    }
    return activeIds;
  }

  private estimateRegionsBytes(regions: CachedSampleRegion[]): number {
    let total = 0;
    for (const r of regions) {
      total += r.buffer.length * r.buffer.numberOfChannels * 4;
    }
    return total;
  }

  private estimateNpnoBytes(entry: {
    fileBytes: Uint8Array;
    decodedStrokes: Map<number, CachedSampleRegion>;
  }): number {
    let total = entry.fileBytes.byteLength;
    for (const s of entry.decodedStrokes.values()) {
      total += s.buffer.length * s.buffer.numberOfChannels * 4;
    }
    return total;
  }

  private getTotalPcmCacheBytes(): number {
    let total = 0;
    for (const b of this.sampleCacheBytes.values()) total += b;
    for (const e of this.npnoCache.values()) total += this.estimateNpnoBytes(e);
    return total;
  }

  private pruneAudioCaches(keepId: string) {
    const protectedIds = this.getProtectedTimbreIds(keepId);

    // 1. Cap loaded SoundBanks in SpessaSynth WASM heap (max 4, keeping all active/ringing)
    if (this.loadedSoundBanks.size > 4) {
      for (const id of Array.from(this.loadedSoundBanks.keys())) {
        if (this.loadedSoundBanks.size <= 4) break;
        if (protectedIds.has(id)) continue;
        this.loadedSoundBanks.delete(id);
        if (this.spessaSynth) {
          try {
            void this.spessaSynth.soundBankManager.deleteSoundBank(id).catch(() => {});
          } catch {
            // ignore
          }
        }
        for (const [ch, sig] of Array.from(this.spessaChannelPatchSig.entries())) {
          if (sig.startsWith(`${id}:`)) this.spessaChannelPatchSig.delete(ch);
        }
      }
    }

    // 2. Cap .npno caches (max 2 to keep RAM lean)
    if (this.npnoCache.size > 2) {
      for (const id of Array.from(this.npnoCache.keys())) {
        if (this.npnoCache.size <= 2) break;
        if (protectedIds.has(id)) continue;
        const bgTimer = this.npnoBackgroundTimers.get(id);
        if (bgTimer !== undefined) {
          window.clearTimeout(bgTimer);
          this.npnoBackgroundTimers.delete(id);
        }
        this.npnoCache.delete(id);
      }
    }

    // 3. Enforce unified 200 MB PCM budget across sampleCache & npnoCache
    let totalBytes = this.getTotalPcmCacheBytes();
    if (totalBytes > MAX_PCM_CACHE_BYTES) {
      for (const id of Array.from(this.sampleCache.keys())) {
        if (totalBytes <= MAX_PCM_CACHE_BYTES) break;
        if (protectedIds.has(id)) continue;
        const freed = this.sampleCacheBytes.get(id) || 0;
        this.sampleCache.delete(id);
        this.sampleCacheBytes.delete(id);
        totalBytes -= freed;
      }
    }
    if (totalBytes > MAX_PCM_CACHE_BYTES) {
      for (const id of Array.from(this.npnoCache.keys())) {
        if (totalBytes <= MAX_PCM_CACHE_BYTES) break;
        if (protectedIds.has(id)) continue;
        const entry = this.npnoCache.get(id);
        const freed = entry ? this.estimateNpnoBytes(entry) : 0;
        const bgTimer = this.npnoBackgroundTimers.get(id);
        if (bgTimer !== undefined) {
          window.clearTimeout(bgTimer);
          this.npnoBackgroundTimers.delete(id);
        }
        this.npnoCache.delete(id);
        totalBytes -= freed;
      }
    }
  }

  private resampleFloat32Linear(src: Float32Array, fromRate: number, toRate: number): Float32Array {
    if (src.length === 0 || fromRate === toRate) return src;
    const ratio = fromRate / toRate;
    const outLen = Math.max(1, Math.round(src.length / ratio));
    const out = new Float32Array(outLen);
    const maxIdx = src.length - 1;
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos);
      const i1 = i0 < maxIdx ? i0 + 1 : maxIdx;
      const frac = pos - i0;
      out[i] = src[i0] + (src[i1] - src[i0]) * frac;
    }
    return out;
  }

  private buildNpnoDecodedRegion(
    ctx: AudioContext,
    stroke: NpnoStrokeMeta,
    pcmLeft: Float32Array,
    pcmRight?: Float32Array,
    decayDbPerSec?: number
  ): CachedSampleRegion {
    const channels = pcmRight ? 2 : 1;
    let buf: AudioBuffer;
    try {
      buf = ctx.createBuffer(channels, pcmLeft.length, 35002);
      buf.getChannelData(0).set(pcmLeft);
      if (pcmRight) {
        buf.getChannelData(1).set(pcmRight);
      }
    } catch {
      const targetRate = ctx.sampleRate || 48000;
      const resampledL = this.resampleFloat32Linear(pcmLeft, 35002, targetRate);
      const resampledR = pcmRight
        ? this.resampleFloat32Linear(pcmRight, 35002, targetRate)
        : undefined;
      buf = ctx.createBuffer(channels, resampledL.length, targetRate);
      buf.getChannelData(0).set(resampledL);
      if (resampledR) {
        buf.getChannelData(1).set(resampledR);
      }
    }
    const loopStart = stroke.loopLenFrames > 0 ? stroke.loopStartFrame / 35002 : undefined;
    const loopEnd =
      stroke.loopLenFrames > 0 ? (stroke.loopStartFrame + stroke.loopLenFrames) / 35002 : undefined;
    return {
      rootMidi: stroke.rootMidi,
      velMin: stroke.velMin,
      velMax: stroke.velMax,
      buffer: buf,
      loopStart,
      loopEnd,
      gainLinear: stroke.gainLinear,
      decayDbPerSec,
    };
  }

  private async decodeNpnoBatchWithSimd(
    ctx: AudioContext,
    fileBytes: Uint8Array,
    index: NpnoIndexData,
    strokes: NpnoStrokeMeta[],
    targetMap: Map<number, CachedSampleRegion>
  ): Promise<void> {
    if (strokes.length === 0) return;

    if (nativeAudioBridge.isTauriRuntime()) {
      try {
        const strokeByIndex = new Map<number, NpnoStrokeMeta>();
        const jobs: NpnoStrokeDecodeJob[] = [];

        for (const stroke of strokes) {
          strokeByIndex.set(stroke.index, stroke);
          const slice = extractNpnoStrokeSlice(fileBytes, index, stroke);
          jobs.push({
            strokeIndex: stroke.index,
            channels: index.channels,
            frames: stroke.frames,
            blocks: stroke.blocks,
            seeds0: [
              stroke.seeds[0][0] ?? 0,
              stroke.seeds[0][1] ?? 0,
              stroke.seeds[0][2] ?? 0,
              stroke.seeds[0][3] ?? 0,
            ],
            seeds1: [
              stroke.seeds[1][0] ?? 0,
              stroke.seeds[1][1] ?? 0,
              stroke.seeds[1][2] ?? 0,
              stroke.seeds[1][3] ?? 0,
            ],
            loopLenFrames: stroke.loopLenFrames,
            decayRaw: stroke.decayRaw,
            audioBase64: nativeAudioBridge.uint8ArrayToBase64(slice),
          });
        }

        const decodedBatch = await nativeAudioBridge.decodeNpnoStrokesSimd(jobs);
        if (decodedBatch && ctx.state !== 'closed') {
          for (const res of decodedBatch) {
            const stroke = strokeByIndex.get(res.strokeIndex);
            if (!stroke) continue;
            const left = nativeAudioBridge.decodeBase64ToFloat32(res.leftBase64);
            const right = res.rightBase64
              ? nativeAudioBridge.decodeBase64ToFloat32(res.rightBase64)
              : undefined;
            targetMap.set(
              stroke.index,
              this.buildNpnoDecodedRegion(ctx, stroke, left, right, res.decayDbPerSec)
            );
          }
          if (targetMap.size >= strokes.length) return;
        }
      } catch {
        // Fallback to local TypeScript decoder below
      }
    }

    for (const stroke of strokes) {
      if (!targetMap.has(stroke.index)) {
        targetMap.set(stroke.index, this.decodeSingleNpnoStroke(ctx, fileBytes, index, stroke));
      }
    }
  }

  private decodeSingleNpnoStroke(
    ctx: AudioContext,
    fileBytes: Uint8Array,
    index: NpnoIndexData,
    stroke: NpnoStrokeMeta
  ): CachedSampleRegion {
    const decoded = decodeNpnoStroke(fileBytes, index, stroke);
    return this.buildNpnoDecodedRegion(
      ctx,
      stroke,
      decoded.pcmLeft,
      decoded.pcmRight,
      decoded.decayDbPerSec
    );
  }

  public async preloadTimbreBinary(item: TimbreItem): Promise<void> {
    if (this.isNativeDesktopActive()) {
      await nativeAudioBridge.ensureTimbreTransferred(item, loadTimbreBinaryFromDB);
      return;
    }
    if (this.isWebEngineDisabled()) {
      return;
    }
    if (
      !item.isUserImported ||
      this.sampleCache.has(item.id) ||
      this.npnoCache.has(item.id) ||
      this.loadedSoundBanks.has(item.id)
    ) {
      return;
    }
    const existing = this.loadingPromises.get(item.id);
    if (existing) return existing;

    this.loadingTimbres.add(item.id);
    const task = (async () => {
      try {
        const ctx = await this.ensureContext(this.audioSettings?.latencyHint || 'interactive');
        if (!ctx) return;
        const binary = await loadTimbreBinaryFromDB(item.id);
        if (!binary) return;

        if (item.format === 'wav' || item.format === 'flac') {
          const decoded = await decodeAudioDataSafe(ctx, binary);
          const regions = [{ rootMidi: item.rootMidi ?? 60, buffer: decoded }];
          this.sampleCache.set(item.id, regions);
          this.sampleCacheBytes.set(item.id, this.estimateRegionsBytes(regions));
          this.pruneAudioCaches(item.id);
        } else if (item.format === 'sfz') {
          const regions = await decodeSfzBundleToAudioBuffers(binary, ctx, decodeAudioDataSafe);
          if (regions.length > 0) {
            this.sampleCache.set(item.id, regions);
            this.sampleCacheBytes.set(item.id, this.estimateRegionsBytes(regions));
            this.pruneAudioCaches(item.id);
          }
        } else if (item.format === 'sf2' || item.format === 'sf3') {
          const meta = await parseSoundBankMetadata(binary);
          const synth = await this.ensureSpessaSynth();
          if (synth && meta.presets.length > 0) {
            const usedOffsets = new Set<number>();
            for (const existing of this.loadedSoundBanks.values()) {
              usedOffsets.add(existing.bankOffset);
            }
            let bankOffset = 0;
            while (usedOffsets.has(bankOffset) && bankOffset < 126) {
              bankOffset++;
            }
            await synth.soundBankManager.addSoundBank(binary, item.id, bankOffset);
            this.loadedSoundBanks.set(item.id, { bankOffset, presets: meta.presets });
            for (const [ch, sig] of Array.from(this.spessaChannelPatchSig.entries())) {
              if (sig.startsWith(`${item.id}:`)) this.spessaChannelPatchSig.delete(ch);
            }
            this.pruneAudioCaches(item.id);
            this.syncSpessaChannels();
          }
        } else if (item.format === 'npno') {
          try {
            const fileBytes = new Uint8Array(binary);
            const index = parseNpnoIndex(binary);
            const decodedStrokes = new Map<number, CachedSampleRegion>();
            // Pre-decode core anchor notes across 4 octaves immediately for zero-latency stage attack
            const anchorNotes = [36, 43, 48, 52, 55, 60, 64, 67, 72, 76, 79, 84];
            const anchorStrokes: NpnoStrokeMeta[] = [];
            const seenAnchorIds = new Set<number>();
            for (const midi of anchorNotes) {
              const root = index.keyMap[midi];
              if (root !== 0xff) {
                const strokes = index.attackByRoot.get(root);
                const loudest = strokes?.[0];
                if (loudest && !seenAnchorIds.has(loudest.index)) {
                  seenAnchorIds.add(loudest.index);
                  anchorStrokes.push(loudest);
                }
              }
            }
            await this.decodeNpnoBatchWithSimd(ctx, fileBytes, index, anchorStrokes, decodedStrokes);
            this.npnoCache.set(item.id, { fileBytes, index, decodedStrokes });
            this.pruneAudioCaches(item.id);
            this.scheduleNpnoBackgroundDecode(item.id, ctx);
          } catch {
            // Fallback to embedded WAV scan if non-standard CNSP
            const parsed = await parseTimbreFile(binary, item.format, ctx);
            if (parsed.regions.length > 0) {
              const regions: CachedSampleRegion[] = parsed.regions
                .filter((r) => r.pcmFloat32 && r.pcmFloat32.length > 0)
                .map((r) => {
                  const safeRate = Math.max(8000, Math.min(96000, r.sampleRate || 44100));
                  const buf = ctx.createBuffer(1, r.pcmFloat32!.length, safeRate);
                  buf.getChannelData(0).set(r.pcmFloat32!);
                  return { rootMidi: r.originalPitch || 60, buffer: buf, loopStart: r.loopStart, loopEnd: r.loopEnd };
                });
              if (regions.length > 0) {
                this.sampleCache.set(item.id, regions);
                this.sampleCacheBytes.set(item.id, this.estimateRegionsBytes(regions));
                this.pruneAudioCaches(item.id);
              }
            }
          }
        } else {
          // Nord .nsmp / .nsmp3 / .nsmp4: decode all zones via native Nord decoder
          const parsed = await parseTimbreFile(binary, item.format, ctx);
          const regions: CachedSampleRegion[] = [];
          for (const r of parsed.regions) {
            if (r.pcmFloat32 && r.pcmFloat32.length > 0) {
              const safeRate = Math.max(8000, Math.min(96000, r.sampleRate || 44100));
              const chCount = r.pcmRightFloat32 ? 2 : 1;
              const buf = ctx.createBuffer(chCount, r.pcmFloat32.length, safeRate);
              buf.getChannelData(0).set(r.pcmFloat32);
              if (r.pcmRightFloat32) {
                buf.getChannelData(1).set(r.pcmRightFloat32);
              }
              regions.push({
                rootMidi: r.originalPitch || 60,
                lowKey: r.lowKey,
                highKey: r.highKey,
                velMin: r.velMin,
                velMax: r.velMax,
                buffer: buf,
                loopStart: r.loopStart,
                loopEnd: r.loopEnd,
                gainLinear: r.gainLinear,
                detuneCents: r.detuneCents,
              });
            }
          }
          if (regions.length > 0) {
            this.sampleCache.set(item.id, regions);
            this.sampleCacheBytes.set(item.id, this.estimateRegionsBytes(regions));
            this.pruneAudioCaches(item.id);
          }
        }
      } catch {
        // Ignore if custom container cannot be decoded
      } finally {
        this.loadingTimbres.delete(item.id);
        this.loadingPromises.delete(item.id);
      }
    })();

    this.loadingPromises.set(item.id, task);
    return task;
  }

  private scheduleNpnoBackgroundDecode(timbreId: string, ctx: AudioContext) {
    const existingTimer = this.npnoBackgroundTimers.get(timbreId);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      this.npnoBackgroundTimers.delete(timbreId);
    }

    const cached = this.npnoCache.get(timbreId);
    if (!cached) return;

    // Decode only primary velocity layer across core keyboard range (max 28 strokes);
    // remaining layers & extreme notes decode lazily on demand (~0.3ms) to protect RAM/CPU.
    const queue = [...cached.index.attackStrokes]
      .filter(
        (s) =>
          !cached.decodedStrokes.has(s.index) &&
          s.layer === 0 &&
          s.rootMidi >= 36 &&
          s.rootMidi <= 84
      )
      .sort((a, b) => Math.abs(a.rootMidi - 60) - Math.abs(b.rootMidi - 60))
      .slice(0, 28);

    if (queue.length === 0) return;

    let cursor = 0;
    const step = () => {
      this.npnoBackgroundTimers.delete(timbreId);
      const entry = this.npnoCache.get(timbreId);
      if (!entry || !this.getProtectedTimbreIds().has(timbreId)) return;

      const startMs = performance.now();
      while (cursor < queue.length && performance.now() - startMs < 4) {
        const stroke = queue[cursor++];
        if (!entry.decodedStrokes.has(stroke.index)) {
          try {
            entry.decodedStrokes.set(
              stroke.index,
              this.decodeSingleNpnoStroke(ctx, entry.fileBytes, entry.index, stroke)
            );
          } catch {
            // ignore corrupted stroke
          }
        }
      }

      if (cursor < queue.length && entry.decodedStrokes.size < MAX_NPNO_DECODED_STROKES) {
        const tId = window.setTimeout(step, 28);
        this.npnoBackgroundTimers.set(timbreId, tId);
      }
    };

    const tId = window.setTimeout(step, 45);
    this.npnoBackgroundTimers.set(timbreId, tId);
  }

  private readAnalyserRms(an?: AnalyserNode): number {
    if (!an) return 0;
    const len = an.fftSize;
    if (this.meterData.length !== len) {
      this.meterData = new Float32Array(len);
      this.meterByteData = new Uint8Array(len);
    }
    let sum = 0;
    if (typeof an.getFloatTimeDomainData === 'function') {
      an.getFloatTimeDomainData(this.meterData);
      for (let i = 0; i < len; i++) {
        const v = this.meterData[i];
        sum += v * v;
      }
      const rms = Math.sqrt(sum / len);
      return Math.min(1, rms * 3.6);
    }
    an.getByteTimeDomainData(this.meterByteData);
    for (let i = 0; i < len; i++) {
      const sample = (this.meterByteData[i] - 128) / 128;
      sum += sample * sample;
    }
    const rms = Math.sqrt(sum / len);
    return Math.min(1, rms * 3.6);
  }

  public isMeterIdle(): boolean {
    if (this.isNativeDesktopActive()) return false;
    if (!this.ctx || this.ctx.state !== 'running') return true;
    if (
      this.activeVoices.length > 0 ||
      this.activePadStopCallbacks.length > 0 ||
      this.activePadSpessaNotes.length > 0 ||
      this.drumLoopStops.size > 0
    ) {
      return false;
    }
    return performance.now() - this.lastMeterWakeAt > 4500;
  }

  public getMeterLevel(key: MeterKey): number {
    if (this.isNativeDesktopActive()) {
      const m = nativeAudioBridge.getStatus().meters[key];
      return typeof m === 'number' ? Math.max(0, Math.min(1, m)) : 0;
    }
    if (!this.ctx || this.ctx.state !== 'running') return 0;
    const busLevel = this.readAnalyserRms(this.analysers[key]);
    if (this.loadedSoundBanks.size === 0) return busLevel;
    const spessaChMap: Partial<Record<MeterKey, number>> = {
      pianoA: this.activeSpessaChannel.pianoA,
      pianoB: this.activeSpessaChannel.pianoB,
      organA: this.activeSpessaChannel.organA,
      organB: this.activeSpessaChannel.organB,
      strings: this.activeSpessaChannel.strings,
      synthA: this.activeSpessaChannel.synthA,
      synthB: this.activeSpessaChannel.synthB,
      synthC: this.activeSpessaChannel.synthC,
      pads: this.activeSpessaChannel.pads,
    };
    const spessaCh = spessaChMap[key];
    const spessaLevel = spessaCh !== undefined ? this.readAnalyserRms(this.spessaMeterAnalysers[spessaCh]) : 0;
    return Math.max(busLevel, spessaLevel);
  }

  /* ---------------- NOTE TRIGGERING ---------------- */

  public noteOn(midi: number, velocity = 0.8, midiChannel = 0, midiInputId = 'all'): Promise<void> | void {
    if (this.isNativeDesktopActive()) {
      this.triggerNoteOnNative(midi, velocity, midiChannel, midiInputId);
      return;
    }
    if (this.isWebEngineDisabled()) {
      nativeAudioBridge.maybeAutoConnect(this.audioSettings);
      return;
    }
    this.pendingNoteOffs.delete(midi);
    if (this.ctx && this.ctx.state === 'running') {
      this.triggerNoteOnWithContext(this.ctx, midi, velocity, midiChannel, midiInputId);
      return;
    }

    return this.ensureContext(this.audioSettings?.latencyHint || 'interactive').then((ctx) => {
      if (!ctx) return;
      const releasedBeforeReady = this.pendingNoteOffs.delete(midi);
      if (releasedBeforeReady) {
        this.notifyNoteActivity(midi, false);
        return;
      }
      this.triggerNoteOnWithContext(ctx, midi, velocity, midiChannel, midiInputId);
    });
  }

  private triggerNoteOnNative(midi: number, velocity: number, midiChannel: number, midiInputId = 'all') {
    const vel = this.shapeVelocity(velocity);
    this.notifyNoteActivity(midi, true);

    if (this.splitNoteCapture) {
      const cb = this.splitNoteCapture;
      this.splitNoteCapture = null;
      cb(midi);
      return;
    }

    if (!this.masterState || !this.pianoState) return;
    const splitStart = this.masterState.splitStartNote ?? 48;
    const splitEnd = this.masterState.splitEndNote ?? this.masterState.splitNote ?? 84;
    const anySolo = this.pianoState.solo || this.synthState.solo || this.stringsState.solo;
    const devIds = this.audioSettings?.midiInputIds;

    const drumCh = this.audioSettings.midiChannels.drums;
    if (
      midiChannel > 0 &&
      this.drumsState.on &&
      this.channelMatches(midiChannel, drumCh) &&
      this.deviceMatches(midiInputId, devIds?.drums)
    ) {
      const pad = this.drumsState.pads.find((p) => p.midiNote === midi);
      if (pad) {
        void this.triggerDrumPad(pad.id, vel);
        if (drumCh > 0) return;
      }
    }

    const emitNative = (module: NativeModuleSlot, shiftedMidi: number) => {
      nativeAudioBridge.sendCommand({
        type: 'noteOn',
        module,
        midi: shiftedMidi,
        velocity: vel,
        midiChannel,
      });
      this.nativeActiveNotes.push({
        rawMidi: midi,
        shiftedMidi,
        midiInputId: midiInputId !== 'all' ? midiInputId : undefined,
        module,
        sustained: false,
      });
    };

    if (
      this.pianoState.on &&
      this.pianoState.channelA.enabled &&
      this.pianoState.channelA.timbreId &&
      (!anySolo || this.pianoState.solo) &&
      this.channelMatches(midiChannel, this.audioSettings.midiChannels.pianoA) &&
      this.deviceMatches(midiInputId, devIds?.pianoA) &&
      zoneContainsMidi(this.pianoState.channelA.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
    ) {
      emitNative('pianoA', midi + this.pianoState.channelA.octaveShift * 12);
    }

    if (
      this.pianoState.on &&
      this.pianoState.channelB.enabled &&
      this.pianoState.channelB.timbreId &&
      (!anySolo || this.pianoState.solo) &&
      this.channelMatches(midiChannel, this.audioSettings.midiChannels.pianoB) &&
      this.deviceMatches(midiInputId, devIds?.pianoB) &&
      zoneContainsMidi(this.pianoState.channelB.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
    ) {
      emitNative('pianoB', midi + this.pianoState.channelB.octaveShift * 12);
    }

    if (this.organState.on && !anySolo) {
      const orgSrcA = this.getOrganChannelSource('A');
      const orgSrcB = this.getOrganChannelSource('B');
      const orgChA = this.audioSettings.midiChannels.organA ?? this.audioSettings.midiChannels.organ;
      const orgChB = this.audioSettings.midiChannels.organB ?? this.audioSettings.midiChannels.organ;
      const orgInA = devIds?.organA ?? devIds?.organ;
      const orgInB = devIds?.organB ?? devIds?.organ;
      if (
        this.organState.channelA.enabled &&
        this.channelMatches(midiChannel, orgChA) &&
        this.deviceMatches(midiInputId, orgInA) &&
        zoneContainsMidi(orgSrcA.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
      ) {
        emitNative('organA', midi + orgSrcA.octaveShift * 12);
      }
      if (
        this.organState.channelB.enabled &&
        this.channelMatches(midiChannel, orgChB) &&
        this.deviceMatches(midiInputId, orgInB) &&
        zoneContainsMidi(orgSrcB.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
      ) {
        emitNative('organB', midi + orgSrcB.octaveShift * 12);
      }
    }

    if (
      this.stringsState.on &&
      this.stringsState.timbreId &&
      (!anySolo || this.stringsState.solo) &&
      this.channelMatches(midiChannel, this.audioSettings.midiChannels.strings) &&
      this.deviceMatches(midiInputId, devIds?.strings) &&
      zoneContainsMidi(this.stringsState.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
    ) {
      emitNative('strings', midi + this.stringsState.octaveShift * 12);
    }

    if (this.synthState.on && (!anySolo || this.synthState.solo)) {
      const synthChMap = {
        A: this.audioSettings.midiChannels.synthA ?? this.audioSettings.midiChannels.synth,
        B: this.audioSettings.midiChannels.synthB ?? this.audioSettings.midiChannels.synth,
        C: this.audioSettings.midiChannels.synthC ?? this.audioSettings.midiChannels.synth,
      } as const;
      const synthInMap = {
        A: devIds?.synthA ?? devIds?.synth,
        B: devIds?.synthB ?? devIds?.synth,
        C: devIds?.synthC ?? devIds?.synth,
      } as const;

      if (this.synthState.arpRun) {
        const anyZoneMatches = (['A', 'B', 'C'] as const).some((ch) => {
          const src = this.getSynthLayerSource(ch);
          return (
            src.chState.enabled &&
            this.channelMatches(midiChannel, synthChMap[ch]) &&
            this.deviceMatches(midiInputId, synthInMap[ch]) &&
            zoneContainsMidi(src.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
          );
        });
        if (anyZoneMatches) {
          this.heldArpNotes.add(midi);
          this.syncArpeggiator();
        }
      } else {
        for (const ch of ['A', 'B', 'C'] as const) {
          const src = this.getSynthLayerSource(ch);
          if (
            src.chState.enabled &&
            this.channelMatches(midiChannel, synthChMap[ch]) &&
            this.deviceMatches(midiInputId, synthInMap[ch]) &&
            (src.timbreId || src.mode === 'ANALOG' || src.waveform !== 'Sample') &&
            zoneContainsMidi(src.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
          ) {
            emitNative(src.moduleTag as NativeModuleSlot, midi + src.octaveShift * 12);
          }
        }
      }
    }
  }

  private triggerNoteOnWithContext(
    ctx: AudioContext,
    midi: number,
    velocity: number,
    midiChannel: number,
    midiInputId = 'all'
  ) {
    const vel = this.shapeVelocity(velocity);
    this.notifyNoteActivity(midi, true);

    if (this.splitNoteCapture) {
      const cb = this.splitNoteCapture;
      this.splitNoteCapture = null;
      cb(midi);
      return;
    }

    if (!this.masterState || !this.pianoState) return;

    const splitStart = this.masterState.splitStartNote ?? 48;
    const splitEnd = this.masterState.splitEndNote ?? this.masterState.splitNote ?? 84;
    const devIds = this.audioSettings?.midiInputIds;

    // Check solo states
    const anySolo = this.pianoState.solo || this.synthState.solo || this.stringsState.solo;

    // Drum MIDI channel + device check (only intercept external MIDI channels so virtual keyboard notes aren't swallowed)
    const drumCh = this.audioSettings.midiChannels.drums;
    if (
      midiChannel > 0 &&
      this.drumsState.on &&
      this.channelMatches(midiChannel, drumCh) &&
      this.deviceMatches(midiInputId, devIds?.drums)
    ) {
      const pad = this.drumsState.pads.find((p) => p.midiNote === midi);
      if (pad) {
        void this.triggerDrumPad(pad.id, vel);
        if (drumCh > 0) return;
      }
    }

    this.currentSpawningMidiInputId = midiInputId !== 'all' ? midiInputId : undefined;
    try {
      let triggeredPianoKey = false;
      // Piano A
      if (
        this.pianoState.on &&
        this.pianoState.channelA.enabled &&
        (!anySolo || this.pianoState.solo) &&
        this.channelMatches(midiChannel, this.audioSettings.midiChannels.pianoA) &&
        this.deviceMatches(midiInputId, devIds?.pianoA) &&
        zoneContainsMidi(this.pianoState.channelA.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
      ) {
        this.spawnPianoVoice(ctx, midi + this.pianoState.channelA.octaveShift * 12, vel, 'A');
        if (this.pianoState.channelA.timbreId) triggeredPianoKey = true;
      }

      // Piano B
      if (
        this.pianoState.on &&
        this.pianoState.channelB.enabled &&
        (!anySolo || this.pianoState.solo) &&
        this.channelMatches(midiChannel, this.audioSettings.midiChannels.pianoB) &&
        this.deviceMatches(midiInputId, devIds?.pianoB) &&
        zoneContainsMidi(this.pianoState.channelB.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
      ) {
        this.spawnPianoVoice(ctx, midi + this.pianoState.channelB.octaveShift * 12, vel, 'B');
        if (this.pianoState.channelB.timbreId) triggeredPianoKey = true;
      }

      if (triggeredPianoKey && this.pianoState.keyNoise) {
        this.triggerPianoKeyNoise(ctx, vel, false);
      }

      // Organ (independent channels A and B with per-channel MIDI routing)
      if (this.organState.on && !anySolo) {
        this.spawnOrganVoice(ctx, midi, vel, splitStart, splitEnd, midiChannel, midiInputId);
      }

      // Strings
      if (
        this.stringsState.on &&
        (!anySolo || this.stringsState.solo) &&
        this.channelMatches(midiChannel, this.audioSettings.midiChannels.strings) &&
        this.deviceMatches(midiInputId, devIds?.strings) &&
        zoneContainsMidi(this.stringsState.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
      ) {
        this.spawnStringsVoice(ctx, midi + this.stringsState.octaveShift * 12, vel);
      }

      // Synth (3 independent layers A, B, C with per-layer MIDI routing)
      if (this.synthState.on && (!anySolo || this.synthState.solo)) {
        const synthChMap = {
          A: this.audioSettings.midiChannels.synthA ?? this.audioSettings.midiChannels.synth,
          B: this.audioSettings.midiChannels.synthB ?? this.audioSettings.midiChannels.synth,
          C: this.audioSettings.midiChannels.synthC ?? this.audioSettings.midiChannels.synth,
        } as const;
        const synthInMap = {
          A: devIds?.synthA ?? devIds?.synth,
          B: devIds?.synthB ?? devIds?.synth,
          C: devIds?.synthC ?? devIds?.synth,
        } as const;

        if (this.synthState.arpRun) {
          const anyZoneMatches = (['A', 'B', 'C'] as const).some((ch) => {
            const src = this.getSynthLayerSource(ch);
            return (
              src.chState.enabled &&
              this.channelMatches(midiChannel, synthChMap[ch]) &&
              this.deviceMatches(midiInputId, synthInMap[ch]) &&
              zoneContainsMidi(src.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
            );
          });
          if (anyZoneMatches) {
            this.heldArpNotes.add(midi);
            this.syncArpeggiator();
          }
        } else {
          for (const ch of ['A', 'B', 'C'] as const) {
            const src = this.getSynthLayerSource(ch);
            if (
              src.chState.enabled &&
              this.channelMatches(midiChannel, synthChMap[ch]) &&
              this.deviceMatches(midiInputId, synthInMap[ch]) &&
              zoneContainsMidi(src.kbZone, midi, this.masterState.splitEnabled, splitStart, splitEnd)
            ) {
              this.spawnSynthVoice(ctx, midi + src.octaveShift * 12, vel, false, ch);
            }
          }
        }
      }
    } finally {
      this.currentSpawningMidiInputId = undefined;
    }
  }

  public noteOff(midi: number, midiInputId = 'all') {
    this.notifyNoteActivity(midi, false);
    this.heldArpNotes.delete(midi);
    if (this.heldArpNotes.size === 0 && this.arpTimer !== null) {
      window.clearInterval(this.arpTimer);
      this.arpTimer = null;
    }

    const inputMatches = (voiceInputId?: string) =>
      !midiInputId || midiInputId === 'all' || !voiceInputId || voiceInputId === midiInputId;

    if (this.isNativeDesktopActive()) {
      for (let i = this.nativeActiveNotes.length - 1; i >= 0; i--) {
        const v = this.nativeActiveNotes[i];
        if (v.rawMidi === midi && inputMatches(v.midiInputId)) {
          const synthLayerSust =
            v.module === 'synthA' || v.module === 'synth'
              ? this.synthState?.channelA.sustainPedal
              : v.module === 'synthB'
              ? this.synthState?.channelB.sustainPedal
              : v.module === 'synthC'
              ? this.synthState?.channelC.sustainPedal
              : false;
          const isSynthNative =
            v.module === 'synth' || v.module === 'synthA' || v.module === 'synthB' || v.module === 'synthC';
          const respectsSustain =
            (v.module === 'pianoA' && this.pianoState?.channelA.sustainPedal) ||
            (v.module === 'pianoB' && this.pianoState?.channelB.sustainPedal) ||
            (isSynthNative && (synthLayerSust || this.synthState?.kbHold)) ||
            (v.module === 'strings' && this.stringsState?.sustainPedal) ||
            (v.module === 'organA' && this.organState?.channelA.sustainPedal) ||
            (v.module === 'organB' && Boolean(this.organState?.channelB.sustainPedal));

          if ((this.sustainDown && respectsSustain) || (isSynthNative && this.synthState?.kbHold)) {
            v.sustained = true;
          } else {
            nativeAudioBridge.sendCommand({
              type: 'noteOff',
              module: v.module as NativeModuleSlot,
              midi: v.shiftedMidi,
            });
            this.nativeActiveNotes.splice(i, 1);
          }
        }
      }
      return;
    }

    let foundVoice = false;
    let releasedPiano = false;
    for (let i = this.activeVoices.length - 1; i >= 0; i--) {
      const v = this.activeVoices[i];
      if (v.midi === midi && inputMatches(v.midiInputId)) {
        foundVoice = true;
        const synthLayerSust =
          v.module === 'synthA'
            ? this.synthState?.channelA.sustainPedal
            : v.module === 'synthB'
            ? this.synthState?.channelB.sustainPedal
            : v.module === 'synthC'
            ? this.synthState?.channelC.sustainPedal
            : false;
        const isSynthVoice = this.isSynthVoiceModule(v.module);
        const respectsSustain =
          (v.module === 'pianoA' && this.pianoState?.channelA.sustainPedal) ||
          (v.module === 'pianoB' && this.pianoState?.channelB.sustainPedal) ||
          (isSynthVoice && (synthLayerSust || this.synthState?.kbHold)) ||
          (v.module === 'strings' && this.stringsState?.sustainPedal) ||
          (v.module === 'organA' && this.organState?.channelA.sustainPedal) ||
          (v.module === 'organB' && Boolean(this.organState?.channelB.sustainPedal));

        if ((this.sustainDown && respectsSustain) || (isSynthVoice && this.synthState?.kbHold)) {
          v.sustained = true;
        } else {
          if (v.module === 'pianoA' || v.module === 'pianoB') releasedPiano = true;
          v.stop();
          this.activeVoices.splice(i, 1);
        }
      }
    }

    if (releasedPiano && this.ctx && this.pianoState?.on && this.pianoState?.keyNoise) {
      this.triggerPianoKeyNoise(this.ctx, 0.55, true);
    }

    if (!foundVoice && (!this.ctx || this.ctx.state !== 'running')) {
      this.pendingNoteOffs.add(midi);
    }
  }

  public toggleSustain() {
    this.setSustain(!this.sustainDown);
  }

  private getPianoKeyNoiseBuffer(ctx: AudioContext, isRelease: boolean): AudioBuffer {
    const cached = isRelease ? this.pianoKeyNoiseReleaseBuffer : this.pianoKeyNoisePressBuffer;
    if (cached && cached.sampleRate === ctx.sampleRate) {
      return cached;
    }
    const dur = isRelease ? 0.042 : 0.055;
    const len = Math.max(128, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.exp(-i / (len * (isRelease ? 0.22 : 0.26)));
      const thump = Math.sin((2 * Math.PI * (isRelease ? 210 : 125) * i) / ctx.sampleRate) * 0.52;
      data[i] = ((Math.random() * 2 - 1) * 0.42 + thump) * env;
    }
    if (isRelease) {
      this.pianoKeyNoiseReleaseBuffer = buf;
    } else {
      this.pianoKeyNoisePressBuffer = buf;
    }
    return buf;
  }

  private getPianoPedalNoiseBuffer(ctx: AudioContext, down: boolean): AudioBuffer {
    const cached = down ? this.pianoPedalNoiseDownBuffer : this.pianoPedalNoiseUpBuffer;
    if (cached && cached.sampleRate === ctx.sampleRate) {
      return cached;
    }
    const dur = down ? 0.14 : 0.19;
    const len = Math.max(256, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.exp(-i / (len * (down ? 0.24 : 0.34)));
      const lowThud = down ? Math.sin((2 * Math.PI * 76 * i) / ctx.sampleRate) * 0.55 : 0;
      data[i] = ((Math.random() * 2 - 1) * 0.45 + lowThud) * env;
    }
    if (down) {
      this.pianoPedalNoiseDownBuffer = buf;
    } else {
      this.pianoPedalNoiseUpBuffer = buf;
    }
    return buf;
  }

  private triggerPianoKeyNoise(ctx: AudioContext, vel: number, isRelease: boolean) {
    if (!this.pianoState?.on || !this.pianoState?.keyNoise) return;
    if (ctx.state !== 'running') return;
    const nowMs = performance.now();
    if (nowMs - this.lastKeyNoiseMs < 35) return;
    this.lastKeyNoiseMs = nowMs;

    const bus = this.busGains.pianoA || this.busGains.pianoB || this.dryGain;
    if (!bus) return;

    const now = ctx.currentTime;
    const dur = isRelease ? 0.042 : 0.055;
    const src = ctx.createBufferSource();
    src.buffer = this.getPianoKeyNoiseBuffer(ctx, isRelease);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = isRelease ? 380 : 195;
    bp.Q.value = isRelease ? 1.6 : 1.1;

    const g = ctx.createGain();
    const chLevel = Math.max(
      this.pianoState.channelA.enabled ? this.faderToGain(this.pianoState.channelA.level) : 0,
      this.pianoState.channelB.enabled ? this.faderToGain(this.pianoState.channelB.level) : 0
    );
    const peak = (isRelease ? 0.028 : 0.042 * (0.45 + vel * 0.55)) * Math.max(0.2, chLevel);
    g.gain.setValueAtTime(peak, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(bp).connect(g).connect(bus);
    src.start(now);
    src.onended = () => {
      try {
        src.disconnect();
        bp.disconnect();
        g.disconnect();
      } catch {
        // ignore
      }
    };
  }

  private triggerPianoPedalNoise(down: boolean) {
    if (!this.ctx || !this.pianoState?.on || !this.pianoState?.pedalNoise) return;
    if (this.ctx.state !== 'running') return;
    const bus = this.busGains.pianoA || this.dryGain;
    if (!bus) return;

    const now = this.ctx.currentTime;
    const dur = down ? 0.14 : 0.19;
    const src = this.ctx.createBufferSource();
    src.buffer = this.getPianoPedalNoiseBuffer(this.ctx, down);

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = down ? 135 : 260;
    bp.Q.value = down ? 1.1 : 1.5;

    const g = this.ctx.createGain();
    const levelScale = Math.max(0.15, this.faderToGain(this.pianoState.channelA.level));
    g.gain.setValueAtTime((down ? 0.055 : 0.036) * levelScale, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(bp).connect(g).connect(bus);
    src.start(now);
    src.onended = () => {
      try {
        src.disconnect();
        bp.disconnect();
        g.disconnect();
      } catch {
        // ignore
      }
    };
  }

  public setSustain(down: boolean) {
    if (this.sustainDown === down) return;
    this.sustainDown = down;
    if (this.isNativeDesktopActive()) {
      nativeAudioBridge.sendCommand({ type: 'sustain', down });
      if (!down) {
        for (let i = this.nativeActiveNotes.length - 1; i >= 0; i--) {
          const v = this.nativeActiveNotes[i];
          const isSynthNative =
            v.module === 'synth' || v.module === 'synthA' || v.module === 'synthB' || v.module === 'synthC';
          if (v.sustained && !(isSynthNative && this.synthState?.kbHold)) {
            nativeAudioBridge.sendCommand({
              type: 'noteOff',
              module: v.module as NativeModuleSlot,
              midi: v.shiftedMidi,
              fromSustain: true,
            });
            this.nativeActiveNotes.splice(i, 1);
          }
        }
      }
      return;
    }
    if (this.pianoState?.pedalNoise && this.pianoState?.on) {
      this.triggerPianoPedalNoise(down);
    }
    if (!down) {
      for (let i = this.activeVoices.length - 1; i >= 0; i--) {
        const v = this.activeVoices[i];
        if (v.sustained && !(this.isSynthVoiceModule(v.module) && this.synthState?.kbHold)) {
          v.stop();
          this.activeVoices.splice(i, 1);
        }
      }
    }
  }

  public setPitchBend(semitones: number) {
    this.pitchBendSemis = semitones;
    if (this.isNativeDesktopActive()) {
      nativeAudioBridge.sendCommand({ type: 'pitchBend', semitones });
      return;
    }
    for (const v of this.activeVoices) {
      v.setPitchBend?.(semitones);
    }
    if (this.spessaSynth) {
      const wheel = Math.max(0, Math.min(16383, Math.round(8192 + (semitones / 2) * 8191)));
      const pitchChannels = new Set<number>();
      if (this.pianoState?.channelA.pitchStick) pitchChannels.add(this.activeSpessaChannel.pianoA);
      if (this.pianoState?.channelB.pitchStick) pitchChannels.add(this.activeSpessaChannel.pianoB);
      if (this.organState?.channelB.pitchStick) pitchChannels.add(this.activeSpessaChannel.organB);
      pitchChannels.add(this.activeSpessaChannel.strings);
      if (this.synthState?.channelA.pitchStick) pitchChannels.add(this.activeSpessaChannel.synthA);
      if (this.synthState?.channelB.pitchStick) pitchChannels.add(this.activeSpessaChannel.synthB);
      if (this.synthState?.channelC.pitchStick) pitchChannels.add(this.activeSpessaChannel.synthC);
      for (const v of this.activeVoices) {
        if (v.spessaCh === undefined) continue;
        if (
          (v.module === 'pianoA' && this.pianoState?.channelA.pitchStick) ||
          (v.module === 'pianoB' && this.pianoState?.channelB.pitchStick) ||
          (v.module === 'organB' && this.organState?.channelB.pitchStick) ||
          v.module === 'strings' ||
          (v.module === 'synthA' && this.synthState?.channelA.pitchStick) ||
          (v.module === 'synthB' && this.synthState?.channelB.pitchStick) ||
          (v.module === 'synthC' && this.synthState?.channelC.pitchStick)
        ) {
          pitchChannels.add(v.spessaCh);
        }
      }
      for (const ch of pitchChannels) {
        this.spessaSynth.pitchWheel(ch, wheel);
      }
    }
  }

  public setModWheel(val: number) {
    this.modWheel = Math.max(0, Math.min(1, val));

    if (this.organState?.leslieModWheel) {
      const nextSpeed: OrganModuleState['rotarySpeed'] = this.modWheel >= 0.5 ? 'FAST' : 'SLOW';
      if (this.organState.rotarySpeed !== nextSpeed) {
        this.organState = { ...this.organState, rotarySpeed: nextSpeed };
        this.updateOrganEffects();
        for (const cb of this.organRotaryChangeListeners) cb(nextSpeed);
      }
    }

    if (this.isNativeDesktopActive()) {
      nativeAudioBridge.sendCommand({ type: 'modWheel', value: this.modWheel });
      return;
    }
    for (const v of this.activeVoices) {
      v.setModWheel?.(this.modWheel);
    }
    if (this.spessaSynth) {
      const ccVal = Math.round(this.modWheel * 127);
      const channels = new Set<number>(Object.values(this.activeSpessaChannel));
      for (const v of this.activeVoices) {
        if (v.spessaCh !== undefined) channels.add(v.spessaCh);
      }
      for (const ch of channels) {
        this.sendSpessaCC(ch, 1, ccVal);
      }
    }
    this.updateSynthEffects();
  }

  public panicAllNotesOff() {
    this.heldArpNotes.clear();
    this.lastSynthMidi = null;
    this.nativeActiveNotes = [];
    if (this.isNativeDesktopActive()) {
      nativeAudioBridge.sendCommand({ type: 'panic' });
    }
    if (this.arpTimer !== null) {
      window.clearInterval(this.arpTimer);
      this.arpTimer = null;
    }
    for (const v of this.activeVoices) {
      v.stop(true);
    }
    this.activeVoices = [];
    this.spessaSynth?.stopAll(true);
    this.stopContinuousPad();
    for (const entry of this.drumLoopStops.values()) entry.stop();
    this.drumLoopStops.clear();
    this.syncDrumLoopPlayingFlag();
  }

  private channelMatches(incoming: number, configured: number): boolean {
    if (incoming === 0 || configured === 0) return true;
    return incoming === configured;
  }

  private deviceMatches(incomingInputId: string | undefined, configuredInputId: string | undefined): boolean {
    if (!incomingInputId || incomingInputId === 'all') return true;
    if (!configuredInputId || configuredInputId === 'all') return true;
    return incomingInputId === configuredInputId;
  }

  private shapeVelocity(raw: number): number {
    const curve = this.audioSettings?.velocityCurve || 'MEDIUM';
    const clamped = Math.max(0.05, Math.min(1, raw));
    if (curve === 'FIXED') return 0.85;
    if (curve === 'LIGHT') return Math.pow(clamped, 0.65);
    if (curve === 'HEAVY') return Math.pow(clamped, 1.45);
    return clamped;
  }

  /* ---------------- SAMPLE & SOUNDFONT PLAYBACK HELPERS ---------------- */

  private tryPlaySpessaSoundFont(
    spessaSlot: SpessaSlotKey,
    timbreId: string,
    midi: number,
    vel: number,
    moduleTag: ActiveVoice['module'],
    rawMidi: number,
    registerVoice = true
  ): (() => void) | null {
    if (!this.spessaSynth || !this.loadedSoundBanks.has(timbreId)) return null;
    this.syncSpessaChannels();
    const spessaCh = this.activeSpessaChannel[spessaSlot];
    const clampedNote = Math.max(0, Math.min(127, Math.round(midi)));
    const clampedVel = Math.max(1, Math.min(127, Math.round(vel * 127)));
    this.spessaSynth.noteOn(spessaCh, clampedNote, clampedVel);

    let voiceEntry: ActiveVoice | null = null;
    let stopped = false;
    const stop = (immediate = false) => {
      if (stopped) return;
      stopped = true;
      if (!immediate) {
        const anotherActiveSameNote = this.activeVoices.some(
          (v) =>
            v !== voiceEntry &&
            v.module === moduleTag &&
            v.midi === rawMidi &&
            v.spessaCh === spessaCh &&
            !v.sustained
        );
        if (anotherActiveSameNote) return;
      }
      this.spessaSynth?.noteOff(spessaCh, clampedNote);
    };

    if (registerVoice) {
      voiceEntry = { stop, midi: rawMidi, module: moduleTag, spessaCh, timbreId };
      this.registerActiveVoice(voiceEntry);
    }
    return stop;
  }

  private resolveCachedRegion(
    ctx: AudioContext,
    timbreId: string,
    midi: number,
    midiVelocity = 100
  ): { best: CachedSampleRegion; extraDetuneCents: number } | null {
    const clampedMidi = Math.max(0, Math.min(127, Math.round(midi)));
    const clampedVel = Math.max(1, Math.min(127, Math.round(midiVelocity)));

    let best: CachedSampleRegion | undefined;
    let extraDetuneCents = 0;

    // 1. Check lazy-decoded .npno cache
    const npno = this.npnoCache.get(timbreId);
    if (npno) {
      let root = npno.index.keyMap[clampedMidi];
      if (root === 0xff || !npno.index.attackByRoot.has(root)) {
        let bestDist = 999;
        for (const r of npno.index.attackByRoot.keys()) {
          const d = Math.abs(clampedMidi - r);
          if (d < bestDist) {
            bestDist = d;
            root = r;
          }
        }
      }
      const rootStrokes = npno.index.attackByRoot.get(root);
      if (rootStrokes && rootStrokes.length > 0) {
        let chosen =
          rootStrokes.find((s) => clampedVel >= s.velMin && clampedVel <= s.velMax) ??
          rootStrokes[0];
        if (!chosen) chosen = rootStrokes[0];

        best = npno.decodedStrokes.get(chosen.index);
        if (best) {
          // Refresh LRU order so actively played notes remain cached
          npno.decodedStrokes.delete(chosen.index);
          npno.decodedStrokes.set(chosen.index, best);
        } else {
          try {
            best = this.decodeSingleNpnoStroke(ctx, npno.fileBytes, npno.index, chosen);
            npno.decodedStrokes.set(chosen.index, best);
            while (npno.decodedStrokes.size > MAX_NPNO_DECODED_STROKES) {
              const oldestKey = npno.decodedStrokes.keys().next().value;
              if (oldestKey === undefined) break;
              npno.decodedStrokes.delete(oldestKey);
            }
          } catch {
            best = undefined;
          }
        }
        extraDetuneCents = npno.index.fineTuneCents[clampedMidi] || 0;
      }
    }

    // 2. Otherwise check multi-zone sampleCache (.nsmp, .nsmp3, .nsmp4, .wav) — zero-allocation lookup
    if (!best) {
      const regions = this.sampleCache.get(timbreId);
      if (!regions || regions.length === 0) return null;

      let bestMatch: CachedSampleRegion | undefined;
      let bestMatchDist = Infinity;
      let bestFallback: CachedSampleRegion = regions[0];
      let bestFallbackDist = Math.abs(midi - regions[0].rootMidi);

      for (let i = 0; i < regions.length; i++) {
        const r = regions[i];
        const dist = Math.abs(midi - r.rootMidi);
        if (dist < bestFallbackDist) {
          bestFallback = r;
          bestFallbackDist = dist;
        }
        if (
          (r.lowKey === undefined || clampedMidi >= r.lowKey) &&
          (r.highKey === undefined || clampedMidi <= r.highKey) &&
          (r.velMin === undefined || clampedVel >= r.velMin) &&
          (r.velMax === undefined || clampedVel <= r.velMax)
        ) {
          if (dist < bestMatchDist) {
            bestMatch = r;
            bestMatchDist = dist;
          }
        }
      }

      best = bestMatch || bestFallback;
      extraDetuneCents = best.detuneCents || 0;
    }

    return best ? { best, extraDetuneCents } : null;
  }

  private tryPlayCachedSample(
    ctx: AudioContext,
    timbreId: string,
    midi: number,
    gainVal: number,
    dest: AudioNode,
    attackSec: number,
    releaseSec: number,
    moduleTag: ActiveVoice['module'],
    rawMidi: number,
    midiVelocity = 100,
    respectsPitchBend = true,
    registerVoice = true,
    options?: { detuneCents?: number; pan?: number }
  ): ((immediate?: boolean) => void) | null {
    const resolved = this.resolveCachedRegion(ctx, timbreId, midi, midiVelocity);
    if (!resolved) return null;
    const { best, extraDetuneCents } = resolved;

    const totalDetuneCents = extraDetuneCents + (options?.detuneCents ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = best.buffer;
    const bend = respectsPitchBend ? this.pitchBendSemis : 0;
    const hasDetune = Boolean(src.detune);
    const rate = Math.pow(
      2,
      (midi - best.rootMidi + bend + (hasDetune ? 0 : totalDetuneCents / 100)) / 12
    );
    src.playbackRate.value = rate;
    if (totalDetuneCents !== 0 && hasDetune) {
      src.detune.value = totalDetuneCents;
    }
    const hasLoop =
      best.loopStart !== undefined && best.loopEnd !== undefined && best.loopEnd > best.loopStart;
    if (hasLoop) {
      src.loop = true;
      src.loopStart = best.loopStart!;
      src.loopEnd = best.loopEnd!;
    }

    const peakGain = Math.max(0.0005, gainVal * (best.gainLinear ?? 1));
    const env = ctx.createGain();
    const now = ctx.currentTime;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + attackSec);

    if (hasLoop && best.decayDbPerSec && best.decayDbPerSec > 0 && best.loopStart !== undefined) {
      const loopStartPlaySec = best.loopStart / rate;
      const decayTimeToMinus40dB = Math.max(1.5, Math.min(24, 40 / best.decayDbPerSec));
      env.gain.setValueAtTime(peakGain, now + Math.max(attackSec, loopStartPlaySec));
      env.gain.exponentialRampToValueAtTime(
        Math.max(0.0001, peakGain * 0.01),
        now + Math.max(attackSec, loopStartPlaySec) + decayTimeToMinus40dB
      );
    }

    let voicePanner: StereoPannerNode | null = null;
    if (options?.pan && Math.abs(options.pan) > 0.01 && typeof ctx.createStereoPanner === 'function') {
      voicePanner = ctx.createStereoPanner();
      voicePanner.pan.value = Math.max(-1, Math.min(1, options.pan));
      src.connect(env).connect(voicePanner).connect(dest);
    } else {
      src.connect(env);
      env.connect(dest);
    }
    src.start(now);

    let voiceEntry: ActiveVoice | null = null;
    let stopped = false;
    const stop = (immediate = false) => {
      if (stopped) return;
      stopped = true;
      const t = ctx.currentTime;
      const rel = immediate ? 0.014 : releaseSec;
      const gainParam = env.gain as AudioParam & { cancelAndHoldAtTime?: (cancelTime: number) => void };
      if (typeof gainParam.cancelAndHoldAtTime === 'function') {
        gainParam.cancelAndHoldAtTime(t);
      } else {
        env.gain.cancelScheduledValues(t);
      }
      env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), t);
      env.gain.exponentialRampToValueAtTime(0.0001, t + rel);
      try {
        src.stop(t + rel + 0.02);
      } catch {
        // already stopped
      }
    };

    voiceEntry = {
      stop,
      midi: rawMidi,
      module: moduleTag,
      sstBus: dest instanceof GainNode ? dest : undefined,
      timbreId,
      setPitchBend: respectsPitchBend
        ? (semis: number) => {
            src.playbackRate.setTargetAtTime(
              Math.pow(2, (midi - best.rootMidi + semis) / 12),
              ctx.currentTime,
              0.008
            );
          }
        : undefined,
    };

    src.onended = () => {
      try {
        src.disconnect();
        env.disconnect();
        voicePanner?.disconnect();
      } catch {
        // ignore
      }
      if (voiceEntry) {
        const idx = this.activeVoices.indexOf(voiceEntry);
        if (idx >= 0) this.activeVoices.splice(idx, 1);
      }
      if (
        this.isSynthVoiceModule(moduleTag) &&
        this.ctx &&
        !this.activeVoices.some((v) => this.isSynthVoiceModule(v.module))
      ) {
        this.applyBusGainsToGraph(this.ctx.currentTime);
      }
    };

    if (registerVoice) {
      this.registerActiveVoice(voiceEntry);
    }
    return stop;
  }

  /* ---------------- PIANO A & B ---------------- */

  private spawnPianoVoice(ctx: AudioContext, midi: number, vel: number, ch: 'A' | 'B') {
    const chState = ch === 'A' ? this.pianoState.channelA : this.pianoState.channelB;
    if (!chState.timbreId) return;
    const busKey: SstBusKey = ch === 'A' ? 'pianoA' : 'pianoB';
    const bus = this.getActiveSstBus(busKey) || (ch === 'A' ? this.busGains.pianoA : this.busGains.pianoB);
    const isFelt = chState.timbreTone === 'FELT';

    // DYN COMP (0..3): gently levels soft notes and adds presence & fullness on stage
    const dynComp = this.pianoState.dynComp ?? 0;
    const compVel =
      dynComp === 0
        ? vel
        : Math.min(1, Math.pow(Math.max(0.05, vel), 1 - dynComp * 0.14) * (1 + dynComp * 0.06));
    const level = compVel * (isFelt ? 0.42 : 0.45);
    const rawMidi = midi - chState.octaveShift * 12;

    const moduleTag: ActiveVoice['module'] = ch === 'A' ? 'pianoA' : 'pianoB';
    const attackSec = isFelt ? 0.018 : 0.003;
    const baseReleaseSec = this.pianoState.softRelease ? 0.58 : 0.26;
    const releaseSec = this.pianoState.stringRes && this.sustainDown ? baseReleaseSec * 1.35 : baseReleaseSec;

    // Sympathetic String Resonance bloom when pedal is down & STR RES enabled
    if (this.pianoState.stringRes && this.sustainDown && bus) {
      const now = ctx.currentTime;
      const fundHz = 440 * Math.pow(2, (midi - 69) / 12);
      const resOsc = ctx.createOscillator();
      resOsc.type = 'sine';
      resOsc.frequency.setValueAtTime(fundHz * 2, now);
      const resGain = ctx.createGain();
      const resPeak = level * 0.032;
      resGain.gain.setValueAtTime(0.0001, now);
      resGain.gain.linearRampToValueAtTime(resPeak, now + 0.09);
      resGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.35);
      resOsc.connect(resGain).connect(bus);
      resOsc.start(now);
      resOsc.stop(now + 1.38);
      resOsc.onended = () => {
        try {
          resOsc.disconnect();
          resGain.disconnect();
        } catch {
          // ignore
        }
      };
    }

    if (this.tryPlaySpessaSoundFont(busKey, chState.timbreId, midi, compVel, moduleTag, rawMidi)) {
      return;
    }

    // UNISON (0..3): lush stereo detuned piano layers
    const unisonLv = this.pianoState.unison ?? 0;
    const layers: Array<{ detuneCents: number; pan: number }> =
      unisonLv === 0
        ? [{ detuneCents: 0, pan: 0 }]
        : unisonLv === 1
        ? [
            { detuneCents: -4.2, pan: -0.22 },
            { detuneCents: 4.2, pan: 0.22 },
          ]
        : unisonLv === 2
        ? [
            { detuneCents: -7.5, pan: -0.34 },
            { detuneCents: 0, pan: 0 },
            { detuneCents: 7.5, pan: 0.34 },
          ]
        : [
            { detuneCents: -10.5, pan: -0.46 },
            { detuneCents: -3.5, pan: -0.16 },
            { detuneCents: 3.5, pan: 0.16 },
            { detuneCents: 10.5, pan: 0.46 },
          ];

    const perVoiceLevel = level / Math.sqrt(layers.length);
    const midiVel = Math.round(compVel * 127);

    for (let i = 0; i < layers.length; i++) {
      this.tryPlayCachedSample(
        ctx,
        chState.timbreId,
        midi,
        perVoiceLevel,
        bus,
        attackSec,
        releaseSec,
        moduleTag,
        rawMidi,
        midiVel,
        chState.pitchStick,
        true,
        layers[i]
      );
    }
  }

  /* ---------------- ORGAN ---------------- */

  private getOrganClickBuffer(ctx: AudioContext): AudioBuffer {
    if (this.organClickBuffer && this.organClickBuffer.sampleRate === ctx.sampleRate) {
      return this.organClickBuffer;
    }
    const len = Math.max(256, Math.floor(ctx.sampleRate * 0.028));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.28));
    }
    this.organClickBuffer = buf;
    return buf;
  }

  private getOrganPeriodicWave(
    ctx: AudioContext,
    model: OrganModuleState['model'],
    drawbars: OrganModuleState['drawbars']
  ): PeriodicWave {
    const key = `${model}:${drawbars.join(',')}`;
    const cached = this.organWaveCache.get(key);
    if (cached) return cached;

    // Harmonics relative to osc.frequency = f_8' * 0.5 (16' fundamental)
    const DRAWBAR_HARMONICS = [1, 3, 2, 4, 6, 8, 10, 12, 16];
    const MAX_H = 52;
    const real = new Float32Array(MAX_H + 1);
    const imag = new Float32Array(MAX_H + 1);

    const addHarmonic = (h: number, ampImag: number, ampReal = 0) => {
      if (h < 1 || h > MAX_H) return;
      // Smooth anti-aliasing upper rolloff
      const roll = h > 32 ? Math.max(0.15, 1 - (h - 32) / 24) : 1;
      imag[h] += ampImag * roll;
      real[h] += ampReal * roll;
    };

    for (let i = 0; i < 9; i++) {
      const db = Math.max(0, Math.min(8, drawbars[i] ?? 0));
      if (db <= 0) continue;
      const baseH = DRAWBAR_HARMONICS[i];
      // Musical Hammond drawbar curve
      const amp = Math.pow(db / 8, 1.32);

      if (model === 'B3') {
        addHarmonic(baseH, amp);
        // Subtle warm tonewheel second partial on lower drawbars
        if (baseH <= 4) addHarmonic(baseH * 2, amp * 0.055);
      } else if (model === 'B3 BASS') {
        const bassWeight = i === 0 ? 1.28 : i <= 2 ? 1.1 : i >= 5 ? 0.55 : 0.88;
        addHarmonic(baseH, amp * bassWeight);
        if (baseH <= 3) addHarmonic(baseH * 2, amp * 0.08);
      } else if (model === 'VOX') {
        // Vox Continental British combo: bright odd + subtle 2nd transistor harmonics
        addHarmonic(baseH, amp * 0.88);
        addHarmonic(baseH * 2, amp * 0.24, amp * 0.06);
        addHarmonic(baseH * 3, amp * 0.36);
        addHarmonic(baseH * 5, amp * 0.16);
      } else if (model === 'FARF') {
        // Farfisa Compact: classic nasal reed/pulse combo partials
        addHarmonic(baseH, amp * 0.78, amp * 0.12);
        addHarmonic(baseH * 2, amp * 0.48, -amp * 0.18);
        addHarmonic(baseH * 3, amp * 0.38, amp * 0.1);
        addHarmonic(baseH * 4, amp * 0.24);
        addHarmonic(baseH * 5, amp * 0.14);
      } else if (model === 'PIPE1') {
        // Classical Baroque Pipe Organ (open flute + crisp principal pipes)
        addHarmonic(baseH, amp * 0.92);
        addHarmonic(baseH * 2, amp * 0.22);
        addHarmonic(baseH * 3, amp * 0.1);
      } else {
        // PIPE2: Full Symphonic / Cathedral Reed + Mixture Organ
        const foundation = i === 0 ? 1.15 : 0.95;
        addHarmonic(baseH, amp * foundation);
        addHarmonic(baseH * 2, amp * 0.4);
        addHarmonic(baseH * 3, amp * 0.28);
        addHarmonic(baseH * 4, amp * 0.16);
        addHarmonic(baseH * 6, amp * 0.08);
      }
    }

    if (model === 'B3') {
      // Hammond tonewheel generator crosstalk subtle warmth
      addHarmonic(5, 0.022);
      addHarmonic(7, 0.014);
      addHarmonic(9, 0.01);
    }

    // Scale against fixed musical headroom (not per-wave peak) so drawbar movement affects real loudness
    const norm = 1 / 3.4;
    for (let h = 1; h <= MAX_H; h++) {
      imag[h] *= norm;
      real[h] *= norm;
    }

    const wave = ctx.createPeriodicWave(real, imag, { disableNormalization: true });
    if (this.organWaveCache.size > 64) {
      const oldestKey = this.organWaveCache.keys().next().value;
      if (oldestKey !== undefined) this.organWaveCache.delete(oldestKey);
    }
    this.organWaveCache.set(key, wave);
    return wave;
  }

  private getOrganChannelSource(ch: 'A' | 'B') {
    const o = this.organState;
    const chState = ch === 'A' ? o.channelA : o.channelB;
    const model = chState.model ?? o.model;
    const timbreId =
      chState.timbreId !== undefined ? chState.timbreId : o.timbreId;
    const octaveShift = chState.octaveShift ?? o.octaveShift ?? 0;
    const kbZone = chState.kbZone ?? o.kbZone ?? 4;
    const drawbars = chState.drawbars ?? o.drawbars;
    return { chState, model, timbreId, octaveShift, kbZone, drawbars };
  }

  private spawnNativeOrganVoice(
    ctx: AudioContext,
    shiftedMidi: number,
    vel: number,
    ch: 'A' | 'B',
    dualGainScale: number,
    model: OrganModuleState['model'],
    timbreId: string,
    rawMidi: number,
    drawbars: OrganModuleState['drawbars']
  ) {
    const o = this.organState;
    const effectiveMidi = model === 'B3 BASS' ? shiftedMidi - 12 : shiftedMidi;
    const freq8 = 440 * Math.pow(2, (effectiveMidi - 69) / 12);

    const busKey: SstBusKey = ch === 'A' ? 'organA' : 'organB';
    const dest = this.getActiveSstBus(busKey) || (ch === 'A' ? this.busGains.organA : this.busGains.organB);
    const moduleTag: ActiveVoice['module'] = ch === 'A' ? 'organA' : 'organB';
    const pitchStick = ch === 'B' && o.channelB.pitchStick;
    const now = ctx.currentTime;

    const env = ctx.createGain();
    const peakGain = 0.28 * (0.68 + vel * 0.32) * dualGainScale;
    const atkSec = model === 'PIPE1' ? 0.022 : model === 'PIPE2' ? 0.028 : 0.004;
    const relSec = model === 'PIPE2' ? 0.21 : model === 'PIPE1' ? 0.14 : 0.045;

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + atkSec);
    env.connect(dest);

    const wave = this.getOrganPeriodicWave(ctx, model, drawbars);
    const mainOsc = ctx.createOscillator();
    mainOsc.setPeriodicWave(wave);
    mainOsc.frequency.setValueAtTime(freq8 * 0.5, now);
    const bendSemis = pitchStick ? this.pitchBendSemis : 0;
    if (bendSemis !== 0) {
      mainOsc.detune.setValueAtTime(bendSemis * 100, now);
    }
    mainOsc.connect(env);
    mainOsc.start(now);

    // Second cathedral chorus rank for Symphonic PIPE2
    let rank2Osc: OscillatorNode | null = null;
    let rank2Gain: GainNode | null = null;
    if (model === 'PIPE2') {
      rank2Osc = ctx.createOscillator();
      rank2Osc.setPeriodicWave(wave);
      rank2Osc.frequency.setValueAtTime(freq8 * 0.5, now);
      rank2Osc.detune.setValueAtTime(bendSemis * 100 + 3.4, now);
      rank2Gain = ctx.createGain();
      rank2Gain.gain.value = 0.42;
      rank2Osc.connect(rank2Gain).connect(env);
      rank2Osc.start(now);
    }

    // Subtle key-click (B3/Combo) or pipe air-chiff transient (Pipe1/Pipe2)
    let clickSrc: AudioBufferSourceNode | null = null;
    let clickFilter: BiquadFilterNode | null = null;
    let clickGain: GainNode | null = null;
    const hasDrawbarsOpen = drawbars.some((v) => v > 0);
    if (hasDrawbarsOpen) {
      clickSrc = ctx.createBufferSource();
      clickSrc.buffer = this.getOrganClickBuffer(ctx);
      clickFilter = ctx.createBiquadFilter();
      clickFilter.type = 'bandpass';
      clickFilter.frequency.setValueAtTime(
        model === 'PIPE1' || model === 'PIPE2' ? 2100 : 3100,
        now
      );
      clickFilter.Q.value = model === 'PIPE1' || model === 'PIPE2' ? 1.2 : 1.8;
      clickGain = ctx.createGain();
      const clickAmp =
        (model === 'PIPE1' || model === 'PIPE2' ? 0.045 : 0.055) * dualGainScale;
      const clickDur = model === 'PIPE1' || model === 'PIPE2' ? 0.024 : 0.008;
      clickGain.gain.setValueAtTime(clickAmp, now);
      clickGain.gain.exponentialRampToValueAtTime(0.0001, now + clickDur);
      clickSrc.connect(clickFilter).connect(clickGain).connect(dest);
      clickSrc.start(now);
      clickSrc.stop(now + clickDur + 0.005);
      clickSrc.onended = () => {
        try {
          clickSrc?.disconnect();
          clickFilter?.disconnect();
          clickGain?.disconnect();
        } catch {
          // ignore
        }
      };
    }

    // Hammond Percussion Harmonic Ping (SFT, FST, 3RD)
    if (o.percussionOn && (model === 'B3' || model === 'B3 BASS' || model === 'VOX' || model === 'FARF')) {
      const percOsc = ctx.createOscillator();
      percOsc.type = 'sine';
      const percHarmonic = o.percussionThird ? 3 : 2;
      percOsc.frequency.setValueAtTime(freq8 * percHarmonic, now);
      if (bendSemis !== 0) percOsc.detune.setValueAtTime(bendSemis * 100, now);
      const percGain = ctx.createGain();
      const comboScale = model === 'B3' || model === 'B3 BASS' ? 1.0 : 0.55;
      const percAmp = (o.percussionSoft ? 0.14 : 0.30) * dualGainScale * comboScale;
      const percDecay = o.percussionFast ? 0.11 : 0.29;
      percGain.gain.setValueAtTime(0.0001, now);
      percGain.gain.linearRampToValueAtTime(percAmp, now + 0.002);
      percGain.gain.exponentialRampToValueAtTime(0.0001, now + percDecay);
      percOsc.connect(percGain).connect(dest);
      percOsc.start(now);
      percOsc.stop(now + percDecay + 0.015);
      percOsc.onended = () => {
        try {
          percOsc.disconnect();
          percGain.disconnect();
        } catch {
          // ignore
        }
      };
    }

    let voiceEntry: ActiveVoice | null = null;
    let stopped = false;
    const stop = (immediate = false) => {
      if (stopped) return;
      stopped = true;
      const t = ctx.currentTime;
      const rel = immediate ? 0.025 : relSec;
      const gainParam = env.gain as AudioParam & { cancelAndHoldAtTime?: (cancelTime: number) => void };
      if (typeof gainParam.cancelAndHoldAtTime === 'function') {
        gainParam.cancelAndHoldAtTime(t);
      } else {
        env.gain.cancelScheduledValues(t);
      }
      env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), t);
      env.gain.exponentialRampToValueAtTime(0.0001, t + rel);
      try {
        mainOsc.stop(t + rel + 0.025);
        rank2Osc?.stop(t + rel + 0.025);
      } catch {
        // already stopped
      }
    };

    voiceEntry = {
      stop,
      midi: rawMidi,
      module: moduleTag,
      sstBus: dest instanceof GainNode ? dest : undefined,
      timbreId,
      organModel: model,
      updateOrganTone: (nextModel, nextDrawbars) => {
        const nextWave = this.getOrganPeriodicWave(ctx, nextModel, nextDrawbars);
        mainOsc.setPeriodicWave(nextWave);
        rank2Osc?.setPeriodicWave(nextWave);
      },
      setPitchBend: pitchStick
        ? (semis: number) => {
            mainOsc.detune.setTargetAtTime(semis * 100, ctx.currentTime, 0.008);
            if (rank2Osc) {
              rank2Osc.detune.setTargetAtTime(semis * 100 + 3.4, ctx.currentTime, 0.008);
            }
          }
        : undefined,
    };

    mainOsc.onended = () => {
      try {
        mainOsc.disconnect();
        rank2Osc?.disconnect();
        rank2Gain?.disconnect();
        env.disconnect();
      } catch {
        // ignore
      }
      if (voiceEntry) {
        const idx = this.activeVoices.indexOf(voiceEntry);
        if (idx >= 0) this.activeVoices.splice(idx, 1);
      }
    };

    this.registerActiveVoice(voiceEntry);
  }

  private spawnOrganVoice(
    ctx: AudioContext,
    rawMidi: number,
    vel: number,
    splitStart: number,
    splitEnd: number,
    midiChannel = 0,
    midiInputId = 'all'
  ) {
    const srcA = this.getOrganChannelSource('A');
    const srcB = this.getOrganChannelSource('B');
    const splitEnabled = this.masterState?.splitEnabled ?? false;
    const devIds = this.audioSettings?.midiInputIds;
    const orgChA = this.audioSettings.midiChannels.organA ?? this.audioSettings.midiChannels.organ;
    const orgChB = this.audioSettings.midiChannels.organB ?? this.audioSettings.midiChannels.organ;
    const orgInA = devIds?.organA ?? devIds?.organ;
    const orgInB = devIds?.organB ?? devIds?.organ;

    const triggerChannels: Array<{ ch: 'A' | 'B'; src: typeof srcA }> = [];
    if (
      this.organState.channelA.enabled &&
      this.channelMatches(midiChannel, orgChA) &&
      this.deviceMatches(midiInputId, orgInA) &&
      zoneContainsMidi(srcA.kbZone, rawMidi, splitEnabled, splitStart, splitEnd)
    ) {
      triggerChannels.push({ ch: 'A', src: srcA });
    }
    if (
      this.organState.channelB.enabled &&
      this.channelMatches(midiChannel, orgChB) &&
      this.deviceMatches(midiInputId, orgInB) &&
      zoneContainsMidi(srcB.kbZone, rawMidi, splitEnabled, splitStart, splitEnd)
    ) {
      triggerChannels.push({ ch: 'B', src: srcB });
    }
    if (triggerChannels.length === 0) return;

    const dualGainScale = triggerChannels.length === 2 ? 0.78 : 1.0;

    for (const { ch, src } of triggerChannels) {
      const shiftedMidi = rawMidi + src.octaveShift * 12;
      const spessaSlot: SpessaSlotKey = ch === 'A' ? 'organA' : 'organB';
      const moduleTag: ActiveVoice['module'] = ch === 'A' ? 'organA' : 'organB';

      // 1. User-imported SoundFont (.sf2/.sf3)
      if (
        src.timbreId &&
        this.tryPlaySpessaSoundFont(spessaSlot, src.timbreId, shiftedMidi, vel, moduleTag, rawMidi)
      ) {
        continue;
      }

      // 2. User-imported sample (.nsmp/.nsmp3/.nsmp4/.wav/.npno)
      const hasCustomSample =
        Boolean(src.timbreId) &&
        (this.sampleCache.has(src.timbreId) || this.npnoCache.has(src.timbreId));

      if (hasCustomSample) {
        const effectiveMidi = src.model === 'B3 BASS' ? shiftedMidi - 12 : shiftedMidi;
        const busKey: SstBusKey = ch === 'A' ? 'organA' : 'organB';
        const bus = this.getActiveSstBus(busKey) || (ch === 'A' ? this.busGains.organA : this.busGains.organB);
        const level = 0.32 * (0.65 + vel * 0.35);
        const pitchStick = ch === 'B' && this.organState.channelB.pitchStick;

        this.tryPlayCachedSample(
          ctx,
          src.timbreId,
          effectiveMidi,
          level * 1.25 * dualGainScale,
          bus,
          0.005,
          0.09,
          moduleTag,
          rawMidi,
          Math.round(vel * 127),
          pitchStick
        );
        continue;
      }

      // 3. Built-in Native Organ Engine (FARF, VOX, B3, PIPE1, PIPE2, B3 BASS)
      this.spawnNativeOrganVoice(
        ctx,
        shiftedMidi,
        vel,
        ch,
        dualGainScale,
        src.model,
        src.timbreId,
        rawMidi,
        src.drawbars
      );
    }
  }

  /* ---------------- SYNTH SECTION ---------------- */

  private syncArpeggiator() {
    if (this.arpTimer !== null) {
      window.clearInterval(this.arpTimer);
      this.arpTimer = null;
    }
    if (!this.synthState?.arpRun || this.heldArpNotes.size === 0) return;

    const bpm = this.masterState?.masterClockBpm || 120;
    const rateDiv = 0.5 + (this.synthState.arpRate / 10) * 3.5; // subdivisions
    const stepMs = Math.max(60, Math.round((60000 / bpm) / rateDiv));

    const runStep = (ctx: AudioContext) => {
      if (!this.synthState.arpRun || this.heldArpNotes.size === 0) return;
      const baseNotes = Array.from(this.heldArpNotes).sort((a, b) => a - b);
      const cacheKey = `${baseNotes.join(',')}:${this.synthState.arpRange}`;
      if (cacheKey !== this.cachedArpKey) {
        this.cachedArpKey = cacheKey;
        const expanded: number[] = [];
        for (let oct = 0; oct < this.synthState.arpRange; oct++) {
          for (let i = 0; i < baseNotes.length; i++) expanded.push(baseNotes[i] + oct * 12);
        }
        this.cachedArpExpanded = expanded;
        this.cachedArpBounce =
          expanded.length > 1 ? [...expanded, ...expanded.slice(1, -1).reverse()] : expanded;
      }

      const expanded = this.cachedArpExpanded;
      if (expanded.length === 0) return;

      let note = expanded[this.arpStep % expanded.length];
      if (this.synthState.arpPattern === 'DOWN') {
        note = expanded[expanded.length - 1 - (this.arpStep % expanded.length)];
      } else if (this.synthState.arpPattern === 'UP/DN') {
        const bounceSeq = this.cachedArpBounce;
        note = bounceSeq[this.arpStep % bounceSeq.length];
      } else if (this.synthState.arpPattern === 'RANDOM') {
        note = expanded[Math.floor(Math.random() * expanded.length)];
      }
      this.arpStep++;

      const gateMs = Math.max(40, stepMs * (this.synthState.arpGate ? 0.5 : 0.85));
      if (this.isNativeDesktopActive()) {
        for (const ch of ['A', 'B', 'C'] as const) {
          const src = this.getSynthLayerSource(ch);
          if (!src.chState.enabled) continue;
          const arpMidi = note + src.octaveShift * 12;
          const mod = src.moduleTag as NativeModuleSlot;
          nativeAudioBridge.sendCommand({
            type: 'noteOn',
            module: mod,
            midi: arpMidi,
            velocity: 0.78,
            midiChannel: 0,
          });
          window.setTimeout(() => {
            nativeAudioBridge.sendCommand({ type: 'noteOff', module: mod, midi: arpMidi });
          }, gateMs);
        }
        return;
      }

      const stops: Array<() => void> = [];
      for (const ch of ['A', 'B', 'C'] as const) {
        const src = this.getSynthLayerSource(ch);
        if (!src.chState.enabled) continue;
        const stopVoice = this.spawnSynthVoice(ctx, note + src.octaveShift * 12, 0.78, true, ch);
        if (stopVoice) stops.push(stopVoice);
      }
      if (stops.length > 0) {
        window.setTimeout(() => {
          for (const st of stops) st();
        }, gateMs);
      }
    };

    this.arpTimer = window.setInterval(() => {
      if (!this.synthState.arpRun || this.heldArpNotes.size === 0) return;
      if (this.isNativeDesktopActive()) {
        runStep(this.ctx as AudioContext);
        return;
      }
      if (this.isWebEngineDisabled()) return;
      if (this.ctx && this.ctx.state === 'running') {
        runStep(this.ctx);
      } else {
        void this.ensureContext(this.audioSettings?.latencyHint || 'interactive').then((ctx) => {
          if (ctx) runStep(ctx);
        });
      }
    }, stepMs);
  }

  private spawnSynthVoice(
    ctx: AudioContext,
    midi: number,
    vel: number,
    isArpStep = false,
    channelKey: 'A' | 'B' | 'C' = 'A'
  ): (() => void) | undefined {
    const s = this.synthState;
    const layer = this.getSynthLayerSource(channelKey);
    if (!layer.chState.enabled) return undefined;

    const useAnalogEngine =
      layer.mode === 'ANALOG' || (layer.waveform !== 'Sample' && layer.mode !== 'SAMPLES');

    if (!useAnalogEngine && !layer.timbreId) return undefined;

    const timbre = layer.timbreId ? this.timbresById.get(layer.timbreId) : undefined;
    if (!useAnalogEngine && !timbre) return undefined;

    const velScale = s.ampVelocity === 0 ? 1.0 : s.ampVelocity === 1 ? 0.45 + vel * 0.55 : vel;
    const rawMidi = midi - layer.octaveShift * 12;
    const anyPitchStick = Boolean(layer.chState.pitchStick);

    // MONO / LEGATO Voice Management & Glide setup (scoped per Synth layer)
    const isMonoOrLegato = s.voiceMode === 'MONO' || s.voiceMode === 'LEGATO';
    const hasHeldSynth = this.activeVoices.some((v) => v.module === layer.moduleTag && !v.sustained);
    const prevSynthMidi = this.lastSynthMidi;
    const shouldGlide =
      s.glide > 0.05 &&
      prevSynthMidi !== null &&
      prevSynthMidi !== midi &&
      (s.voiceMode === 'MONO' || (s.voiceMode === 'LEGATO' && hasHeldSynth));
    const glideSec = shouldGlide ? 0.015 + (Math.max(0, Math.min(10, s.glide)) / 10) * 0.42 : 0;
    const startMidi = shouldGlide ? prevSynthMidi! : midi;

    if (isMonoOrLegato && !isArpStep) {
      for (let i = this.activeVoices.length - 1; i >= 0; i--) {
        if (this.activeVoices[i].module === layer.moduleTag) {
          this.activeVoices[i].stop(true);
          this.activeVoices.splice(i, 1);
        }
      }
    }
    this.lastSynthMidi = midi;

    if (!useAnalogEngine && this.loadedSoundBanks.has(layer.timbreId)) {
      const spessaSynthStop = this.tryPlaySpessaSoundFont(
        layer.spessaSlot,
        layer.timbreId,
        midi,
        velScale,
        layer.moduleTag,
        rawMidi,
        !isArpStep
      );
      if (spessaSynthStop) {
        return spessaSynthStop;
      }
    }

    const synthDest = this.getActiveSstBus(layer.sstKey) || this.busGains[layer.sstKey];
    if (!synthDest) return undefined;

    const isLegatoSlur = s.voiceMode === 'LEGATO' && hasHeldSynth;
    const atkSec = isLegatoSlur
      ? 0.004
      : s.ampEnvelope === 'PAD'
      ? 0.36
      : s.ampEnvelope === 'PLUCK'
      ? 0.003
      : 0.007;
    const relSec =
      s.ampEnvelope === 'PAD' ? 1.05 : s.ampEnvelope === 'PLUCK' ? 0.28 : 0.32;

    const now = ctx.currentTime;
    const envGain = ctx.createGain();
    const peakGain = Math.max(0.001, velScale * (useAnalogEngine ? 0.28 : 0.44));
    envGain.gain.setValueAtTime(0.0001, now);
    envGain.gain.linearRampToValueAtTime(peakGain, now + atkSec);
    if (s.ampEnvelope === 'PLUCK') {
      envGain.gain.setValueAtTime(peakGain, now + atkSec);
      envGain.gain.exponentialRampToValueAtTime(Math.max(0.0005, peakGain * 0.06), now + atkSec + 0.42);
    }

    // Optional polyphonic Filter (FLT ENV > 0 or Filter Key Tracking active)
    let voiceOutNode: AudioNode = envGain;
    let voiceFilter: BiquadFilterNode | null = null;
    const keyTrackMul = s.filterKeyTrack
      ? Math.pow(2, (Math.max(-24, Math.min(36, midi - 60)) / 12) * 0.7)
      : 1;
    let updateVoiceFilter: (() => void) | null = null;

    if (s.filterOn && (s.filterEnvAmt > 0.08 || s.filterKeyTrack)) {
      const baseHz = Math.min(19500, Math.max(40, this.computeSynthFilterHz(s.filterFreq) * keyTrackMul));
      const vf = ctx.createBiquadFilter();
      voiceFilter = vf;
      vf.type =
        s.filterType === 'HP24' ? 'highpass' : s.filterType === 'BP12' ? 'bandpass' : 'lowpass';
      vf.Q.value = 0.7 + (s.filterRes / 10) * 5.0;
      if (s.filterEnvAmt > 0.08) {
        const peakHz = Math.min(19500, baseHz * (1 + (s.filterEnvAmt / 10) * 6.5));
        vf.frequency.setValueAtTime(baseHz, now);
        vf.frequency.exponentialRampToValueAtTime(Math.max(40, peakHz), now + Math.max(0.012, atkSec * 0.9));
        vf.frequency.exponentialRampToValueAtTime(
          Math.max(40, baseHz),
          now + Math.max(0.015, atkSec) + (s.ampEnvelope === 'PLUCK' ? 0.28 : 0.55)
        );
      } else {
        vf.frequency.setValueAtTime(baseHz, now);
      }
      vf.connect(envGain);
      voiceOutNode = vf;

      updateVoiceFilter = () => {
        const st = this.synthState;
        if (!st) return;
        const kt = st.filterKeyTrack
          ? Math.pow(2, (Math.max(-24, Math.min(36, midi - 60)) / 12) * 0.7)
          : 1;
        const nextHz = st.filterOn
          ? Math.min(19500, Math.max(40, this.computeSynthFilterHz(st.filterFreq) * kt))
          : 20000;
        vf.type =
          st.filterType === 'HP24' ? 'highpass' : st.filterType === 'BP12' ? 'bandpass' : 'lowpass';
        vf.Q.setTargetAtTime(0.7 + (Math.max(0, Math.min(10, st.filterRes)) / 10) * 5.0, ctx.currentTime, 0.015);
        vf.frequency.setTargetAtTime(nextHz, ctx.currentTime, 0.015);
      };
    }

    envGain.connect(synthDest);

    // Vibrato + LFO Pitch Modulation Bus (cents)
    const vibGain = ctx.createGain();
    const computeVibCents = (): number => {
      const st = this.synthState;
      if (!st) return 0;
      let cents = 0;
      if (st.vibratoMode === 'ON') cents += 26;
      else if (st.vibratoMode === 'DLY') cents += 28;
      else if (st.vibratoMode === 'WHL') cents += this.modWheel * 52;
      if (st.lfoModAmt > 0.05 && !st.filterOn) {
        cents += (st.lfoModAmt / 10) * 35;
      }
      return cents;
    };
    const initVibCents = computeVibCents();
    if (s.vibratoMode === 'DLY') {
      vibGain.gain.setValueAtTime(0, now);
      vibGain.gain.linearRampToValueAtTime(initVibCents, now + 0.55);
    } else {
      vibGain.gain.setValueAtTime(initVibCents, now);
    }
    this.synthVibLfoOsc?.connect(vibGain);

    const stopCallbacks: Array<(t: number) => void> = [];
    const bendUpdaters: Array<(semis: number) => void> = [];
    const liveDetuneUpdaters: Array<() => void> = [];
    const cleanupNodes: AudioNode[] = [envGain, vibGain];
    if (voiceFilter) cleanupNodes.push(voiceFilter);

    const baseLayerCount =
      useAnalogEngine && layer.waveform === 'Super Saw'
        ? Math.max(3, s.unison + 3)
        : s.unison === 0
        ? useAnalogEngine && s.detune > 0.15
          ? 2
          : 1
        : s.unison + 1;

    if (!useAnalogEngine) {
      // --- SAMPLES MODE (.nsmp / .nsmp3 / .nsmp4 / .npno / .wav) with Unison, Detune, OscEnv, Glide, Vibrato ---
      const resolved = this.resolveCachedRegion(ctx, layer.timbreId, midi, Math.round(vel * 127));
      if (!resolved) {
        try {
          this.synthVibLfoOsc?.disconnect(vibGain);
        } catch {
          /* ignore */
        }
        envGain.disconnect();
        voiceFilter?.disconnect();
        return undefined;
      }
      const { best, extraDetuneCents } = resolved;
      const hasLoop =
        best.loopStart !== undefined && best.loopEnd !== undefined && best.loopEnd > best.loopStart;
      const oscEnvSemis = (Math.max(-10, Math.min(10, s.oscEnvAmt)) / 10) * 7;

      for (let i = 0; i < baseLayerCount; i++) {
        const layerOffsetNorm =
          baseLayerCount === 1 ? 0 : (i / (baseLayerCount - 1)) * 2 - 1; // -1..+1
        const src = ctx.createBufferSource();
        src.buffer = best.buffer;
        if (hasLoop) {
          src.loop = true;
          src.loopStart = best.loopStart!;
          src.loopEnd = best.loopEnd!;
        }

        const bend = anyPitchStick ? this.pitchBendSemis : 0;
        const startRate = Math.pow(
          2,
          (startMidi - best.rootMidi + bend + oscEnvSemis) / 12
        );
        const targetRate = Math.pow(2, (midi - best.rootMidi + bend) / 12);

        src.playbackRate.setValueAtTime(startRate, now);
        if (Math.abs(oscEnvSemis) > 0.05) {
          src.playbackRate.exponentialRampToValueAtTime(
            Math.max(0.05, Math.pow(2, (startMidi - best.rootMidi + bend) / 12)),
            now + 0.09
          );
        }
        if (shouldGlide && glideSec > 0) {
          src.playbackRate.exponentialRampToValueAtTime(
            Math.max(0.05, targetRate),
            now + Math.max(0.02, glideSec)
          );
        } else if (Math.abs(oscEnvSemis) <= 0.05) {
          src.playbackRate.setValueAtTime(targetRate, now);
        }

        const applyDetuneCents = () => {
          const st = this.synthState;
          const spreadCents =
            layerOffsetNorm *
            ((Math.max(0, Math.min(10, st.detune)) / 10) * 34 + st.unison * 7);
          src.detune.setTargetAtTime(extraDetuneCents + spreadCents, ctx.currentTime, 0.015);
        };
        applyDetuneCents();
        vibGain.connect(src.detune);

        const layerGain = ctx.createGain();
        layerGain.gain.value = (best.gainLinear ?? 1) / Math.sqrt(baseLayerCount);

        if (baseLayerCount > 1 && typeof ctx.createStereoPanner === 'function') {
          const pan = ctx.createStereoPanner();
          pan.pan.value = layerOffsetNorm * 0.65;
          src.connect(layerGain).connect(pan).connect(voiceOutNode);
          cleanupNodes.push(pan);
        } else {
          src.connect(layerGain).connect(voiceOutNode);
        }
        cleanupNodes.push(src, layerGain);

        src.start(now);
        stopCallbacks.push((t: number) => src.stop(t));
        bendUpdaters.push((semis: number) => {
          src.playbackRate.setTargetAtTime(
            Math.pow(2, (midi - best.rootMidi + semis) / 12),
            ctx.currentTime,
            0.008
          );
        });
        liveDetuneUpdaters.push(applyDetuneCents);
      }
    } else {
      // --- ANALOG / FM SYNTH ENGINE (Super Saw, Sawtooth, Square, Pulse 25%, Triangle, Sine FM) ---
      const startFreq = 440 * Math.pow(2, (startMidi - 69) / 12);
      const targetFreq = 440 * Math.pow(2, (midi - 69) / 12);
      const bendFactor = anyPitchStick ? Math.pow(2, this.pitchBendSemis / 12) : 1;
      const ctrlNorm = Math.max(0, Math.min(10, s.oscCtrl)) / 10;
      const envSemis = (Math.max(-10, Math.min(10, s.oscEnvAmt)) / 10) * 12;

      for (let i = 0; i < baseLayerCount; i++) {
        const layerOffsetNorm =
          baseLayerCount === 1 ? 0 : (i / (baseLayerCount - 1)) * 2 - 1;
        const osc = ctx.createOscillator();

        if (layer.waveform === 'Square' || layer.waveform === 'Pulse 25%') {
          osc.type = 'square';
        } else if (layer.waveform === 'Triangle') {
          osc.type = 'triangle';
        } else if (layer.waveform === 'Sine FM') {
          osc.type = 'sine';
        } else {
          osc.type = 'sawtooth';
        }

        const oscEnvPitchFactor =
          layer.waveform !== 'Sine FM' && Math.abs(envSemis) > 0.1
            ? Math.pow(2, envSemis / 12)
            : 1;
        osc.frequency.setValueAtTime(
          Math.max(15, startFreq * bendFactor * oscEnvPitchFactor),
          now
        );
        if (oscEnvPitchFactor !== 1) {
          osc.frequency.exponentialRampToValueAtTime(
            Math.max(15, startFreq * bendFactor),
            now + 0.11
          );
        }
        if (shouldGlide && glideSec > 0) {
          osc.frequency.exponentialRampToValueAtTime(
            Math.max(15, targetFreq * bendFactor),
            now + Math.max(0.02, glideSec)
          );
        }

        const applyAnalogDetune = () => {
          const st = this.synthState;
          const layerSrc = this.getSynthLayerSource(channelKey);
          const spreadCents =
            layerOffsetNorm *
            ((Math.max(0, Math.min(10, st.detune)) / 10) * 38 +
              st.unison * 8 +
              (layerSrc.waveform === 'Super Saw' ? 12 + (st.oscCtrl / 10) * 18 : 0));
          osc.detune.setTargetAtTime(spreadCents, ctx.currentTime, 0.015);
        };
        applyAnalogDetune();
        vibGain.connect(osc.detune);

        const layerGain = ctx.createGain();
        layerGain.gain.value = 1 / Math.sqrt(baseLayerCount);

        // Waveform-specific OSC CTRL & OSC ENV shaping
        if (layer.waveform === 'Sine FM') {
          const modOsc = ctx.createOscillator();
          modOsc.type = 'sine';
          modOsc.frequency.setValueAtTime(targetFreq * 2, now);
          const modDepth = ctx.createGain();
          const baseFmHz = targetFreq * (0.3 + ctrlNorm * 4.2);
          const envFmBoost = Math.max(0, s.oscEnvAmt / 10) * targetFreq * 3.5;
          modDepth.gain.setValueAtTime(baseFmHz + envFmBoost, now);
          if (envFmBoost > 1) {
            modDepth.gain.exponentialRampToValueAtTime(Math.max(1, baseFmHz), now + 0.32);
          }
          modOsc.connect(modDepth).connect(osc.frequency);
          modOsc.start(now);
          stopCallbacks.push((t: number) => modOsc.stop(t));
          cleanupNodes.push(modOsc, modDepth);
        } else if (i === 0 && (layer.waveform === 'Sawtooth' || layer.waveform === 'Triangle') && ctrlNorm > 0.08) {
          // Sub-oscillator blend via OSC CTRL
          const subOsc = ctx.createOscillator();
          subOsc.type = layer.waveform === 'Triangle' ? 'sine' : 'square';
          subOsc.frequency.setValueAtTime(startFreq * 0.5 * bendFactor, now);
          if (shouldGlide && glideSec > 0) {
            subOsc.frequency.exponentialRampToValueAtTime(
              Math.max(15, targetFreq * 0.5 * bendFactor),
              now + Math.max(0.02, glideSec)
            );
          }
          const subGain = ctx.createGain();
          subGain.gain.value = ctrlNorm * 0.45;
          subOsc.connect(subGain).connect(voiceOutNode);
          subOsc.start(now);
          stopCallbacks.push((t: number) => subOsc.stop(t));
          cleanupNodes.push(subOsc, subGain);
        } else if (layer.waveform === 'Pulse 25%' || (layer.waveform === 'Square' && ctrlNorm > 0.08)) {
          // Real analog PWM cancellation via phase-delayed inverted second saw
          osc.type = 'sawtooth';
          const pwmOsc = ctx.createOscillator();
          pwmOsc.type = 'sawtooth';
          pwmOsc.frequency.setValueAtTime(startFreq * bendFactor, now);
          if (shouldGlide && glideSec > 0) {
            pwmOsc.frequency.exponentialRampToValueAtTime(
              Math.max(15, targetFreq * bendFactor),
              now + Math.max(0.02, glideSec)
            );
          }
          const pwmInv = ctx.createGain();
          pwmInv.gain.value = -1;
          const pwmDelay = ctx.createDelay(0.05);
          const duty = layer.waveform === 'Pulse 25%' ? 0.25 + ctrlNorm * 0.2 : 0.5 - ctrlNorm * 0.35;
          pwmDelay.delayTime.setValueAtTime(Math.max(0.0001, duty / Math.max(40, targetFreq)), now);
          pwmOsc.connect(pwmDelay).connect(pwmInv).connect(layerGain);
          pwmOsc.start(now);
          stopCallbacks.push((t: number) => pwmOsc.stop(t));
          cleanupNodes.push(pwmOsc, pwmInv, pwmDelay);
        }

        if (baseLayerCount > 1 && typeof ctx.createStereoPanner === 'function') {
          const pan = ctx.createStereoPanner();
          pan.pan.value = layerOffsetNorm * 0.7;
          osc.connect(layerGain).connect(pan).connect(voiceOutNode);
          cleanupNodes.push(pan);
        } else {
          osc.connect(layerGain).connect(voiceOutNode);
        }
        cleanupNodes.push(osc, layerGain);

        osc.start(now);
        stopCallbacks.push((t: number) => osc.stop(t));
        bendUpdaters.push((semis: number) => {
          osc.frequency.setTargetAtTime(
            targetFreq * Math.pow(2, semis / 12),
            ctx.currentTime,
            0.008
          );
        });
        liveDetuneUpdaters.push(applyAnalogDetune);
      }
    }

    // Dedicated Sub-Oscillator (-1 Octave) in both SAMPLES & ANALOG modes
    const subLvl = Math.max(0, Math.min(10, s.subLevel ?? 0));
    if (subLvl > 0.05) {
      const subStartFreq = 440 * Math.pow(2, (startMidi - 12 - 69) / 12);
      const subTargetFreq = 440 * Math.pow(2, (midi - 12 - 69) / 12);
      const subBendFactor = anyPitchStick ? Math.pow(2, this.pitchBendSemis / 12) : 1;
      const subOsc = ctx.createOscillator();
      subOsc.type = layer.waveform === 'Triangle' || layer.waveform === 'Sine FM' ? 'sine' : 'triangle';
      subOsc.frequency.setValueAtTime(Math.max(15, subStartFreq * subBendFactor), now);
      if (shouldGlide && glideSec > 0) {
        subOsc.frequency.exponentialRampToValueAtTime(
          Math.max(15, subTargetFreq * subBendFactor),
          now + Math.max(0.02, glideSec)
        );
      }
      vibGain.connect(subOsc.detune);
      const subGain = ctx.createGain();
      subGain.gain.value = (subLvl / 10) * 0.58;
      subOsc.connect(subGain).connect(voiceOutNode);
      subOsc.start(now);
      stopCallbacks.push((t: number) => subOsc.stop(t));
      bendUpdaters.push((semis: number) => {
        subOsc.frequency.setTargetAtTime(
          Math.max(15, subTargetFreq * Math.pow(2, semis / 12)),
          ctx.currentTime,
          0.008
        );
      });
      cleanupNodes.push(subOsc, subGain);
    }

    // Dedicated White / Pink Noise Generator
    if (s.noiseMode === 'WHT' || s.noiseMode === 'PNK') {
      const noiseBuf = this.getSynthNoiseBuffer(ctx, s.noiseMode);
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = noiseBuf;
      noiseSrc.loop = true;
      const noiseGain = ctx.createGain();
      noiseGain.gain.value = s.noiseMode === 'PNK' ? 0.24 : 0.16;
      noiseSrc.connect(noiseGain).connect(voiceOutNode);
      noiseSrc.start(now, Math.random() * Math.max(0.1, noiseBuf.duration - 0.1));
      stopCallbacks.push((t: number) => noiseSrc.stop(t));
      cleanupNodes.push(noiseSrc, noiseGain);
    }

    let stopped = false;
    const stop = (immediate = false) => {
      if (stopped) return;
      stopped = true;
      const t = ctx.currentTime;
      const rel = immediate ? 0.025 : relSec;
      const gainParam = envGain.gain as AudioParam & { cancelAndHoldAtTime?: (time: number) => void };
      if (typeof gainParam.cancelAndHoldAtTime === 'function') {
        gainParam.cancelAndHoldAtTime(t);
      } else {
        envGain.gain.cancelScheduledValues(t);
      }
      envGain.gain.setValueAtTime(Math.max(0.0001, envGain.gain.value), t);
      envGain.gain.exponentialRampToValueAtTime(0.0001, t + rel);
      for (const sCb of stopCallbacks) {
        try {
          sCb(t + rel + 0.03);
        } catch {
          /* ignore */
        }
      }
      window.setTimeout(() => {
        try {
          this.synthVibLfoOsc?.disconnect(vibGain);
        } catch {
          /* ignore */
        }
        for (const n of cleanupNodes) {
          try {
            n.disconnect();
          } catch {
            /* ignore */
          }
        }
      }, Math.ceil((rel + 0.08) * 1000));
    };

    if (!isArpStep) {
      const voiceEntry: ActiveVoice = {
        stop,
        midi: rawMidi,
        module: layer.moduleTag,
        sstBus: synthDest instanceof GainNode ? synthDest : undefined,
        timbreId: layer.timbreId,
        setPitchBend: anyPitchStick
          ? (semis: number) => {
              for (const u of bendUpdaters) u(semis);
            }
          : undefined,
        updateSynthLive: () => {
          vibGain.gain.setTargetAtTime(computeVibCents(), ctx.currentTime, 0.02);
          for (const u of liveDetuneUpdaters) u();
          updateVoiceFilter?.();
        },
      };
      this.registerActiveVoice(voiceEntry);
    }

    return stop;
  }

  private getSynthNoiseBuffer(ctx: AudioContext, mode: 'WHT' | 'PNK'): AudioBuffer {
    if (mode === 'WHT' && this.synthWhiteNoiseBuffer && this.synthWhiteNoiseBuffer.sampleRate === ctx.sampleRate) {
      return this.synthWhiteNoiseBuffer;
    }
    if (mode === 'PNK' && this.synthPinkNoiseBuffer && this.synthPinkNoiseBuffer.sampleRate === ctx.sampleRate) {
      return this.synthPinkNoiseBuffer;
    }
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    if (mode === 'WHT') {
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * 0.55;
      }
      this.synthWhiteNoiseBuffer = buf;
    } else {
      // Paul Kellet 7-pole pink noise filter
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
        b6 = white * 0.115926;
      }
      this.synthPinkNoiseBuffer = buf;
    }
    return buf;
  }

  /* ---------------- STRINGS SECTION ---------------- */

  private spawnStringsVoice(ctx: AudioContext, midi: number, vel: number) {
    const st = this.stringsState;
    if (!st.timbreId) return;
    const bus = this.getActiveSstBus('strings') || this.busGains.strings;
    const rawMidi = midi - st.octaveShift * 12;

    const atk =
      st.articulation === 'PIZZICATO' || st.articulation === 'STACCATO'
        ? 0.008
        : st.articulation === 'LEGATO'
        ? Math.max(0.08, 0.05 + st.attack * 0.09)
        : 0.045 + st.attack * 0.09;
    const rel = st.articulation === 'PIZZICATO' ? 0.25 : 0.18 + st.release * 0.16;

    const layerSpecs: Array<{ targetMidi: number; gainMult: number; detuneCents: number; pan: number }> = [];
    const ensembleSpread =
      st.ensembleMode === 'SYMPHONIC' ? 5.5 : st.ensembleMode === 'CHAMBER' ? 3.2 : st.ensembleMode === 'SYNTH STR' ? 7.0 : 0;

    if (ensembleSpread > 0) {
      layerSpecs.push({ targetMidi: midi, gainMult: 0.72, detuneCents: -ensembleSpread, pan: -0.32 });
      layerSpecs.push({ targetMidi: midi, gainMult: 0.72, detuneCents: ensembleSpread, pan: 0.32 });
    } else {
      layerSpecs.push({ targetMidi: midi, gainMult: 1.0, detuneCents: 0, pan: 0 });
    }
    if (st.octaveLayer) {
      layerSpecs.push({ targetMidi: Math.min(127, midi + 12), gainMult: 0.56, detuneCents: 2.5, pan: 0.18 });
    }
    if (st.subOctave) {
      layerSpecs.push({ targetMidi: Math.max(0, midi - 12), gainMult: 0.58, detuneCents: -2.0, pan: -0.18 });
    }

    if (this.tryPlaySpessaSoundFont('strings', st.timbreId, midi, vel, 'strings', rawMidi)) {
      if (st.octaveLayer) {
        this.tryPlaySpessaSoundFont('strings', st.timbreId, Math.min(127, midi + 12), vel * 0.62, 'strings', rawMidi);
      }
      if (st.subOctave) {
        this.tryPlaySpessaSoundFont('strings', st.timbreId, Math.max(0, midi - 12), vel * 0.65, 'strings', rawMidi);
      }
      return;
    }

    const baseLevel = vel * 0.4;
    const midiVel = Math.round(vel * 127);
    for (let i = 0; i < layerSpecs.length; i++) {
      const spec = layerSpecs[i];
      this.tryPlayCachedSample(
        ctx,
        st.timbreId,
        spec.targetMidi,
        baseLevel * spec.gainMult,
        bus,
        atk,
        rel,
        'strings',
        rawMidi,
        midiVel,
        true,
        true,
        { detuneCents: spec.detuneCents, pan: spec.pan }
      );
    }
  }

  /* ---------------- CONTINUOUS PADS ---------------- */

  public async toggleContinuousPadKey(key: string, forcePlay = true) {
    if (this.isNativeDesktopActive()) {
      if (forcePlay && this.padsState?.on && this.padsState?.timbreId) {
        nativeAudioBridge.sendCommand({
          type: 'startPad',
          key,
          timbreId: this.padsState.timbreId,
          addFifth: Boolean(this.padsState.addFifth),
          addOctave: Boolean(this.padsState.addOctave),
          level: this.padsState.level,
          cutoff: this.padsState.cutoff,
        });
      } else {
        nativeAudioBridge.sendCommand({ type: 'stopPad' });
      }
      return;
    }
    if (this.isWebEngineDisabled()) return;
    const ctx = await this.ensureContext(this.audioSettings?.latencyHint || 'interactive');
    if (!ctx) return;
    if (forcePlay) {
      this.updateContinuousPadAudio(key, true);
    }
  }

  private computePadCutoffHz(
    cutoff: number,
    character?: ContinuousPadsModuleState['character']
  ): number {
    const clamped = Math.max(0, Math.min(10, cutoff));
    const scale =
      character === 'WARM'
        ? 0.45
        : character === 'SUB OCT'
        ? 0.65
        : character === 'AIRY'
        ? 1.65
        : character === 'SHIMMER'
        ? 1.35
        : 1.0;
    return Math.max(90, Math.min(20000, 110 * Math.pow(109, clamped / 10) * scale));
  }

  private detectSampleBaseSemitone(timbre?: TimbreItem): number {
    if (!timbre) return 0;
    if (typeof timbre.rootMidi === 'number' && timbre.rootMidi >= 0) {
      return ((timbre.rootMidi % 12) + 12) % 12;
    }
    const str = `${timbre.name || ''} ${timbre.fileName || ''}`;
    const match = str.match(/(?:^|[\s_\-#])([A-G][#b]?)(?:[\s_\-#]|$|m|maj|min)/i);
    if (match) {
      const parsedKey = match[1].toUpperCase();
      if (PAD_KEY_TO_SEMITONE[parsedKey] !== undefined) {
        return PAD_KEY_TO_SEMITONE[parsedKey];
      }
    }
    return 0; // Default sample base is C
  }

  public stopContinuousPad() {
    if (this.isNativeDesktopActive()) {
      nativeAudioBridge.sendCommand({ type: 'stopPad' });
    }
    const fadeSec = Math.max(0.8, Math.min(8.0, this.padsState?.crossfadeTime || 3.0));
    for (const stopFn of this.activePadStopCallbacks) {
      try {
        stopFn(fadeSec);
      } catch {
        // ignore
      }
    }
    this.activePadStopCallbacks = [];
    this.currentPadFilter = null;
    this.currentPadBodyFilter = null;
    this.currentPadAirFilter = null;
    this.currentPadXfadeGain = null;
    this.currentPadDirectGain = null;
    this.currentPadShimmerReverbGain = null;
    this.currentPadLastTimbreId = null;
    this.currentPadLastCharacter = null;
  }

  private updateContinuousPadAudio(forcedKey?: string, forcePlaying?: boolean) {
    const p = this.padsState;
    if (!p || !this.ctx || !this.busGains.pads) return;

    const shouldPlay = forcePlaying ?? p.isPlaying;
    const targetKey = forcedKey ?? p.selectedKey;
    const isTimbreChange = this.currentPadLastTimbreId !== null && this.currentPadLastTimbreId !== p.timbreId;
    const isCharChange =
      this.currentPadLastCharacter !== null && this.currentPadLastCharacter !== p.character;
    this.currentPadLastTimbreId = p.timbreId;
    this.currentPadLastCharacter = p.character;
    const fadeSec =
      isTimbreChange || isCharChange
        ? 0.28
        : Math.max(0.8, Math.min(8.0, p.crossfadeTime || 3.0));

    // Smoothly fade out previous pad voice(s) over fadeSec (crossfade duration)
    for (const stopFn of this.activePadStopCallbacks) {
      try {
        stopFn(fadeSec);
      } catch {
        // ignore
      }
    }
    this.activePadStopCallbacks = [];
    this.currentPadFilter = null;
    this.currentPadBodyFilter = null;
    this.currentPadAirFilter = null;
    this.currentPadXfadeGain = null;
    this.currentPadDirectGain = null;
    this.currentPadShimmerReverbGain = null;

    if (this.isNativeDesktopActive()) return;
    if (!p.on || !shouldPlay || !targetKey || !p.timbreId) return;

    const padTimbre = this.timbresById.get(p.timbreId);
    if (!padTimbre || !padTimbre.isUserImported) return;

    const ctx = this.ctx;
    const bus = this.busGains.pads;
    bus.gain.setTargetAtTime(this.faderToGain(p.level) * 0.52, ctx.currentTime, 0.05);

    const now = ctx.currentTime;

    // Master pad voice gain with crossfade ramp
    const masterPadGain = ctx.createGain();
    masterPadGain.gain.setValueAtTime(0.0001, now);
    masterPadGain.gain.linearRampToValueAtTime(0.5, now + fadeSec * 0.85);

    // 1. Cutoff Lowpass Filter (scaled by PAD TYPE character)
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(this.computePadCutoffHz(p.cutoff, p.character), now);
    filter.Q.value = p.character === 'WARM' ? 1.3 : 1.0;
    this.currentPadFilter = filter;

    // 1b. Body Low-Shelf EQ for WARM & SUB OCT characters
    const bodyFilter = ctx.createBiquadFilter();
    bodyFilter.type = 'lowshelf';
    bodyFilter.frequency.setValueAtTime(240, now);
    const bodyBoost =
      p.character === 'WARM' ? 3.0 : p.character === 'SUB OCT' ? 4.2 : p.character === 'AIRY' ? -2.0 : 0;
    bodyFilter.gain.setValueAtTime(bodyBoost, now);
    this.currentPadBodyFilter = bodyFilter;
    filter.connect(bodyFilter);

    // 2. Air Sparkle High-Shelf Filter (SHIMMER air presence + PAD TYPE character)
    const airFilter = ctx.createBiquadFilter();
    airFilter.type = 'highshelf';
    airFilter.frequency.setValueAtTime(p.character === 'AIRY' ? 3600 : 4200, now);
    const charAirOffset =
      p.character === 'AIRY'
        ? 5.5
        : p.character === 'SHIMMER'
        ? 6.5
        : p.character === 'WARM'
        ? -2.0
        : p.character === 'SUB OCT'
        ? -1.0
        : 0;
    const initialAirGain =
      (Math.max(0, Math.min(10, p.shimmer)) / 10) * 9.0 + charAirOffset;
    airFilter.gain.setValueAtTime(initialAirGain, now);
    this.currentPadAirFilter = airFilter;
    bodyFilter.connect(airFilter);

    // Optional shimmer reverb feed
    if (this.reverbSendGain) {
      const shimmerReverbSend = ctx.createGain();
      const charRevOffset =
        p.character === 'AIRY' ? 0.16 : p.character === 'SHIMMER' ? 0.28 : 0;
      const initRevSend = (Math.max(0, Math.min(10, p.shimmer)) / 10) * 0.55 + charRevOffset;
      shimmerReverbSend.gain.setValueAtTime(initRevSend, now);
      this.currentPadShimmerReverbGain = shimmerReverbSend;
      airFilter.connect(shimmerReverbSend).connect(this.reverbSendGain);
    }

    // 3. Dual-Path Real-Time XFADE Network: Direct + Ambient Diffusion Decorrelator
    const normXfade = (Math.max(1, Math.min(8, p.crossfadeTime || 3.0)) - 1) / 7;

    // Direct focused path
    const directGain = ctx.createGain();
    directGain.gain.setValueAtTime(1.0 - normXfade * 0.45, now);
    this.currentPadDirectGain = directGain;
    airFilter.connect(directGain).connect(masterPadGain);

    // Crossfade ambient diffusion path
    const xfadeAmbientGain = ctx.createGain();
    xfadeAmbientGain.gain.setValueAtTime(normXfade * 0.85, now);
    this.currentPadXfadeGain = xfadeAmbientGain;

    // Stereo decorrelator diffuser
    const delayL = ctx.createDelay();
    delayL.delayTime.value = 0.024;
    const delayR = ctx.createDelay();
    delayR.delayTime.value = 0.038;

    const diffFilter = ctx.createBiquadFilter();
    diffFilter.type = 'lowpass';
    diffFilter.frequency.value = 4500;

    const feedbackL = ctx.createGain();
    feedbackL.gain.value = 0.28;
    const feedbackR = ctx.createGain();
    feedbackR.gain.value = 0.24;

    delayL.connect(feedbackL).connect(delayL);
    delayR.connect(feedbackR).connect(delayR);

    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);

    airFilter.connect(diffFilter).connect(splitter);
    splitter.connect(delayL, 0);
    splitter.connect(delayR, 1 > 0 ? 1 : 0);
    delayL.connect(merger, 0, 0);
    delayR.connect(merger, 0, 1);

    merger.connect(xfadeAmbientGain).connect(masterPadGain);
    if (this.reverbSendGain) {
      const xfadeReverbSend = ctx.createGain();
      xfadeReverbSend.gain.setValueAtTime(0.35 * normXfade, now);
      xfadeAmbientGain.connect(xfadeReverbSend).connect(this.reverbSendGain);
    }

    masterPadGain.connect(bus);

    const sources: Array<{ stop: (when?: number) => void }> = [];

    // Calculate key transposition semitones relative to sample base (default C)
    const targetSemitone = PAD_KEY_TO_SEMITONE[targetKey] ?? 0;
    const baseSemitone = this.detectSampleBaseSemitone(padTimbre);
    let semitoneDelta = targetSemitone - baseSemitone;
    while (semitoneDelta > 6) semitoneDelta -= 12;
    while (semitoneDelta < -5) semitoneDelta += 12;

    // Stop and reset any Spessa pad playback if active
    const prevPadCh = this.activePadSpessaCh;
    if (this.activePadFadeTimer !== null) {
      window.clearInterval(this.activePadFadeTimer);
      this.activePadFadeTimer = null;
      if (this.spessaSynth && this.activePadSpessaNotes.length > 0) {
        for (const n of this.activePadSpessaNotes) {
          this.spessaSynth.noteOff(prevPadCh, n);
        }
        this.activePadSpessaNotes = [];
        this.spessaSynth.controllerChange(prevPadCh, 11, 127);
      }
    }

    // --- CASE A: SoundFont (.sf2 / .sf3) ---
    if (this.spessaSynth && this.loadedSoundBanks.has(p.timbreId)) {
      this.syncSpessaChannels();
      const padCh = this.activeSpessaChannel.pads;
      this.activePadSpessaCh = padCh;
      this.spessaSynth.controllerChange(padCh, 11, 127);
      this.sendSpessaCC(padCh, 74, (Math.max(0, Math.min(10, p.cutoff)) / 10) * 127);
      const rootMidi = 60 + targetSemitone;
      const padNotes = [rootMidi];
      if (p.addFifth) padNotes.push(rootMidi + 7);
      if (p.addOctave) padNotes.push(rootMidi + 12);
      this.activePadSpessaNotes = padNotes;
      for (const n of padNotes) {
        this.spessaSynth.noteOn(padCh, n, 102);
      }
      const stopVoice = (fadeOutSec: number) => {
        if (this.activePadFadeTimer !== null) {
          window.clearInterval(this.activePadFadeTimer);
          this.activePadFadeTimer = null;
        }
        const steps = Math.max(4, Math.round(fadeOutSec / 0.05));
        let step = 0;
        this.activePadFadeTimer = window.setInterval(() => {
          step++;
          const expr = Math.max(0, Math.round(127 * (1 - step / steps)));
          this.spessaSynth?.controllerChange(padCh, 11, expr);
          if (step >= steps) {
            if (this.activePadFadeTimer !== null) {
              window.clearInterval(this.activePadFadeTimer);
              this.activePadFadeTimer = null;
            }
            for (const n of padNotes) {
              this.spessaSynth?.noteOff(padCh, n);
            }
            if (this.activePadSpessaNotes === padNotes) {
              this.activePadSpessaNotes = [];
            }
            this.spessaSynth?.controllerChange(padCh, 11, 127);
          }
        }, 50);

        const t = ctx.currentTime;
        masterPadGain.gain.cancelScheduledValues(t);
        masterPadGain.gain.setValueAtTime(Math.max(0.0001, masterPadGain.gain.value), t);
        masterPadGain.gain.exponentialRampToValueAtTime(0.0001, t + fadeOutSec);
        for (const s of sources) {
          try {
            s.stop(t + fadeOutSec + 0.1);
          } catch {
            /* ignore */
          }
        }
      };
      this.activePadStopCallbacks.push(stopVoice);
      return;
    }

    // --- CASE B: Sample Pad (.wav, .flac, .sfz, .nsmp, .nsmp3, .nsmp4, .npno, custom user file) ---
    const isSampleTimbre = Boolean(
      padTimbre.isUserImported ||
        padTimbre.format === 'wav' ||
        padTimbre.format === 'flac' ||
        padTimbre.format === 'sfz' ||
        padTimbre.format === 'npno' ||
        padTimbre.format === 'nsmp' ||
        padTimbre.format === 'nsmp3' ||
        padTimbre.format === 'nsmp4' ||
        this.sampleCache.has(p.timbreId) ||
        this.npnoCache.has(p.timbreId)
    );

    if (isSampleTimbre) {
      const targetMidi = 60 + targetSemitone; // C4–B4 central register
      const regions = this.sampleCache.get(p.timbreId);
      const hasCachedSample = Boolean((regions && regions.length > 0) || this.npnoCache.has(p.timbreId));

      if (hasCachedSample) {
        const isMappedOrPitchedInstrument = Boolean(
          padTimbre.format === 'npno' ||
            padTimbre.format === 'nsmp' ||
            padTimbre.format === 'nsmp3' ||
            padTimbre.format === 'nsmp4' ||
            padTimbre.format === 'sfz' ||
            this.npnoCache.has(p.timbreId) ||
            (regions && regions.length > 1) ||
            (regions?.[0]?.lowKey !== undefined) ||
            typeof padTimbre.rootMidi === 'number'
        );

        const spawnPadLayer = (
          midiNote: number,
          fallbackSemiOffset: number,
          layerGain: number
        ) => {
          let region: CachedSampleRegion | undefined;
          let rate = 1;

          if (isMappedOrPitchedInstrument) {
            const resolved =
              this.resolveCachedRegion(ctx, p.timbreId, midiNote, 100) ||
              this.resolveCachedRegion(ctx, p.timbreId, targetMidi, 100);
            if (!resolved) return;
            region = resolved.best;
            const detuneSemis = (resolved.extraDetuneCents || 0) / 100;
            rate = Math.pow(2, (midiNote - region.rootMidi + detuneSemis) / 12);
          } else if (regions && regions[0]) {
            // Unmapped single-file .wav continuous pad drone: keep native register around 1.0x
            region = regions[0];
            rate = Math.pow(2, (semitoneDelta + fallbackSemiOffset) / 12);
          }

          if (!region) return;
          const src = ctx.createBufferSource();
          src.buffer = region.buffer;
          src.loop = true;
          if (
            region.loopStart !== undefined &&
            region.loopEnd !== undefined &&
            region.loopEnd > region.loopStart
          ) {
            src.loopStart = region.loopStart;
            src.loopEnd = region.loopEnd;
          }
          src.playbackRate.value = rate;

          const effectiveGain = layerGain * (region.gainLinear ?? 1);
          if (effectiveGain !== 1) {
            const gNode = ctx.createGain();
            gNode.gain.value = effectiveGain;
            src.connect(gNode).connect(filter);
          } else {
            src.connect(filter);
          }
          src.start(now);
          sources.push(src);
        };

        spawnPadLayer(targetMidi, 0, 1);

        // Harmonic layer +5TH
        if (p.addFifth) {
          spawnPadLayer(targetMidi + 7, 7, 0.35);
        }

        // Harmonic layer +OCT
        if (p.addOctave) {
          spawnPadLayer(targetMidi + 12, 12, 0.28);
        }

        // PAD TYPE character extra harmonic layers (SUB OCT / SHIMMER)
        if (p.character === 'SUB OCT') {
          spawnPadLayer(targetMidi - 12, -12, 0.42);
        } else if (p.character === 'SHIMMER') {
          spawnPadLayer(p.addOctave ? targetMidi + 24 : targetMidi + 12, p.addOctave ? 24 : 12, 0.22);
        }
      } else {
        // Sample not yet in cache — trigger preload without oscillator fallback
        void (async () => {
          await this.preloadTimbreBinary(padTimbre);
          if (this.padsState?.isPlaying && this.padsState?.timbreId === p.timbreId) {
            this.updateContinuousPadAudio();
          }
        })();
      }
    }

    const stopVoice = (fadeOutSec: number) => {
      const t = ctx.currentTime;
      masterPadGain.gain.cancelScheduledValues(t);
      masterPadGain.gain.setValueAtTime(Math.max(0.0001, masterPadGain.gain.value), t);
      masterPadGain.gain.exponentialRampToValueAtTime(0.0001, t + fadeOutSec);
      for (const s of sources) {
        try {
          s.stop(t + fadeOutSec + 0.15);
        } catch {
          // ignore
        }
      }
      setTimeout(() => {
        try {
          masterPadGain.disconnect();
          directGain.disconnect();
          xfadeAmbientGain.disconnect();
          diffFilter.disconnect();
          splitter.disconnect();
          merger.disconnect();
        } catch {
          // ignore
        }
      }, Math.ceil((fadeOutSec + 0.25) * 1000));
    };

    this.activePadStopCallbacks.push(stopVoice);
  }

  /* ---------------- DRUM PADS (16 COLORED PADS) ---------------- */

  private async ensureDrumPadSampleLoaded(timbreId: string): Promise<boolean> {
    if (!timbreId) return false;
    if (this.isNativeDesktopActive()) {
      const known = this.timbresById.get(timbreId);
      if (known?.isUserImported) {
        await nativeAudioBridge.ensureTimbreTransferred(known, loadTimbreBinaryFromDB);
      }
      return true;
    }
    if (this.isWebEngineDisabled()) return false;
    if (this.sampleCache.has(timbreId)) return true;

    const existingPromise = this.loadingPromises.get(timbreId);
    if (existingPromise) {
      await existingPromise;
      return this.sampleCache.has(timbreId);
    }

    const knownItem = this.timbresById.get(timbreId);
    if (knownItem && knownItem.isUserImported) {
      await this.preloadTimbreBinary(knownItem);
      if (this.sampleCache.has(timbreId)) return true;
    }

    this.loadingTimbres.add(timbreId);
    const task = (async () => {
      try {
        const ctx = await this.ensureContext(this.audioSettings?.latencyHint || 'interactive');
        if (!ctx) return;
        const binary = await loadTimbreBinaryFromDB(timbreId);
        if (!binary) return;
        const decoded = await decodeAudioDataSafe(ctx, binary);
        const regions = [{ rootMidi: knownItem?.rootMidi ?? 60, buffer: decoded }];
        this.sampleCache.set(timbreId, regions);
        this.sampleCacheBytes.set(timbreId, this.estimateRegionsBytes(regions));
        this.pruneAudioCaches(timbreId);
      } catch {
        // Ignore if binary cannot be decoded
      } finally {
        this.loadingTimbres.delete(timbreId);
        this.loadingPromises.delete(timbreId);
      }
    })();

    this.loadingPromises.set(timbreId, task);
    await task;
    return this.sampleCache.has(timbreId);
  }

  public triggerDrumPad(padId: number, velocity = 0.9): Promise<void> | void {
    const targetPad = this.drumsState?.pads.find((p) => p.id === padId);
    if (this.isNativeDesktopActive()) {
      if (!this.drumsState?.on || !targetPad) return;
      this.notifyPadActivity(padId);
      nativeAudioBridge.sendCommand({
        type: 'triggerDrumPad',
        padId,
        timbreId: targetPad.timbreId,
        velocity,
        level: targetPad.level,
        pitch: targetPad.pitch,
        pan: targetPad.pan,
        loop: targetPad.loop,
        loopTempo: targetPad.loopTempo ?? 120,
      });
      return;
    }
    if (this.isWebEngineDisabled()) {
      nativeAudioBridge.maybeAutoConnect(this.audioSettings);
      return;
    }
    const needsLoad = Boolean(targetPad?.timbreId && !this.sampleCache.has(targetPad.timbreId));

    if (!needsLoad && this.ctx && this.ctx.state === 'running') {
      this.triggerDrumPadWithContext(this.ctx, padId, velocity);
      return;
    }
    return this.ensureContext(this.audioSettings?.latencyHint || 'interactive').then(async (ctx) => {
      if (!ctx) return;
      const latestPad = this.drumsState?.pads.find((p) => p.id === padId);
      if (latestPad?.timbreId && !this.sampleCache.has(latestPad.timbreId)) {
        await this.ensureDrumPadSampleLoaded(latestPad.timbreId);
      }
      this.triggerDrumPadWithContext(ctx, padId, velocity);
    });
  }

  public isAnyDrumLoopPlaying(): boolean {
    return this.drumPresetPlaybackActive;
  }

  public stopAllDrumLoops() {
    if (this.isNativeDesktopActive()) {
      nativeAudioBridge.sendCommand({ type: 'stopDrumLoops' });
    }
    for (const entry of this.drumLoopStops.values()) entry.stop();
    this.drumLoopStops.clear();
    this.drumPresetLoopPadIds.clear();
    this.drumPresetPlaybackActive = false;
    this.syncDrumLoopPlayingFlag();
  }

  public async startDrumPresetPlayback(presetPads?: DrumPadSlot[]) {
    if (!this.drumsState || !presetPads || presetPads.length === 0) return;

    if (this.isNativeDesktopActive()) {
      if (!this.drumsState.on) return;
      const loopedPads = presetPads.filter((p) => p.loop && Boolean(p.timbreId));
      const customPads = presetPads.filter((p) => Boolean(p.timbreId));
      const padsToStart = loopedPads.length > 0 ? loopedPads : customPads;
      if (padsToStart.length === 0) return;
      this.stopAllDrumLoops();
      if (loopedPads.length > 0) {
        this.drumPresetPlaybackActive = true;
        this.syncDrumLoopPlayingFlag();
      }
      for (const pad of padsToStart) {
        await this.ensureDrumPadSampleLoaded(pad.timbreId!);
        this.notifyPadActivity(pad.id);
        nativeAudioBridge.sendCommand({
          type: 'triggerDrumPad',
          padId: pad.id,
          timbreId: pad.timbreId,
          velocity: 0.92,
          level: pad.level,
          pitch: pad.pitch,
          pan: pad.pan,
          loop: pad.loop,
          loopTempo: pad.loopTempo ?? 120,
        });
      }
      return;
    }

    if (this.isWebEngineDisabled()) return;
    const ctx = await this.ensureContext(this.audioSettings?.latencyHint || 'interactive');
    if (!ctx || !this.drumsState.on) return;

    const loopedPads = presetPads.filter((p) => p.loop && Boolean(p.timbreId));
    const customPads = presetPads.filter((p) => Boolean(p.timbreId));
    const padsToStart = loopedPads.length > 0 ? loopedPads : customPads;
    if (padsToStart.length === 0) return;

    const pendingTimbreIds = padsToStart
      .map((p) => p.timbreId)
      .filter((tid): tid is string => Boolean(tid && !this.sampleCache.has(tid)));
    if (pendingTimbreIds.length > 0) {
      await Promise.all(pendingTimbreIds.map((tid) => this.ensureDrumPadSampleLoaded(tid)));
    }
    if (!this.drumsState?.on || !this.ctx) return;

    this.stopAllDrumLoops();

    if (loopedPads.length > 0) {
      this.drumPresetPlaybackActive = true;
      for (const pad of loopedPads) {
        this.drumPresetLoopPadIds.add(pad.id);
        this.triggerDrumPadWithContext(this.ctx, pad.id, 0.92, pad);
      }
      this.syncDrumLoopPlayingFlag();
      return;
    }

    for (const pad of padsToStart) {
      this.triggerDrumPadWithContext(this.ctx, pad.id, 0.92, pad);
    }
  }

  private syncDrumLoopPlayingFlag() {
    if (this.drumPresetPlaybackActive) {
      const anyPresetPadStillLooping = Array.from(this.drumPresetLoopPadIds).some((id) =>
        this.drumLoopStops.has(id)
      );
      if (!anyPresetPadStillLooping) {
        this.drumPresetPlaybackActive = false;
        this.drumPresetLoopPadIds.clear();
      }
    }
    const playing = this.drumPresetPlaybackActive;
    if (playing !== this.lastDrumLoopPlaying) {
      this.lastDrumLoopPlaying = playing;
      for (const cb of this.drumLoopStateListeners) cb(playing);
    }
  }

  private triggerDrumPadWithContext(
    ctx: AudioContext,
    padId: number,
    velocity: number,
    padOverride?: DrumPadSlot
  ) {
    if (!this.drumsState?.on) return;
    const pad = padOverride ?? this.drumsState.pads.find((p) => p.id === padId);
    if (!pad) return;

    this.notifyPadActivity(padId);

    // Always clear any existing loop on this pad; if loop is enabled, act as toggle-off
    if (this.drumLoopStops.has(padId)) {
      this.drumLoopStops.get(padId)?.stop();
      this.drumLoopStops.delete(padId);
      this.syncDrumLoopPlayingFlag();
      if (pad.loop && !padOverride) return;
    }

    const mode = this.playDrumPadHit(ctx, pad, velocity, pad.loop);
    if (!pad.loop || mode !== 'interval') return;

    const initialBpm = Math.max(30, Math.min(500, pad.loopTempo ?? 120));
    const entry = {
      mode: 'interval' as const,
      active: true,
      loopEnabled: true,
      bpm: initialBpm,
      lastTickMs: performance.now(),
      timerId: null as number | null,
      stop: () => {
        entry.active = false;
        entry.loopEnabled = false;
        if (entry.timerId !== null) {
          window.clearTimeout(entry.timerId);
          entry.timerId = null;
        }
      },
      setLoop: (loop: boolean) => {
        entry.loopEnabled = loop;
        if (!loop) {
          entry.active = false;
          if (entry.timerId !== null) {
            window.clearTimeout(entry.timerId);
            entry.timerId = null;
          }
          if (this.drumLoopStops.get(padId) === entry) {
            this.drumLoopStops.delete(padId);
          }
        }
      },
      setTempo: (newBpm: number) => {
        const clamped = Math.max(30, Math.min(500, newBpm));
        if (entry.bpm === clamped) return;
        entry.bpm = clamped;
        if (!entry.active || !entry.loopEnabled) return;
        if (entry.timerId !== null) {
          window.clearTimeout(entry.timerId);
          entry.timerId = null;
        }
        const intervalMs = 60000 / clamped;
        const elapsed = performance.now() - entry.lastTickMs;
        scheduleNext(Math.max(12, intervalMs - elapsed));
      },
    };

    const scheduleNext = (delayMs: number) => {
      if (!entry.active || !entry.loopEnabled) return;
      entry.timerId = window.setTimeout(() => {
        entry.timerId = null;
        if (!entry.active || !entry.loopEnabled || !this.drumsState?.on || !this.ctx) {
          if (this.drumLoopStops.get(padId) === entry) {
            this.drumLoopStops.delete(padId);
            this.syncDrumLoopPlayingFlag();
          }
          return;
        }
        const latestPad = padOverride ?? this.drumsState.pads.find((p) => p.id === padId);
        if (!latestPad || !latestPad.loop) {
          entry.active = false;
          if (this.drumLoopStops.get(padId) === entry) {
            this.drumLoopStops.delete(padId);
            this.syncDrumLoopPlayingFlag();
          }
          return;
        }
        entry.lastTickMs = performance.now();
        this.notifyPadActivity(padId);
        this.playDrumPadHit(this.ctx, latestPad, velocity, false);
        const nextBpm = Math.max(30, Math.min(500, latestPad.loopTempo ?? entry.bpm));
        entry.bpm = nextBpm;
        scheduleNext(60000 / nextBpm);
      }, delayMs);
    };

    this.drumLoopStops.set(padId, entry);
    this.syncDrumLoopPlayingFlag();
    scheduleNext(60000 / initialBpm);
  }

  private playDrumPadHit(
    ctx: AudioContext,
    pad: DrumPadSlot,
    velocity: number,
    _allowBufferLoop: boolean
  ): 'buffer' | 'interval' | 'none' {
    if (!pad.timbreId) return 'none';
    const bus = this.busGains.drums;
    if (!bus) return 'none';

    const regions = this.sampleCache.get(pad.timbreId);
    if (!regions || !regions[0]) {
      void this.ensureDrumPadSampleLoaded(pad.timbreId);
      return 'interval';
    }

    // Perceptual audio taper curve for precise volume control
    const normLevel = Math.max(0, Math.min(100, pad.level)) / 100;
    const gain = Math.pow(normLevel, 2) * velocity * 0.62;
    let panner: AudioNode;
    if (typeof ctx.createStereoPanner === 'function') {
      const sp = ctx.createStereoPanner();
      sp.pan.value = pad.pan / 50;
      panner = sp;
    } else {
      const fallbackGain = ctx.createGain();
      fallbackGain.gain.value = 1;
      panner = fallbackGain;
    }
    panner.connect(bus);

    const audioBuf = regions[0].buffer;
    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.loop = false;
    src.playbackRate.value = Math.pow(2, pad.pitch / 12);
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g).connect(panner);
    src.onended = () => {
      try {
        src.disconnect();
        g.disconnect();
        panner.disconnect();
      } catch {
        // ignore
      }
    };
    src.start();
    return 'interval';
  }

  /* ---------------- MIDI (NATIVE TAURI COREMIDI/WINMM + WEBMIDI) ---------------- */

  public isMidiRuntimeSupported(): boolean {
    return (
      nativeAudioBridge.isTauriRuntime() ||
      (typeof navigator !== 'undefined' && Boolean(navigator.requestMIDIAccess))
    );
  }

  private mapNativeMidiPorts(
    ports: Array<{ id: string; name: string; manufacturer: string; state: string; connection: string }>
  ): MidiDeviceInfo[] {
    return ports.map((p) => ({
      id: p.id,
      name: p.name || 'Controlador MIDI',
      manufacturer: p.manufacturer || 'CoreMIDI / WinMM',
      state: p.state || 'connected',
      connection: p.connection || 'open',
    }));
  }

  private processMidiBytes(inputId: string, inputName: string, data: ArrayLike<number>) {
    if (!data || data.length === 0) return;
    const status = data[0];
    // Ignore MIDI clock / active sensing real-time messages
    if (status >= 0xf8) return;
    if (data.length < 2) return;

    const selectedId = this.audioSettings?.selectedMidiInputId || 'all';
    if (selectedId !== 'all' && inputId !== selectedId) return;

    const devTag = inputName ? `[${inputName}] ` : '';
    const cmd = status & 0xf0;
    const ch = (status & 0x0f) + 1;
    const d1 = data[1];
    const d2 = data.length > 2 ? data[2] : 0;

    if (cmd === 0x90 && d2 > 0) {
      this.notifyMidiActivity(`${devTag}CH${ch} NOTE ON ${d1} VEL ${d2}`);
      if (this.rawMidiIntercept?.({ msgType: 'note', channel: ch, number: d1, value: d2 })) {
        return;
      }
      void this.noteOn(d1, d2 / 127, ch, inputId);
    } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
      this.noteOff(d1, inputId);
    } else if (cmd === 0xb0) {
      this.notifyMidiActivity(`${devTag}CH${ch} CC${d1} VAL ${d2}`);
      this.rawMidiIntercept?.({ msgType: 'cc', channel: ch, number: d1, value: d2 });
      if (d1 === 64) {
        this.setSustain(d2 >= 64);
      } else if (d1 === 1) {
        this.setModWheel(d2 / 127);
      }
    } else if (cmd === 0xc0) {
      this.notifyMidiActivity(`${devTag}CH${ch} PC ${d1}`);
    } else if (cmd === 0xd0) {
      this.notifyMidiActivity(`${devTag}CH${ch} AFTERTOUCH ${d1}`);
      if (this.masterState?.morphAftertouch) {
        this.setModWheel(d1 / 127);
      }
    } else if (cmd === 0xa0) {
      this.notifyMidiActivity(`${devTag}CH${ch} POLY AT ${d1} VAL ${d2}`);
    } else if (cmd === 0xe0) {
      const bendVal = ((d2 << 7) | d1) - 8192;
      this.notifyMidiActivity(`${devTag}CH${ch} PITCH BEND ${bendVal}`);
      this.setPitchBend((bendVal / 8192) * 2);
    }
  }

  public async initWebMidi(): Promise<{ supported: boolean; devices: MidiDeviceInfo[]; error?: string }> {
    if (nativeAudioBridge.isTauriRuntime()) {
      const ports = this.nativeMidiActive
        ? await nativeAudioBridge.refreshNativeMidiPorts()
        : await nativeAudioBridge.startNativeMidiMonitor(
            (ev) => this.processMidiBytes(ev.portId, ev.portName, ev.bytes),
            (nextPorts) => {
              this.nativeMidiDevices = this.mapNativeMidiPorts(nextPorts);
              for (const cb of this.midiListeners) cb(this.nativeMidiDevices);
            }
          );

      if (ports !== null) {
        this.nativeMidiActive = true;
        this.nativeMidiDevices = this.mapNativeMidiPorts(ports);
        for (const cb of this.midiListeners) cb(this.nativeMidiDevices);
        return { supported: true, devices: [...this.nativeMidiDevices] };
      }
    }

    if (!navigator.requestMIDIAccess) {
      return {
        supported: false,
        devices: [],
        error: 'Web MIDI indisponível neste ambiente.',
      };
    }
    try {
      this.midiAccess = await navigator.requestMIDIAccess({ sysex: false });
      await this.attachMidiHandlers();
      this.midiAccess.onstatechange = () => {
        void this.attachMidiHandlers();
      };
      const devices = this.getMidiDevices();
      return { supported: true, devices };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      const msg =
        name === 'SecurityError' || name === 'NotAllowedError'
          ? 'Permissão Web MIDI bloqueada pelo navegador ou iframe. Libere dispositivos MIDI nas configurações do site e clique em Detectar MIDI.'
          : err instanceof Error
          ? err.message
          : 'Permissão MIDI negada.';
      return {
        supported: false,
        devices: [],
        error: msg,
      };
    }
  }

  public getMidiDevices(): MidiDeviceInfo[] {
    if (this.nativeMidiActive) {
      return [...this.nativeMidiDevices];
    }
    if (!this.midiAccess) return [];
    const list: MidiDeviceInfo[] = [];
    this.midiAccess.inputs.forEach((inp) => {
      if (inp.state !== 'connected') return;
      list.push({
        id: inp.id,
        name: inp.name || 'Controlador MIDI',
        manufacturer: inp.manufacturer || 'Genérico USB',
        state: inp.state,
        connection: inp.connection || 'open',
      });
    });
    return list;
  }

  private async attachMidiHandlers() {
    if (!this.midiAccess) return;
    const openTasks: Promise<void>[] = [];

    this.midiAccess.inputs.forEach((input) => {
      if (input.state === 'connected' && input.connection !== 'open') {
        openTasks.push(
          input
            .open()
            .then(() => undefined)
            .catch(() => undefined)
        );
      }

      input.onmidimessage = (ev: MIDIMessageEvent) => {
        if (!ev.data) return;
        this.processMidiBytes(input.id, input.name || 'MIDI', ev.data);
      };
    });

    if (openTasks.length > 0) {
      await Promise.all(openTasks);
    }

    const devs = this.getMidiDevices();
    for (const cb of this.midiListeners) cb(devs);
  }

  public setRawMidiIntercept(
    fn: ((ev: { msgType: 'cc' | 'note'; channel: number; number: number; value: number }) => boolean) | null
  ) {
    this.rawMidiIntercept = fn;
  }

  public onMidiDevicesChange(cb: (devices: MidiDeviceInfo[]) => void) {
    this.midiListeners.add(cb);
    return () => this.midiListeners.delete(cb);
  }

  public onMidiActivity(cb: (msg: string) => void) {
    this.midiActivityListeners.add(cb);
    return () => this.midiActivityListeners.delete(cb);
  }

  public onNoteActivity(cb: (midi: number, on: boolean) => void) {
    this.noteActivityListeners.add(cb);
    return () => this.noteActivityListeners.delete(cb);
  }

  public onPadActivity(cb: (padId: number) => void) {
    this.padActivityListeners.add(cb);
    return () => this.padActivityListeners.delete(cb);
  }

  public onDrumLoopStateChange(cb: (playing: boolean) => void) {
    this.drumLoopStateListeners.add(cb);
    return () => this.drumLoopStateListeners.delete(cb);
  }

  public onOrganRotaryChange(cb: (speed: OrganModuleState['rotarySpeed']) => void) {
    this.organRotaryChangeListeners.add(cb);
    return () => this.organRotaryChangeListeners.delete(cb);
  }

  /* ---------------- MASTER STEREO WAV RECORDER ---------------- */

  public isMasterRecording(): boolean {
    return this.recordingActive;
  }

  public getMasterRecordingDurationSec(): number {
    if (!this.recordingActive && this.recordingSampleCount === 0) return 0;
    return this.recordingSampleCount / Math.max(1, this.recordingSampleRate);
  }

  public async startMasterRecording(): Promise<{ ok: boolean; sampleRate?: number; error?: string }> {
    if (this.recordingActive) {
      return { ok: true, sampleRate: this.recordingSampleRate };
    }
    if (this.isNativeDesktopActive() || this.isWebEngineDisabled()) {
      return {
        ok: false,
        error: 'O gravador WAV interno funciona no Motor Web / Híbrido.',
      };
    }
    const ctx = await this.ensureContext(this.audioSettings?.latencyHint || 'interactive');
    if (!ctx || !this.masterGain) {
      return { ok: false, error: 'Motor de áudio não disponível para gravação.' };
    }
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => undefined);
    }

    this.recordingLeftChunks = [];
    this.recordingRightChunks = [];
    this.recordingSampleCount = 0;
    this.recordingSampleRate = ctx.sampleRate || 48000;

    const silent = ctx.createGain();
    silent.gain.value = 0;

    let useWorklet = typeof AudioWorkletNode !== 'undefined' && typeof ctx.audioWorklet !== 'undefined';
    if (useWorklet && this.recorderWorkletLoadedForCtx !== ctx) {
      try {
        const base = import.meta.env.BASE_URL || './';
        const rawPath = `${base.endsWith('/') ? base : `${base}/`}recorder_processor.js`;
        const workletUrl =
          typeof window !== 'undefined' ? new URL(rawPath, window.location.href).href : rawPath;
        try {
          await ctx.audioWorklet.addModule(workletUrl);
        } catch {
          const resp = await fetch(workletUrl);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const code = await resp.text();
          const blobUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
          try {
            await ctx.audioWorklet.addModule(blobUrl);
          } finally {
            window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
          }
        }
        this.recorderWorkletLoadedForCtx = ctx;
      } catch {
        useWorklet = false;
      }
    }

    if (useWorklet) {
      try {
        const workletNode = new AudioWorkletNode(ctx, 'workestra-recorder-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        workletNode.port.onmessage = (ev: MessageEvent<{ type?: string; left?: Float32Array; right?: Float32Array }>) => {
          if (!ev.data || ev.data.type !== 'chunk' || !ev.data.left) return;
          const l = ev.data.left;
          const r = ev.data.right || l;
          this.recordingLeftChunks.push(l);
          this.recordingRightChunks.push(r);
          this.recordingSampleCount += l.length;
        };
        this.masterGain.connect(workletNode);
        workletNode.connect(silent);
        silent.connect(ctx.destination);
        this.recorderNode = workletNode;
        this.recorderSilentGain = silent;
        this.recordingActive = true;
        return { ok: true, sampleRate: this.recordingSampleRate };
      } catch {
        // Fallback below if AudioWorkletNode instantiation fails
      }
    }

    const proc = ctx.createScriptProcessor(4096, 2, 2);
    proc.onaudioprocess = (ev) => {
      if (!this.recordingActive) return;
      const inL = ev.inputBuffer.getChannelData(0);
      const inR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : inL;
      this.recordingLeftChunks.push(new Float32Array(inL));
      this.recordingRightChunks.push(new Float32Array(inR));
      this.recordingSampleCount += inL.length;
    };

    this.masterGain.connect(proc);
    proc.connect(silent);
    silent.connect(ctx.destination);

    this.recorderNode = proc;
    this.recorderSilentGain = silent;
    this.recordingActive = true;
    return { ok: true, sampleRate: this.recordingSampleRate };
  }

  public stopMasterRecording(): Blob | null {
    this.recordingActive = false;
    if (this.recorderNode) {
      if ('port' in this.recorderNode) {
        try {
          this.recorderNode.port.postMessage({ type: 'stop' });
          this.recorderNode.port.onmessage = null;
        } catch {
          // ignore
        }
      } else {
        this.recorderNode.onaudioprocess = null;
      }
      try {
        this.masterGain?.disconnect(this.recorderNode);
      } catch {
        // ignore
      }
      try {
        this.recorderNode.disconnect();
      } catch {
        // ignore
      }
      this.recorderNode = null;
    }
    if (this.recorderSilentGain) {
      try {
        this.recorderSilentGain.disconnect();
      } catch {
        // ignore
      }
      this.recorderSilentGain = null;
    }

    const totalSamples = this.recordingSampleCount;
    const leftChunks = this.recordingLeftChunks;
    const rightChunks = this.recordingRightChunks;
    const sampleRate = this.recordingSampleRate || 48000;
    this.recordingLeftChunks = [];
    this.recordingRightChunks = [];
    this.recordingSampleCount = 0;

    if (totalSamples === 0 || leftChunks.length === 0) {
      return null;
    }

    const numChannels = 2;
    const bytesPerSample = 2;
    const dataByteLength = totalSamples * numChannels * bytesPerSample;
    const wavBuffer = new ArrayBuffer(44 + dataByteLength);
    const view = new DataView(wavBuffer);

    const writeStr = (offset: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataByteLength, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM
    view.setUint16(20, 1, true); // Linear PCM
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
    view.setUint16(32, numChannels * bytesPerSample, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataByteLength, true);

    let outOffset = 44;
    for (let c = 0; c < leftChunks.length; c++) {
      const lArr = leftChunks[c];
      const rArr = rightChunks[c] || lArr;
      for (let i = 0; i < lArr.length; i++) {
        const l = Math.max(-1, Math.min(1, lArr[i]));
        const r = Math.max(-1, Math.min(1, rArr[i]));
        view.setInt16(outOffset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
        view.setInt16(outOffset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
        outOffset += 4;
      }
    }

    return new Blob([wavBuffer], { type: 'audio/wav' });
  }

  private notifyMidiActivity(msg: string) {
    for (const cb of this.midiActivityListeners) cb(msg);
  }

  private notifyNoteActivity(midi: number, on: boolean) {
    this.lastMeterWakeAt = performance.now();
    for (const cb of this.noteActivityListeners) cb(midi, on);
  }

  private notifyPadActivity(padId: number) {
    this.lastMeterWakeAt = performance.now();
    for (const cb of this.padActivityListeners) cb(padId);
  }
}

export const audioEngine = new WorkstationAudioEngine();

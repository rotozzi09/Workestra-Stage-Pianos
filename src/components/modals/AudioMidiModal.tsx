import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Archive,
  CheckCircle2,
  Cpu,
  Download,
  Keyboard,
  Radio,
  RefreshCw,
  Sliders,
  Speaker,
  Trash2,
  Upload,
  Usb,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import { AudioOutputDeviceInfo, MidiDeviceInfo, audioEngine } from '../../audio/WorkstationAudioEngine';
import {
  NativeBridgeStatus,
  SimdBenchmarkResult,
  nativeAudioBridge,
} from '../../audio/NativeAudioBridge';
import { MidiLearnTag, useMidiControllable, useMidiMapping } from '../../context/MidiMappingContext';
import { AudioEngineMode, AudioMidiSettings } from '../../types/workstation';

interface AudioMidiModalProps {
  isOpen: boolean;
  initialTab: 'audio' | 'midi' | 'mappings' | 'backup';
  settings: AudioMidiSettings;
  setSettings: React.Dispatch<React.SetStateAction<AudioMidiSettings>>;
  midiDevices: MidiDeviceInfo[];
  midiSupported: boolean;
  midiError?: string;
  lastMidiMessage: string | null;
  onRefreshMidi: () => Promise<void>;
  backupSummary?: { presetsCount: number; songsCount: number; mappingsCount: number };
  onExportSetup?: () => void;
  onImportSetup?: (file: File) => Promise<{ ok: boolean; message: string }>;
  onClose: () => void;
}

export const AudioMidiModal: React.FC<AudioMidiModalProps> = ({
  isOpen,
  initialTab,
  settings,
  setSettings,
  midiDevices,
  midiSupported,
  midiError,
  lastMidiMessage,
  onRefreshMidi,
  backupSummary,
  onExportSetup,
  onImportSetup,
  onClose,
}) => {
  const [tab, setTab] = useState<'audio' | 'midi' | 'mappings' | 'backup'>(initialTab);
  const [ctxInfo, setCtxInfo] = useState(audioEngine.getContextInfo());
  const [audioOutputs, setAudioOutputs] = useState<AudioOutputDeviceInfo[]>([]);
  const [audioLabelsAvailable, setAudioLabelsAvailable] = useState(false);
  const [hiddenAudioCount, setHiddenAudioCount] = useState(0);
  const [sinkIdSupported, setSinkIdSupported] = useState(() =>
    audioEngine.supportsOutputDeviceSelection()
  );
  const [selectOutputSupported, setSelectOutputSupported] = useState(() =>
    audioEngine.supportsSelectAudioOutputPrompt()
  );
  const [audioDeviceMsg, setAudioDeviceMsg] = useState<string | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  const [scanningAudio, setScanningAudio] = useState(false);
  const [scanningMidi, setScanningMidi] = useState(false);
  const [nativeStatus, setNativeStatus] = useState<NativeBridgeStatus>(() =>
    audioEngine.getNativeBridgeStatus()
  );
  const [simdBenchRunning, setSimdBenchRunning] = useState(false);
  const [simdBenchResult, setSimdBenchResult] = useState<SimdBenchmarkResult | null>(null);
  const midiMapping = useMidiMapping();

  const masterVolMidi = useMidiControllable({
    explicitId: 'master.volume',
    label: 'Volume Master',
    kind: 'continuous',
    min: 0,
    max: 100,
    step: 1,
    passive: true,
    onContinuous: (v) => setSettings((s) => ({ ...s, masterVolume: v })),
  });

  const revMixMidi = useMidiControllable({
    explicitId: 'master.reverbMix',
    label: 'Reverb Master Mix',
    kind: 'continuous',
    min: 0,
    max: 100,
    step: 1,
    passive: true,
    onContinuous: (v) => setSettings((s) => ({ ...s, reverbMix: v })),
  });

  const revDecayMidi = useMidiControllable({
    explicitId: 'master.reverbDecay',
    label: 'Reverb Decay',
    kind: 'continuous',
    min: 0.5,
    max: 6.0,
    step: 0.1,
    passive: true,
    onContinuous: (v) => setSettings((s) => ({ ...s, reverbDecay: v })),
  });

  const refreshAudioOutputs = useCallback(async (requestPermission = false) => {
    setScanningAudio(true);
    try {
      const res = await audioEngine.listAudioOutputDevices(requestPermission);
      setAudioOutputs(res.devices);
      setAudioLabelsAvailable(res.labelsAvailable);
      setHiddenAudioCount(res.hiddenCount);
      setSinkIdSupported(res.sinkIdSupported);
      setSelectOutputSupported(res.selectOutputSupported);
      if (res.error) {
        setAudioDeviceMsg(res.error);
      } else if (requestPermission && res.devices.length > 0) {
        setAudioDeviceMsg(`${res.devices.length} interface(s) de áudio detectada(s).`);
      } else {
        setAudioDeviceMsg(null);
      }
    } finally {
      setScanningAudio(false);
    }
  }, []);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const unsubNative = audioEngine.subscribeNativeBridgeStatus((st) => {
      setNativeStatus(st);
      setCtxInfo(audioEngine.getContextInfo());
    });
    void refreshAudioOutputs(false);
    const id = window.setInterval(() => {
      setCtxInfo(audioEngine.getContextInfo());
    }, 350);

    const mediaDevices = navigator.mediaDevices;
    const onDeviceChange = () => {
      void refreshAudioOutputs(false);
    };
    mediaDevices?.addEventListener?.('devicechange', onDeviceChange);

    return () => {
      unsubNative();
      window.clearInterval(id);
      mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
    };
  }, [isOpen, refreshAudioOutputs]);

  useEffect(() => {
    if (!isOpen) return;
    if (nativeAudioBridge.isTauriRuntime() && !nativeStatus.simd) {
      void nativeAudioBridge.fetchSimdCapabilities();
    }
  }, [isOpen, nativeStatus.simd]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const safeSampleRate =
    Number.isFinite(ctxInfo?.sampleRate) && ctxInfo.sampleRate > 0 ? ctxInfo.sampleRate : 48000;
  const safeBaseLatencyMs = Number.isFinite(ctxInfo?.baseLatencyMs) ? ctxInfo.baseLatencyMs : 4;
  const safeActiveVoices = Number.isFinite(ctxInfo?.activeVoices) ? ctxInfo.activeVoices : 0;
  const safeMasterVolume = Number.isFinite(Number(settings?.masterVolume))
    ? Number(settings.masterVolume)
    : 85;
  const safeReverbMix = Number.isFinite(Number(settings?.reverbMix))
    ? Number(settings.reverbMix)
    : 28;
  const safeReverbDecay = Number.isFinite(Number(settings?.reverbDecay))
    ? Number(settings.reverbDecay)
    : 2.6;
  const safeEqBands =
    Array.isArray(settings?.masterEqBands) && settings.masterEqBands.length === 8
      ? settings.masterEqBands.map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0))
      : [0, 0, 0, 0, 0, 0, 0, 0];
  const safeNativeDevices = Array.isArray(nativeStatus?.nativeDevices)
    ? nativeStatus.nativeDevices
    : [];
  const safeDetectedRuntime = nativeStatus?.detectedRuntime || 'browser';
  const rawCh = settings?.midiChannels;
  const legacySynthCh = Number.isFinite(Number(rawCh?.synth)) ? Number(rawCh?.synth) : 0;
  const legacyOrganCh = Number.isFinite(Number(rawCh?.organ)) ? Number(rawCh?.organ) : 0;
  const safeMidiChannels = {
    pianoA: Number.isFinite(Number(rawCh?.pianoA)) ? Number(rawCh?.pianoA) : 0,
    pianoB: Number.isFinite(Number(rawCh?.pianoB)) ? Number(rawCh?.pianoB) : 0,
    strings: Number.isFinite(Number(rawCh?.strings)) ? Number(rawCh?.strings) : 0,
    synth: legacySynthCh,
    synthA: Number.isFinite(Number(rawCh?.synthA)) ? Number(rawCh?.synthA) : legacySynthCh,
    synthB: Number.isFinite(Number(rawCh?.synthB)) ? Number(rawCh?.synthB) : legacySynthCh,
    synthC: Number.isFinite(Number(rawCh?.synthC)) ? Number(rawCh?.synthC) : legacySynthCh,
    organ: legacyOrganCh,
    organA: Number.isFinite(Number(rawCh?.organA)) ? Number(rawCh?.organA) : legacyOrganCh,
    organB: Number.isFinite(Number(rawCh?.organB)) ? Number(rawCh?.organB) : legacyOrganCh,
    pads: Number.isFinite(Number(rawCh?.pads)) ? Number(rawCh?.pads) : 0,
    drums: Number.isFinite(Number(rawCh?.drums)) ? Number(rawCh?.drums) : 10,
  };

  const handleSelectAudioOutput = async (deviceId: string) => {
    setSettings((s) => ({ ...s, selectedAudioOutputId: deviceId }));
    const res = await audioEngine.setAudioOutputDevice(deviceId);
    if (!res.ok && res.error) {
      setAudioDeviceMsg(res.error);
    } else {
      const selected = audioOutputs.find((d) => d.deviceId === deviceId);
      setAudioDeviceMsg(
        selected
          ? `Saída roteada para: ${selected.label}`
          : 'Saída roteada para o dispositivo padrão do sistema.'
      );
    }
  };

  const handlePromptSelectAudioOutput = async () => {
    setScanningAudio(true);
    try {
      const res = await audioEngine.promptSelectAudioOutput();
      if (res.device) {
        setSettings((s) => ({ ...s, selectedAudioOutputId: res.device!.deviceId }));
        await refreshAudioOutputs(false);
        setAudioDeviceMsg(
          res.ok
            ? `Interface autorizada e ativa: ${res.device.label}`
            : res.error || `Interface selecionada: ${res.device.label}`
        );
      } else if (res.error) {
        setAudioDeviceMsg(res.error);
      }
    } finally {
      setScanningAudio(false);
    }
  };

  const handleRefreshMidi = async () => {
    setScanningMidi(true);
    try {
      await onRefreshMidi();
    } finally {
      setScanningMidi(false);
    }
  };

  const channelList: Array<{
    key: keyof AudioMidiSettings['midiChannels'];
    label: string;
    panKey?: keyof NonNullable<AudioMidiSettings['layerPan']>;
    panNote?: string;
    fallbackInputKey?: keyof NonNullable<AudioMidiSettings['midiInputIds']>;
    mirrorLegacyKey?: 'organ' | 'synth';
  }> = [
    { key: 'pianoA', label: 'Piano · Canal A', panKey: 'pianoA' },
    { key: 'pianoB', label: 'Piano · Canal B', panKey: 'pianoB' },
    {
      key: 'organA',
      label: 'Organ · Canal A',
      panKey: 'organ',
      fallbackInputKey: 'organ',
      mirrorLegacyKey: 'organ',
    },
    {
      key: 'organB',
      label: 'Organ · Canal B',
      panNote: 'Pan compartilhado (Organ)',
      fallbackInputKey: 'organ',
    },
    { key: 'strings', label: 'Strings', panKey: 'strings' },
    {
      key: 'synthA',
      label: 'Synth · Camada A',
      panKey: 'synth',
      fallbackInputKey: 'synth',
      mirrorLegacyKey: 'synth',
    },
    {
      key: 'synthB',
      label: 'Synth · Camada B',
      panNote: 'Pan compartilhado (Synth)',
      fallbackInputKey: 'synth',
    },
    {
      key: 'synthC',
      label: 'Synth · Camada C',
      panNote: 'Pan compartilhado (Synth)',
      fallbackInputKey: 'synth',
    },
    { key: 'pads', label: 'Pads Contínuos', panKey: 'pads' },
    { key: 'drums', label: 'Drum Pads', panNote: 'Pan por Pad no módulo' },
  ];

  const mappedList = Object.values(midiMapping.mappings || {}).filter(
    (m): m is NonNullable<typeof m> => Boolean(m && typeof m === 'object' && m.controlId)
  );

  const isNativeActive =
    nativeStatus.connected &&
    nativeStatus.transport !== 'none' &&
    (settings.engineMode ?? 'auto') !== 'web';

  const handleEngineModeChange = (mode: AudioEngineMode) => {
    setSettings((s) => ({ ...s, engineMode: mode }));
    if (mode === 'web') {
      audioEngine.disconnectNativeBridge();
    } else if (mode === 'native-desktop' && !nativeStatus.connected) {
      void audioEngine.connectNativeBridge();
    }
  };

  const handleToggleNativeConnection = async () => {
    if (nativeStatus.connected) {
      audioEngine.disconnectNativeBridge();
      return;
    }
    if ((settings.engineMode ?? 'auto') === 'web') {
      setSettings((s) => ({ ...s, engineMode: 'auto' }));
    }
    await audioEngine.connectNativeBridge();
  };

  const handleRunSimdBenchmark = async () => {
    if (simdBenchRunning) return;
    setSimdBenchRunning(true);
    try {
      const nativeRes = await nativeAudioBridge.runSimdBenchmark();
      if (nativeRes) {
        setSimdBenchResult(nativeRes);
        return;
      }

      // Browser preview fallback: run identical 128-voice x 4096-frame stereo float32 mix
      const voices = 128;
      const frames = 4096;
      const mixL = new Float32Array(frames);
      const mixR = new Float32Array(frames);
      const src = new Float32Array(frames);
      for (let i = 0; i < frames; i++) src[i] = Math.sin(i * 0.045) * 0.35;

      const t0 = performance.now();
      for (let v = 0; v < voices; v++) {
        const gL = 0.06 + (v % 7) * 0.01;
        const gR = 0.06 + ((v + 3) % 7) * 0.01;
        for (let i = 0; i < frames; i++) {
          mixL[i] += src[i] * gL;
          mixR[i] += src[i] * gR;
        }
      }
      for (let i = 0; i < frames; i++) {
        const l = mixL[i] * 1.08;
        const r = mixR[i] * 1.08;
        mixL[i] = Math.max(-0.985, Math.min(0.985, l));
        mixR[i] = Math.max(-0.985, Math.min(0.985, r));
      }
      const elapsedMs = Math.max(0.01, performance.now() - t0);
      const totalSamples = voices * frames * 2;
      setSimdBenchResult({
        simdIsa: 'Web JS Float32Array (Preview)',
        simdWidthBits: 32,
        cpuThreads: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4,
        polyphonyVoices: voices,
        framesProcessed: frames,
        elapsedMs,
        throughputMsamplesSec: totalSamples / 1_000_000 / (elapsedMs / 1000),
      });
    } finally {
      setSimdBenchRunning(false);
    }
  };

  const handleTestAudio = async () => {
    if (!audioEngine.isWebEngineDisabled()) {
      await audioEngine.ensureContext(settings.latencyHint);
    }
    void audioEngine.noteOn(60, 0.8);
    window.setTimeout(() => void audioEngine.noteOn(64, 0.75), 90);
    window.setTimeout(() => void audioEngine.noteOn(67, 0.75), 180);
    window.setTimeout(() => {
      audioEngine.noteOff(60);
      audioEngine.noteOff(64);
      audioEngine.noteOff(67);
    }, 900);
  };

  const handleExportMappings = () => {
    const blob = new Blob([JSON.stringify(midiMapping.mappings, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'workestra-midi-mappings.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportMappingsFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const txt = await f.text();
      const parsed = JSON.parse(txt);
      if (parsed && typeof parsed === 'object') {
        midiMapping.importMappings(parsed);
      }
    } catch {
      // ignore invalid JSON
    }
  };

  const handleImportSetupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f || !onImportSetup) return;
    const res = await onImportSetup(f);
    setBackupFeedback({ ok: res.ok, msg: res.message });
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl rounded-xl border border-slate-700 bg-[#181d25] shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
      >
        {/* Header */}
        <div className="stage-red-chassis shrink-0 px-4 py-3 flex items-center justify-between border-b border-black">
          <div className="flex items-center gap-3">
            <Sliders className="w-5 h-5 text-white" />
            <div>
              <h2 className="font-display font-bold text-base text-white leading-none">
                Menu Áudio & MIDI
              </h2>
              <p className="text-xs text-white/80 mt-0.5">
                {isNativeActive || settings.engineMode === 'native-desktop'
                  ? 'Motor Nativo Desktop (ASIO / CoreAudio / FluidSynth), MIDI e mapeamento MIDI Learn'
                  : 'Motores de áudio, dispositivos MIDI e mapeamento MIDI Learn de todos os controles'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-black/30 hover:bg-black/50 text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="shrink-0 flex border-b border-slate-800 bg-[#12161c] px-4 pt-2 gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setTab('audio')}
            className={`flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-t-lg border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
              tab === 'audio'
                ? 'border-sky-400 text-white bg-[#181d25]'
                : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>Áudio & Reverb Master</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('midi')}
            className={`flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-t-lg border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
              tab === 'midi'
                ? 'border-sky-400 text-white bg-[#181d25]'
                : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Dispositivos MIDI & Canais</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('mappings')}
            className={`flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-t-lg border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
              tab === 'mappings'
                ? 'border-amber-400 text-white bg-[#181d25]'
                : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <Radio className="w-3.5 h-3.5 text-amber-400" />
            <span>Mapeamento MIDI ({mappedList.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('backup')}
            className={`flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-t-lg border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
              tab === 'backup'
                ? 'border-emerald-400 text-white bg-[#181d25]'
                : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <Archive className="w-3.5 h-3.5 text-emerald-400" />
            <span>Backup / Setup</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 p-5 overflow-y-auto space-y-5">
          {tab === 'audio' && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-lg bg-[#11151c] border border-slate-800">
                  <div className="text-[11px] text-slate-400">Estado do Motor</div>
                  <div
                    className={`font-mono text-sm font-bold mt-0.5 uppercase ${
                      isNativeActive
                        ? 'text-emerald-400'
                        : settings.engineMode === 'native-desktop'
                        ? 'text-amber-300'
                        : 'text-white'
                    }`}
                  >
                    {isNativeActive
                      ? 'DESKTOP NATIVO (FLUIDSYNTH)'
                      : settings.engineMode === 'native-desktop'
                      ? nativeStatus.connecting
                        ? 'NATIVO (CONECTANDO...)'
                        : 'NATIVO (WEB DESATIVADO)'
                      : safeDetectedRuntime !== 'browser'
                      ? `DESKTOP COREAUDIO / WASAPI (${ctxInfo?.state || 'ready'})`
                      : `MOTOR EMBUTIDO (${ctxInfo?.state || 'ready'})`}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#11151c] border border-slate-800">
                  <div className="text-[11px] text-slate-400">Sample Rate</div>
                  <div className="font-mono text-sm font-bold text-sky-300 mt-0.5 tabular-nums">
                    {(safeSampleRate / 1000).toFixed(1)} kHz
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#11151c] border border-slate-800">
                  <div className="text-[11px] text-slate-400">Latência Base</div>
                  <div className="font-mono text-sm font-bold text-white mt-0.5 tabular-nums">
                    {safeBaseLatencyMs} ms
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#11151c] border border-slate-800">
                  <div className="text-[11px] text-slate-400">Vozes Ativas</div>
                  <div className="font-mono text-sm font-bold text-lime-400 mt-0.5 tabular-nums">
                    {safeActiveVoices}
                  </div>
                </div>
              </div>

              {/* Ponte Desktop Offline (FluidSynth + Nord · Windows / macOS) */}
              <div className="p-4 rounded-lg bg-[#12161d] border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-emerald-400 shrink-0" />
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                          Motor Desktop Offline (FluidSynth + Nord · Windows / macOS)
                        </h3>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold border ${
                            isNativeActive
                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                              : 'bg-slate-800 text-slate-300 border-slate-700'
                          }`}
                        >
                          {isNativeActive
                            ? nativeStatus.transport.toUpperCase()
                            : settings.engineMode === 'native-desktop'
                            ? 'WEB OFF'
                            : safeDetectedRuntime === 'browser'
                            ? 'PREVIEW WEB'
                            : safeDetectedRuntime.toUpperCase()}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {!isNativeActive && settings.engineMode === 'native-desktop'
                          ? 'Motores Web desativados · aguardando ponte Electron / Tauri / FluidSynth'
                          : nativeStatus.simd
                          ? `${nativeStatus.simd.osAudioDriver} · ${nativeStatus.simd.simdIsa} (${nativeStatus.simd.cpuThreads} threads)`
                          : `${nativeStatus.backendEngine} · ${nativeStatus.driverName}`}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleRunSimdBenchmark()}
                      disabled={simdBenchRunning}
                      title="Executa teste de estresse polifônico SIMD (128 vozes estéreo x 4096 frames)"
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0d1016] hover:bg-slate-800 border border-emerald-500/40 text-emerald-300 text-xs font-semibold cursor-pointer transition-colors disabled:opacity-60"
                    >
                      <Zap className={`w-3.5 h-3.5 ${simdBenchRunning ? 'animate-pulse' : ''}`} />
                      <span>{simdBenchRunning ? 'Testando SIMD...' : 'Benchmark SIMD'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleNativeConnection()}
                      disabled={nativeStatus.connecting}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                        nativeStatus.connected
                          ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                          : 'bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white'
                      }`}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${nativeStatus.connecting ? 'animate-spin' : ''}`} />
                      <span>
                        {nativeStatus.connecting
                          ? 'Conectando...'
                          : nativeStatus.connected
                          ? 'Desconectar Ponte'
                          : 'Conectar Ponte'}
                      </span>
                    </button>
                  </div>
                </div>

                {simdBenchResult && (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0c1118] border border-emerald-500/30 text-[11px] font-mono">
                    <div className="flex items-center gap-2 text-emerald-300">
                      <Zap className="w-3.5 h-3.5 shrink-0" />
                      <span className="font-bold">{simdBenchResult.simdIsa}</span>
                      <span className="text-slate-400">· {simdBenchResult.cpuThreads} threads</span>
                    </div>
                    <div className="flex items-center gap-3 text-slate-200 tabular-nums">
                      <span>
                        {simdBenchResult.polyphonyVoices} vozes × {simdBenchResult.framesProcessed} frames:
                      </span>
                      <span className="text-sky-300 font-bold">
                        {simdBenchResult.elapsedMs.toFixed(2)} ms
                      </span>
                      <span className="text-emerald-400 font-bold">
                        {simdBenchResult.throughputMsamplesSec.toFixed(0)} MSamples/s
                      </span>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                      Modo de Execução
                    </label>
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { id: 'auto', label: 'Auto' },
                          { id: 'native-desktop', label: 'Nativo' },
                          { id: 'web', label: 'Web' },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => handleEngineModeChange(m.id)}
                          className={`px-2 py-1.5 rounded text-[11px] font-mono cursor-pointer ${
                            (settings.engineMode ?? 'auto') === m.id
                              ? 'bg-emerald-500 text-slate-950 font-bold'
                              : 'bg-[#0d1016] border border-slate-700 text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                      Sample Rate (CoreAudio / WASAPI)
                    </label>
                    <select
                      value={settings.nativeSampleRate ?? 48000}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          nativeSampleRate: Number(
                            e.target.value
                          ) as AudioMidiSettings['nativeSampleRate'],
                        }))
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#0d1016] border border-slate-700 text-xs font-mono text-sky-300"
                    >
                      <option value={44100}>44.1 kHz</option>
                      <option value={48000}>48.0 kHz</option>
                      <option value={96000}>96.0 kHz</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                      Buffer Nativo (ASIO/CoreAudio)
                    </label>
                    <select
                      value={settings.nativeBufferFrames ?? 128}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          nativeBufferFrames: Number(
                            e.target.value
                          ) as AudioMidiSettings['nativeBufferFrames'],
                        }))
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#0d1016] border border-slate-700 text-xs font-mono text-sky-300"
                    >
                      {[64, 128, 256, 512, 1024].map((frames) => (
                        <option key={frames} value={frames}>
                          {frames} samples
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                      Daemon Local WebSocket (Tauri / Electron usam IPC direto)
                    </label>
                    <input
                      type="text"
                      value={settings.nativeWsUrl ?? 'ws://127.0.0.1:48910'}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, nativeWsUrl: e.target.value }))
                      }
                      placeholder="ws://127.0.0.1:48910"
                      className="w-full px-3 py-1.5 rounded-lg bg-[#0d1016] border border-slate-700 text-xs font-mono text-white"
                    />
                  </div>

                  {safeNativeDevices.length > 0 && (
                    <div>
                      <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                        Interface ASIO / CoreAudio / WASAPI
                      </label>
                      <select
                        value={settings.selectedNativeDeviceId ?? 'default'}
                        onChange={(e) =>
                          setSettings((s) => ({ ...s, selectedNativeDeviceId: e.target.value }))
                        }
                        className="w-full px-3 py-1.5 rounded-lg bg-[#0d1016] border border-slate-700 text-xs font-mono text-white"
                      >
                        <option value="default">Padrão do Sistema</option>
                        {safeNativeDevices.map((dev) => (
                          <option key={dev.id} value={dev.id}>
                            [{dev.driver}] {dev.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {nativeStatus.lastError && (
                  <p className="text-[11px] font-mono text-amber-300">{nativeStatus.lastError}</p>
                )}
              </div>

              {/* Audio Output Interface / Sound Card */}
              <div className="p-4 rounded-lg bg-[#12161d] border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Speaker className="w-4 h-4 text-sky-400 shrink-0" />
                    <div>
                      <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                        Interface de Áudio (Placa de Som / Saída)
                      </h3>
                      <p className="text-[11px] text-slate-400">
                        Detecta todas as saídas conectadas: nativas, USB, Bluetooth, HDMI e virtuais
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {selectOutputSupported && (
                      <button
                        type="button"
                        onClick={() => void handlePromptSelectAudioOutput()}
                        disabled={scanningAudio}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-sky-200 text-xs font-semibold cursor-pointer"
                        title="Abre o seletor nativo do navegador para autorizar qualquer interface USB ou nativa"
                      >
                        <Usb className="w-3.5 h-3.5 text-sky-400" />
                        <span>Escolher Saída...</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void refreshAudioOutputs(true)}
                      disabled={scanningAudio}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${scanningAudio ? 'animate-spin' : ''}`} />
                      <span>{scanningAudio ? 'Detectando...' : 'Detectar Todas'}</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={settings.selectedAudioOutputId || 'default'}
                    onChange={(e) => void handleSelectAudioOutput(e.target.value)}
                    disabled={!sinkIdSupported && audioOutputs.length === 0}
                    className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[#0d1016] border border-slate-700 text-xs text-white"
                  >
                    {!audioOutputs.some((d) => d.deviceId === 'default') && (
                      <option value="default">Saída Padrão do Sistema</option>
                    )}
                    {audioOutputs.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        [{d.categoryLabel}] {d.label}
                      </option>
                    ))}
                  </select>

                  <div className="px-3 py-2 rounded-lg bg-[#0d1016] border border-slate-800 font-mono text-[11px] text-sky-300">
                    {audioOutputs.length} interface(s)
                    {hiddenAudioCount > 0 && audioOutputs.length === 0
                      ? ` (+${hiddenAudioCount} oculta(s))`
                      : ''}
                  </div>
                </div>

                {/* All Detected Audio Interfaces List */}
                {audioOutputs.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-0.5">
                    {audioOutputs.map((d) => {
                      const activeId = settings.selectedAudioOutputId || 'default';
                      const isActive = activeId === d.deviceId;
                      return (
                        <button
                          key={d.deviceId}
                          type="button"
                          onClick={() => void handleSelectAudioOutput(d.deviceId)}
                          className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-md border text-left transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-sky-500/15 border-sky-400/70 text-white'
                              : 'bg-[#0d1016] border-slate-800 hover:border-slate-600 text-slate-300'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-semibold truncate">{d.label}</div>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              <span
                                className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded ${
                                  d.category === 'usb'
                                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                    : d.category === 'native'
                                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                    : d.category === 'bluetooth'
                                    ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
                                    : 'bg-slate-800 text-slate-300 border border-slate-700'
                                }`}
                              >
                                {d.categoryLabel}
                              </span>
                            </div>
                          </div>
                          {isActive && (
                            <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                {(!audioLabelsAvailable || hiddenAudioCount > 0) && (
                  <p className="text-[11px] text-amber-300/90">
                    Clique em <strong>Detectar Todas</strong> (ou <strong>Escolher Saída...</strong>) para liberar o acesso às suas interfaces nativas e USB conectadas ao computador.
                  </p>
                )}

                {!sinkIdSupported && (
                  <div className="p-2.5 rounded-md bg-amber-950/40 border border-amber-500/35 text-[11px] text-amber-200/95 space-y-1">
                    <p className="font-semibold text-amber-300">
                      {nativeAudioBridge.isTauriRuntime() || safeDetectedRuntime !== 'browser'
                        ? 'Seleção de Saída no macOS / App Desktop:'
                        : 'Troca direta de saída (setSinkId) indisponível neste navegador:'}
                    </p>
                    <p className="text-amber-100/85 leading-relaxed">
                      {nativeAudioBridge.isTauriRuntime() || safeDetectedRuntime !== 'browser'
                        ? 'No macOS (WKWebView/Safari), a saída de áudio acompanha o dispositivo padrão do sistema. Selecione sua interface USB em Ajustes do Sistema → Som → Saída (ou no utilitário Configuração Áudio e MIDI). Em versões futuras o áudio sairá diretamente via driver nativo Rust (cpal/CoreAudio).'
                        : 'Este navegador não permite escolher outra placa via Web Audio. Use Chrome/Edge ou defina sua interface como saída padrão nas configurações de Som do sistema.'}
                    </p>
                  </div>
                )}

                {audioDeviceMsg && (
                  <p className="text-[11px] font-mono text-sky-300">{audioDeviceMsg}</p>
                )}
              </div>

              <div className="space-y-4 p-4 rounded-lg bg-[#12161d] border border-slate-800">
                <div
                  onContextMenu={masterVolMidi.handleContextMenu}
                  className="relative flex items-center justify-between"
                >
                  <MidiLearnTag
                    mapping={masterVolMidi.mapping}
                    isArmed={masterVolMidi.isArmed}
                    isLearnMode={masterVolMidi.isLearnMode}
                  />
                  <label className="text-xs font-semibold text-slate-200">
                    Volume Master ({safeMasterVolume}%)
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={safeMasterVolume}
                    onMouseDown={(e) => masterVolMidi.handleLearnClick(e)}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, masterVolume: Number(e.target.value) }))
                    }
                    className="w-56 accent-red-500 cursor-pointer"
                  />
                </div>

                <div
                  onContextMenu={revMixMidi.handleContextMenu}
                  className="relative flex items-center justify-between"
                >
                  <MidiLearnTag
                    mapping={revMixMidi.mapping}
                    isArmed={revMixMidi.isArmed}
                    isLearnMode={revMixMidi.isLearnMode}
                  />
                  <label className="text-xs font-semibold text-slate-200">
                    Reverb Master Mix ({safeReverbMix}%)
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={safeReverbMix}
                    onMouseDown={(e) => revMixMidi.handleLearnClick(e)}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, reverbMix: Number(e.target.value) }))
                    }
                    className="w-56 accent-sky-400 cursor-pointer"
                  />
                </div>

                <div
                  onContextMenu={revDecayMidi.handleContextMenu}
                  className="relative flex items-center justify-between"
                >
                  <MidiLearnTag
                    mapping={revDecayMidi.mapping}
                    isArmed={revDecayMidi.isArmed}
                    isLearnMode={revDecayMidi.isLearnMode}
                  />
                  <label className="text-xs font-semibold text-slate-200">
                    Reverb Decay ({safeReverbDecay.toFixed(1)}s)
                  </label>
                  <input
                    type="range"
                    min={0.5}
                    max={6.0}
                    step={0.1}
                    value={safeReverbDecay}
                    onMouseDown={(e) => revDecayMidi.handleLearnClick(e)}
                    onChange={(e) => {
                      const d = Number(e.target.value);
                      setSettings((s) => ({ ...s, reverbDecay: d }));
                    }}
                    className="w-56 accent-sky-400 cursor-pointer"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
                  <span className="text-xs font-semibold text-slate-200">Ambiente Reverb</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['ROOM', 'STAGE', 'HALL', 'CATHEDRAL'] as const).map((rt) => (
                      <button
                        key={rt}
                        type="button"
                        onClick={() => setSettings((s) => ({ ...s, reverbType: rt }))}
                        className={`px-3 py-1 rounded text-xs font-mono cursor-pointer ${
                          settings.reverbType === rt
                            ? 'bg-sky-500 text-slate-950 font-bold'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {rt}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() =>
                        setSettings((s) => ({ ...s, compressorEnabled: !s.compressorEnabled }))
                      }
                      title="Ativar / desativar compressor/limiter master"
                      className={`ml-2 px-3 py-1 rounded text-xs font-mono cursor-pointer border ${
                        settings.compressorEnabled
                          ? 'bg-amber-500/20 border-amber-400 text-amber-200 font-bold'
                          : 'bg-slate-800 border-slate-700 text-slate-400'
                      }`}
                    >
                      COMP: {settings.compressorEnabled ? 'ON' : 'OFF'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Master 8-Band Room / PA EQ */}
              <div className="p-4 rounded-lg bg-[#12161d] border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                      Equalizador Master 8 Bandas (Sala / PA)
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Ajuste de resposta da saída geral (-12 dB a +12 dB) para mesa de som ou fones
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { label: 'Flat', bands: [0, 0, 0, 0, 0, 0, 0, 0] },
                        { label: 'Warm Piano', bands: [1.5, 1, -1.5, 0, 0.5, 1.5, 1, -0.5] },
                        { label: 'PA Limpo', bands: [-4, -2, -1.5, 0, 1, 2, 2.5, 1.5] },
                        { label: 'Worship', bands: [2, 1, -1, 0, 1.5, 2.5, 3, 2] },
                      ] as const
                    ).map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          setSettings((s) => ({
                            ...s,
                            masterEqEnabled: true,
                            masterEqBands: [...preset.bands] as AudioMidiSettings['masterEqBands'],
                          }))
                        }
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-mono text-slate-200 cursor-pointer"
                      >
                        {preset.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() =>
                        setSettings((s) => ({
                          ...s,
                          masterEqEnabled: !(s.masterEqEnabled ?? true),
                        }))
                      }
                      className={`px-2.5 py-1 rounded text-[10px] font-mono font-bold border cursor-pointer ${
                        (settings.masterEqEnabled ?? true)
                          ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                          : 'bg-slate-800 border-slate-700 text-slate-400'
                      }`}
                    >
                      EQ: {(settings.masterEqEnabled ?? true) ? 'ON' : 'BYPASS'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-8 gap-1.5 pt-1">
                  {(['63Hz', '125Hz', '250Hz', '500Hz', '1kHz', '2kHz', '4kHz', '8kHz'] as const).map(
                    (freqLabel, idx) => {
                      const val = safeEqBands[idx] ?? 0;
                      return (
                        <div
                          key={freqLabel}
                          className="flex flex-col items-center gap-1 bg-[#0d1016] border border-slate-800/90 rounded-md py-2 px-1"
                        >
                          <span className="text-[10px] font-mono font-bold text-sky-300 tabular-nums">
                            {val > 0 ? `+${val.toFixed(1)}` : val.toFixed(1)}
                          </span>
                          <div className="h-24 flex items-center justify-center">
                            <input
                              type="range"
                              min={-12}
                              max={12}
                              step={0.5}
                              value={val}
                              onDoubleClick={() =>
                                setSettings((s) => {
                                  const next = [...(s.masterEqBands ?? [0, 0, 0, 0, 0, 0, 0, 0])] as [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                  ];
                                  next[idx] = 0;
                                  return { ...s, masterEqBands: next };
                                })
                              }
                              onChange={(e) => {
                                const nextVal = Number(e.target.value);
                                setSettings((s) => {
                                  const next = [...(s.masterEqBands ?? [0, 0, 0, 0, 0, 0, 0, 0])] as [
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                    number,
                                  ];
                                  next[idx] = nextVal;
                                  return { ...s, masterEqBands: next };
                                });
                              }}
                              title={`${freqLabel}: duplo clique para zerar`}
                              className="w-20 -rotate-90 accent-sky-400 cursor-pointer"
                            />
                          </div>
                          <span className="text-[9px] font-mono text-slate-400">{freqLabel}</span>
                        </div>
                      );
                    }
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-slate-300">Buffer / Latência:</span>
                  {(
                    [
                      { id: 'ultra-low', label: 'Ultra (~2.7ms)' },
                      { id: 'interactive', label: 'Baixa (~5ms)' },
                      { id: 'balanced', label: 'Equilibrada' },
                      { id: 'playback', label: 'Estável' },
                    ] as const
                  ).map((hint) => (
                    <button
                      key={hint.id}
                      type="button"
                      onClick={() => setSettings((s) => ({ ...s, latencyHint: hint.id }))}
                      className={`px-2.5 py-1 rounded text-xs font-mono cursor-pointer ${
                        settings.latencyHint === hint.id
                          ? 'bg-red-600 text-white font-bold'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      {hint.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleTestAudio}
                    className="px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold cursor-pointer"
                  >
                    Testar Saída de Áudio
                  </button>
                  <button
                    type="button"
                    onClick={() => audioEngine.panicAllNotesOff()}
                    className="px-3.5 py-2 rounded-lg bg-red-700 hover:bg-red-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    MIDI Panic (Silenciar Tudo)
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === 'midi' && (
            <>
              <div className="p-4 rounded-lg bg-[#12161d] border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Keyboard className="w-4 h-4 text-sky-400 shrink-0" />
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                          Controladores & Entradas MIDI (USB / Hardware)
                        </h3>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold ${
                            midiSupported
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                              : 'bg-red-500/20 text-red-300 border border-red-500/40'
                          }`}
                        >
                          {midiSupported ? 'WEB MIDI ATIVO' : 'INDISPONÍVEL'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Conecte seu teclado controlador, sintetizador ou piano digital via USB e clique em detectar
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRefreshMidi()}
                    disabled={scanningMidi}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${scanningMidi ? 'animate-spin' : ''}`} />
                    <span>{scanningMidi ? 'Detectando...' : 'Detectar MIDI'}</span>
                  </button>
                </div>

                {midiError && (
                  <div className="px-3 py-2 rounded-md bg-red-950/60 border border-red-700/60 text-[11px] text-red-200">
                    {midiError}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={settings.selectedMidiInputId}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, selectedMidiInputId: e.target.value }))
                    }
                    className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[#0d1016] border border-slate-700 text-xs text-white"
                  >
                    <option value="all">Todas as Entradas MIDI ({midiDevices.length} conectada(s))</option>
                    {midiDevices.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.manufacturer})
                      </option>
                    ))}
                  </select>

                  <div className="px-3 py-2 rounded-lg bg-[#0d1016] border border-slate-800 font-mono text-[11px] text-sky-300 min-w-[210px] max-w-[320px] truncate text-center">
                    {lastMidiMessage || 'Aguardando sinal MIDI...'}
                  </div>
                </div>

                {settings.selectedMidiInputId !== 'all' &&
                  !midiDevices.some((d) => d.id === settings.selectedMidiInputId) && (
                    <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-amber-950/50 border border-amber-500/50 text-[11px] text-amber-200">
                      <span>O controlador MIDI selecionado anteriormente não está conectado no momento.</span>
                      <button
                        type="button"
                        onClick={() => setSettings((s) => ({ ...s, selectedMidiInputId: 'all' }))}
                        className="px-2 py-1 rounded bg-amber-400 text-slate-950 font-bold text-[10px] cursor-pointer shrink-0"
                      >
                        Usar Todos
                      </button>
                    </div>
                  )}

                {/* Detected MIDI Controllers Cards */}
                {midiDevices.length === 0 ? (
                  <div className="px-3 py-3 rounded-md bg-[#0d1016] border border-dashed border-slate-700 text-[11px] text-slate-400 text-center">
                    Nenhum controlador MIDI detectado ainda. Conecte o cabo USB do teclado/controlador e clique em{' '}
                    <strong className="text-sky-300">Detectar MIDI</strong> (ou toque uma tecla para testar).
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto">
                    {midiDevices.map((d) => {
                      const isListening =
                        settings.selectedMidiInputId === 'all' || settings.selectedMidiInputId === d.id;
                      const isFocused = settings.selectedMidiInputId === d.id;
                      return (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() =>
                            setSettings((s) => ({
                              ...s,
                              selectedMidiInputId: isFocused ? 'all' : d.id,
                            }))
                          }
                          className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-md border text-left transition-colors cursor-pointer ${
                            isFocused
                              ? 'bg-sky-500/20 border-sky-400 text-white'
                              : isListening
                              ? 'bg-emerald-500/10 border-emerald-500/40 text-slate-100'
                              : 'bg-[#0d1016] border-slate-800 text-slate-400'
                          }`}
                          title={
                            isFocused
                              ? 'Clique para voltar a ouvir todas as entradas MIDI'
                              : 'Clique para isolar apenas este controlador MIDI'
                          }
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-semibold truncate">{d.name}</div>
                            <div className="text-[10px] text-slate-400 truncate">
                              {d.manufacturer} · Porta {d.connection === 'open' ? 'aberta' : d.connection}
                            </div>
                          </div>
                          <span
                            className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded shrink-0 ${
                              isFocused
                                ? 'bg-sky-500 text-slate-950'
                                : isListening
                                ? 'bg-emerald-500/25 text-emerald-300'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {isFocused ? 'EXCLUSIVO' : isListening ? 'ATIVO' : 'INATIVO'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-lg bg-[#12161d] border border-slate-800">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-slate-200">Curva de Velocity:</span>
                  {(['LIGHT', 'MEDIUM', 'HEAVY', 'FIXED'] as const).map((vc) => (
                    <button
                      key={vc}
                      type="button"
                      onClick={() => setSettings((s) => ({ ...s, velocityCurve: vc }))}
                      className={`px-2.5 py-1 rounded text-xs font-mono cursor-pointer ${
                        settings.velocityCurve === vc
                          ? 'bg-sky-500 text-slate-950 font-bold'
                          : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {vc}
                    </button>
                  ))}
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.localKeyboardEnabled}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, localKeyboardEnabled: e.target.checked }))
                    }
                    className="accent-red-500"
                  />
                  <span>Tocar pelo Teclado QWERTY (Z-M / Q-P)</span>
                </label>
              </div>

              <div className="p-4 rounded-lg bg-[#12161d] border border-slate-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-white uppercase tracking-wider">
                    <Cpu className="w-3.5 h-3.5 text-sky-400" />
                    <span>Roteamento USB MIDI, Canais &amp; Pan Estéreo por Módulo</span>
                  </div>
                  <span className="text-[10px] text-slate-400">
                    Para usar 2 controladores USB simultâneos, deixe a entrada global acima em &ldquo;Todas as Entradas&rdquo;
                  </span>
                </div>
                <div className="space-y-1.5">
                  {channelList.map((ch) => {
                    const inputIdVal =
                      settings.midiInputIds?.[ch.key] ||
                      (ch.fallbackInputKey ? settings.midiInputIds?.[ch.fallbackInputKey] : undefined) ||
                      'all';
                    const panKey = ch.panKey;
                    const panVal = panKey ? settings.layerPan?.[panKey] ?? 0 : 0;
                    const panLabel =
                      panVal === 0 ? 'C' : panVal < 0 ? `L${Math.abs(panVal)}` : `R${panVal}`;

                    return (
                      <div
                        key={ch.key}
                        className="grid grid-cols-1 md:grid-cols-[175px_minmax(0,1fr)_108px_145px] items-center gap-2 px-3 py-2 rounded bg-[#0d1016] border border-slate-800"
                      >
                        <span className="text-xs font-medium text-slate-200 truncate">{ch.label}</span>

                        <select
                          value={inputIdVal}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSettings((s) => ({
                              ...s,
                              midiInputIds: {
                                pianoA: 'all',
                                pianoB: 'all',
                                strings: 'all',
                                synth: 'all',
                                synthA: 'all',
                                synthB: 'all',
                                synthC: 'all',
                                organ: 'all',
                                organA: 'all',
                                organB: 'all',
                                pads: 'all',
                                drums: 'all',
                                ...(s.midiInputIds || {}),
                                [ch.key]: val,
                                ...(ch.mirrorLegacyKey ? { [ch.mirrorLegacyKey]: val } : {}),
                              },
                            }));
                          }}
                          className="w-full min-w-0 px-2 py-1 rounded bg-slate-800 border border-slate-700 text-[11px] text-slate-100 truncate"
                          title="Selecionar controlador USB MIDI específico para este módulo/canal"
                        >
                          <option value="all">USB: Todos</option>
                          {midiDevices.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                        </select>

                        <select
                          value={safeMidiChannels[ch.key] ?? 0}
                          onChange={(e) => {
                            const nextCh = Number(e.target.value);
                            setSettings((s) => ({
                              ...s,
                              midiChannels: {
                                ...safeMidiChannels,
                                ...(s.midiChannels || {}),
                                [ch.key]: nextCh,
                                ...(ch.mirrorLegacyKey ? { [ch.mirrorLegacyKey]: nextCh } : {}),
                              },
                            }));
                          }}
                          className="px-2 py-1 rounded bg-slate-800 border border-slate-700 text-xs font-mono text-sky-300"
                        >
                          <option value={0}>OMNI</option>
                          {Array.from({ length: 16 }).map((_, idx) => (
                            <option key={idx + 1} value={idx + 1}>
                              CH {idx + 1}
                            </option>
                          ))}
                        </select>

                        {panKey ? (
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] font-mono text-slate-400 w-7 shrink-0">
                              PAN
                            </span>
                            <input
                              type="range"
                              min={-50}
                              max={50}
                              step={1}
                              value={panVal}
                              onDoubleClick={() =>
                                setSettings((s) => ({
                                  ...s,
                                  layerPan: {
                                    pianoA: 0,
                                    pianoB: 0,
                                    strings: 0,
                                    synth: 0,
                                    organ: 0,
                                    pads: 0,
                                    ...(s.layerPan || {}),
                                    [panKey]: 0,
                                  },
                                }))
                              }
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setSettings((s) => ({
                                  ...s,
                                  layerPan: {
                                    pianoA: 0,
                                    pianoB: 0,
                                    strings: 0,
                                    synth: 0,
                                    organ: 0,
                                    pads: 0,
                                    ...(s.layerPan || {}),
                                    [panKey]: val,
                                  },
                                }));
                              }}
                              title="Pan Estéreo L/R (duplo clique para centralizar)"
                              className="w-full accent-sky-400 cursor-pointer"
                            />
                            <span
                              className={`text-[10px] font-mono font-bold w-8 text-right tabular-nums shrink-0 ${
                                panVal === 0 ? 'text-slate-400' : 'text-amber-300'
                              }`}
                            >
                              {panLabel}
                            </span>
                          </div>
                        ) : (
                          <div className="text-[10px] font-mono text-slate-500 text-right truncate">
                            {ch.panNote || 'Pan por Pad no módulo'}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {tab === 'mappings' && (
            <div className="space-y-4">
              {/* Learn Quick Start Banner */}
              <div className="p-4 rounded-lg bg-[#12161d] border border-amber-400/30 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-xs font-bold text-amber-300 uppercase tracking-wider">
                    MIDI Learn Universal (Botões, Knobs, Faders, Drawbars & Pads)
                  </h3>
                  <p className="text-xs text-slate-300 mt-1">
                    Ative o MIDI Learn (ou clique com o botão direito em qualquer controle do painel) e mova um botão/knob/fader no seu controlador MIDI.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    midiMapping.setMidiLearnActive(true);
                    onClose();
                  }}
                  className="px-3.5 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  Ativar MIDI Learn no Painel
                </button>
              </div>

              {/* Actions Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExportMappings}
                    disabled={mappedList.length === 0}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs text-slate-200 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Exportar JSON</span>
                  </button>
                  <label className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>Importar JSON</span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={handleImportMappingsFile}
                      className="hidden"
                    />
                  </label>
                </div>

                {mappedList.length > 0 && (
                  <button
                    type="button"
                    onClick={midiMapping.clearAllMappings}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-900/50 hover:bg-red-800 text-xs text-red-200 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Limpar Todos</span>
                  </button>
                )}
              </div>

              {/* Mappings Table */}
              {mappedList.length === 0 ? (
                <div className="py-10 text-center rounded-lg border border-slate-800 bg-[#11151c] text-xs text-slate-400">
                  Nenhum controle mapeado ainda. Clique em <strong className="text-amber-300">Ativar MIDI Learn no Painel</strong> ou clique com o botão direito em qualquer knob, fader, drawbar ou botão.
                </div>
              ) : (
                <div className="rounded-lg border border-slate-800 bg-[#11151c] divide-y divide-slate-800/80 max-h-72 overflow-y-auto">
                  {mappedList.map((m) => (
                    <div
                      key={m.controlId}
                      className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-white truncate">{m.label}</div>
                        <div className="font-mono text-[10px] text-slate-400">
                          {m.controlId} · {m.kind === 'continuous' ? 'Contínuo' : 'Botão/Trigger'}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <select
                          value={m.msgType}
                          onChange={(e) =>
                            midiMapping.updateMappingManual(m.controlId, {
                              msgType: e.target.value as 'cc' | 'note',
                            })
                          }
                          className="px-2 py-1 rounded bg-slate-800 border border-slate-700 font-mono text-[11px] text-sky-300"
                        >
                          <option value="cc">CC</option>
                          <option value="note">NOTA</option>
                        </select>

                        <input
                          type="number"
                          min={0}
                          max={127}
                          value={m.number}
                          onChange={(e) =>
                            midiMapping.updateMappingManual(m.controlId, {
                              number: Math.max(0, Math.min(127, Number(e.target.value))),
                            })
                          }
                          className="w-14 px-2 py-1 rounded bg-slate-800 border border-slate-700 font-mono text-[11px] text-white tabular-nums"
                          title="Número CC ou Nota MIDI (0-127)"
                        />

                        <select
                          value={m.channel}
                          onChange={(e) =>
                            midiMapping.updateMappingManual(m.controlId, {
                              channel: Number(e.target.value),
                            })
                          }
                          className="px-2 py-1 rounded bg-slate-800 border border-slate-700 font-mono text-[11px] text-slate-200"
                        >
                          <option value={0}>OMNI</option>
                          {Array.from({ length: 16 }).map((_, idx) => (
                            <option key={idx + 1} value={idx + 1}>
                              CH {idx + 1}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={() => midiMapping.removeMapping(m.controlId)}
                          title="Remover mapeamento"
                          className="p-1.5 rounded bg-slate-800 hover:bg-red-700 text-slate-300 hover:text-white cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'backup' && (() => {
            let totalChars = 0;
            try {
              for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (!k) continue;
                const v = localStorage.getItem(k) || '';
                totalChars += k.length + v.length;
              }
            } catch {
              totalChars = 0;
            }
            const usedKb = Math.round((totalChars * 2) / 1024);
            const quotaKb = 5120;
            const usedPct = Math.min(100, Math.round((usedKb / quotaKb) * 100));

            return (
            <div className="space-y-4">
              <div className="p-4 rounded-lg bg-[#12161d] border border-emerald-500/35 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-bold text-emerald-300 uppercase tracking-wider flex items-center gap-2">
                      <Archive className="w-4 h-4" />
                      <span>Backup Completo do Setup (.workestra.json)</span>
                    </h3>
                    <p className="text-xs text-slate-300 mt-1">
                      Salve ou restaure em um único arquivo todos os seus Bancos/Presets, Setlist completo com cifras e BPM, ajustes dos módulos, roteamentos MIDI/Pan e mapeamentos MIDI Learn.
                    </p>
                  </div>
                </div>

                {backupSummary && (
                  <div className="grid grid-cols-3 gap-2">
                    <div className="p-2.5 rounded-lg bg-[#0d1016] border border-slate-800">
                      <div className="text-[10px] text-slate-400">Presets de Banco</div>
                      <div className="font-mono text-sm font-bold text-white mt-0.5 tabular-nums">
                        {backupSummary.presetsCount}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#0d1016] border border-slate-800">
                      <div className="text-[10px] text-slate-400">Músicas no Setlist</div>
                      <div className="font-mono text-sm font-bold text-emerald-300 mt-0.5 tabular-nums">
                        {backupSummary.songsCount}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#0d1016] border border-slate-800">
                      <div className="text-[10px] text-slate-400">Controles MIDI Learn</div>
                      <div className="font-mono text-sm font-bold text-amber-300 mt-0.5 tabular-nums">
                        {backupSummary.mappingsCount}
                      </div>
                    </div>
                  </div>
                )}

                {/* localStorage Space Usage Indicator */}
                <div className="p-2.5 rounded-lg bg-[#0d1016] border border-slate-800 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-300 font-medium">
                      Memória de Sessão / Setlist / Presets (localStorage)
                    </span>
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        usedPct >= 85
                          ? 'text-rose-400'
                          : usedPct >= 65
                          ? 'text-amber-300'
                          : 'text-emerald-300'
                      }`}
                    >
                      {usedKb.toLocaleString('pt-BR')} KB / {quotaKb.toLocaleString('pt-BR')} KB ({usedPct}%)
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        usedPct >= 85
                          ? 'bg-rose-500'
                          : usedPct >= 65
                          ? 'bg-amber-400'
                          : 'bg-emerald-500'
                      }`}
                      style={{ width: `${Math.max(2, usedPct)}%` }}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      onExportSetup?.();
                      setBackupFeedback({
                        ok: true,
                        msg: 'Arquivo .workestra.json gerado e baixado com sucesso.',
                      });
                    }}
                    className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Exportar Setup (.workestra.json)</span>
                  </button>

                  <label className="flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold cursor-pointer">
                    <Upload className="w-4 h-4" />
                    <span>Importar Setup (.workestra.json)</span>
                    <input
                      type="file"
                      accept=".workestra.json,.json,application/json"
                      onChange={handleImportSetupFile}
                      className="hidden"
                    />
                  </label>
                </div>

                {backupFeedback && (
                  <div
                    className={`px-3 py-2 rounded-md border text-xs ${
                      backupFeedback.ok
                        ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                        : 'bg-red-950/60 border-red-500/50 text-red-200'
                    }`}
                  >
                    {backupFeedback.msg}
                  </div>
                )}

                <div className="p-3 rounded-lg bg-amber-950/35 border border-amber-500/35 text-[11px] text-amber-200/95 space-y-1">
                  <div className="font-bold text-amber-300">
                    Aviso sobre Timbres Importados (.sf2 / .npno / .nsmp / .wav)
                  </div>
                  <p className="text-amber-100/85 leading-relaxed">
                    Os arquivos de áudio importados ficam armazenados separadamente no{' '}
                    <strong>IndexedDB</strong> (biblioteca <strong>Pastas</strong>) e{' '}
                    <strong>não são incluídos</strong> dentro do arquivo{' '}
                    <code className="font-mono text-amber-200">.workestra.json</code>. Ao restaurar o setup em outro computador, importe novamente os respectivos arquivos na aba <strong>Pastas</strong> mantendo os mesmos nomes.
                  </p>
                </div>
              </div>
            </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
};

import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, ListMusic, Radio, Sliders, Square, X } from 'lucide-react';
import { MidiDeviceInfo, audioEngine } from './audio/WorkstationAudioEngine';
import {
  ModuleZoomNavigator,
  ZOOM_MODULE_ORDER,
  ZoomModuleId,
} from './components/hardware/ModuleZoomNavigator';
import { StageKeybed } from './components/hardware/StageKeybed';
import { ContinuousPadsModule } from './components/modules/ContinuousPadsModule';
import { DrumPadsModule } from './components/modules/DrumPadsModule';
import { OrganModule } from './components/modules/OrganModule';
import { PianoProgramModule } from './components/modules/PianoProgramModule';
import { StringsModule } from './components/modules/StringsModule';
import { SynthModule } from './components/modules/SynthModule';

const AudioMidiModal = React.lazy(() =>
  import('./components/modals/AudioMidiModal').then((m) => ({ default: m.AudioMidiModal }))
);
const SongSetlistModal = React.lazy(() =>
  import('./components/modals/SongSetlistModal').then((m) => ({ default: m.SongSetlistModal }))
);
const TimbreBrowserModal = React.lazy(() =>
  import('./components/modals/TimbreBrowserModal').then((m) => ({ default: m.TimbreBrowserModal }))
);
const TimbreQuickListModal = React.lazy(() =>
  import('./components/modals/TimbreQuickListModal').then((m) => ({ default: m.TimbreQuickListModal }))
);

import {
  MidiMappingProvider,
  MidiSectionProvider,
  useMidiControllable,
  useMidiLearnBanner,
  useMidiMapping,
} from './context/MidiMappingContext';

import {
  DEFAULT_DRUM_PADS,
  DEFAULT_DRUM_PRESETS,
  DEFAULT_TIMBRES,
  FACTORY_PRESETS,
  INITIAL_AUDIO_MIDI_SETTINGS,
  INITIAL_DRUMS_STATE,
  INITIAL_MASTER_STATE,
  INITIAL_ORGAN_STATE,
  INITIAL_PADS_STATE,
  INITIAL_PIANO_STATE,
  INITIAL_STRINGS_STATE,
  INITIAL_SYNTH_STATE,
  ORGAN_MODEL_TIMBRE_IDS,
} from './data/defaultLibrary';
import {
  AudioMidiSettings,
  ContinuousPadsModuleState,
  DrumPadsModuleState,
  MasterProgramState,
  OrganModuleState,
  PianoModuleState,
  ProgramPresetSnapshot,
  SongPageItem,
  StringsModuleState,
  SynthModuleState,
  TimbreFolderId,
  TimbreItem,
} from './types/workstation';
import { createWorkestraBackupBundle, parseWorkestraBackupBundle } from './utils/backupSetup';
import {
  deleteUserTimbreFromDB,
  loadAllUserTimbresMeta,
  loadTimbreBinaryFromDB,
  parseTimbreFile,
  updateUserTimbreMetaInDB,
} from './utils/timbreParser';

const MemoOrganModule = React.memo(OrganModule);
const MemoPianoProgramModule = React.memo(PianoProgramModule);
const MemoSynthModule = React.memo(SynthModule);
const MemoStringsModule = React.memo(StringsModule);
const MemoContinuousPadsModule = React.memo(ContinuousPadsModule);
const MemoDrumPadsModule = React.memo(DrumPadsModule);
const MemoStageKeybed = React.memo(StageKeybed);

const QWERTY_NOTE_MAP: Record<string, number> = {
  z: 48,
  s: 49,
  x: 50,
  d: 51,
  c: 52,
  v: 53,
  g: 54,
  b: 55,
  h: 56,
  n: 57,
  j: 58,
  m: 59,
  ',': 60,
  q: 60,
  '2': 61,
  w: 62,
  '3': 63,
  e: 64,
  r: 65,
  '5': 66,
  t: 67,
  '6': 68,
  y: 69,
  '7': 70,
  u: 71,
  i: 72,
};

const PRESETS_STORAGE_KEY = 'workestra_user_presets_v1';
const SESSION_STORAGE_KEY = 'workestra_session_state_v1';
const SETLIST_STORAGE_KEY = 'workestra_setlist_v1';
const REALISM_OPTIN_FLAG_KEY = 'workestra_realism_optin_v1';

const needsRealismOptInReset = (() => {
  try {
    return localStorage.getItem(REALISM_OPTIN_FLAG_KEY) !== '1';
  } catch {
    return false;
  }
})();

if (needsRealismOptInReset) {
  try {
    localStorage.setItem(REALISM_OPTIN_FLAG_KEY, '1');
  } catch {
    // ignore
  }
}

const DEFAULT_SETLIST: SongPageItem[] = [
  {
    id: 'song-1',
    title: 'Abertura / Louvor 01',
    artist: '',
    key: 'C',
    bpm: 72,
    presetId: 'preset-a1',
    syncPadKey: true,
    syncBpm: true,
    cifra:
      '[Intro]\nC   G/B   Am7   Fmaj7\n\n[Verso]\nC               G/B\nPiano + Pad contínuo sustentando\nAm7             Fmaj7\nSubida suave com Strings no Refrão\n\n[Refrão]\nFmaj7   G   Am7   C/E',
  },
  {
    id: 'song-2',
    title: 'Adoração / Louvor 02',
    artist: '',
    key: 'G',
    bpm: 68,
    presetId: 'preset-a2',
    syncPadKey: true,
    syncBpm: true,
    cifra:
      '[Intro]\nG   D/F#   Em7   Cadd9\n\n[Verso]\nG             D/F#\nFelt Piano intimista\nEm7           Cadd9\nEntrar com Strings + Synth Warm no Pré-Refrão',
  },
];

const PAD_KEY_ALIASES: Record<string, string> = {
  C: 'C',
  'B#': 'C',
  'C#': 'C#',
  DB: 'C#',
  D: 'D',
  'D#': 'D#',
  EB: 'D#',
  E: 'E',
  FB: 'E',
  'E#': 'F',
  F: 'F',
  'F#': 'F#',
  GB: 'F#',
  G: 'G',
  'G#': 'G#',
  AB: 'G#',
  A: 'A',
  'A#': 'A#',
  BB: 'A#',
  B: 'B',
  CB: 'B',
};

function toPadChromaticKey(rawKey: string | undefined): string {
  const m = String(rawKey || 'C')
    .trim()
    .replace(/♯/g, '#')
    .replace(/♭/g, 'b')
    .match(/^([A-Ga-g][#b]?)/);
  if (!m) return 'C';
  return PAD_KEY_ALIASES[m[1].toUpperCase()] || 'C';
}

interface SavedSessionState {
  piano?: PianoModuleState;
  synth?: SynthModuleState;
  organ?: OrganModuleState;
  strings?: StringsModuleState;
  pads?: ContinuousPadsModuleState;
  drums?: DrumPadsModuleState;
  master?: MasterProgramState;
  audioSettings?: AudioMidiSettings;
}

function loadSavedSession(): SavedSessionState {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SavedSessionState;
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore
  }
  return {};
}

const LEGACY_NATIVE_TIMBRE_PREFIXES = ['pa-', 'pb-', 'sy-', 'st-', 'pd-'];
const LEGACY_NATIVE_DRUM_NAMES = new Set([
  'Kick Punch',
  'Snare Studio',
  'Rimshot',
  'Hand Clap',
  'Closed Hat',
  'Open Hat',
  'Tambourine',
  'Shaker',
  'Low Tom',
  'Mid Tom',
  'High Tom',
  'Cowbell',
  'Crash Cymbal',
  'Ride Bell',
  'Stage Hit',
  'Sub Drop',
]);
const LEGACY_FACTORY_PRESET_NAMES = new Set([
  'Grand Stage Worship',
  'EP Tines + Lush Strings',
  'Gospel B3 & Upright',
  'Arena SuperSaw Arp',
  'Solo Felt Piano',
  'Funk Clav & Brass',
  'Jazz B3 & Rhodes',
  'Cinema Orchestra',
]);

function sanitizeTimbreId(id?: string): string {
  if (!id) return '';
  if (LEGACY_NATIVE_TIMBRE_PREFIXES.some((prefix) => id.startsWith(prefix))) {
    return '';
  }
  return id;
}

function mergePianoState(saved?: Partial<PianoModuleState>): PianoModuleState {
  if (!saved) return INITIAL_PIANO_STATE;
  const chAId = sanitizeTimbreId(saved.channelA?.timbreId);
  const chBId = sanitizeTimbreId(saved.channelB?.timbreId);
  const realismReset = needsRealismOptInReset
    ? { softRelease: false, stringRes: false, pedalNoise: false, keyNoise: false }
    : {};
  return {
    ...INITIAL_PIANO_STATE,
    ...saved,
    ...realismReset,
    channelA: { ...INITIAL_PIANO_STATE.channelA, ...(saved.channelA || {}), timbreId: chAId },
    channelB: { ...INITIAL_PIANO_STATE.channelB, ...(saved.channelB || {}), timbreId: chBId },
  };
}

function mergeSynthState(saved?: Partial<SynthModuleState>): SynthModuleState {
  if (!saved) return INITIAL_SYNTH_STATE;
  const tid = sanitizeTimbreId(saved.timbreId);
  const hadNativeTimbre = Boolean(saved.timbreId && !tid);
  const inferredMode: SynthModuleState['mode'] =
    saved.mode === 'ANALOG' || (saved.waveform && saved.waveform !== 'Sample') ? 'ANALOG' : 'SAMPLES';

  const migrateChannel = (
    rawCh: Partial<SynthModuleState['channelA']> | undefined,
    defaultCh: SynthModuleState['channelA'],
    isPrimary: boolean
  ): SynthModuleState['channelA'] => {
    const merged = { ...defaultCh, ...(rawCh || {}) };
    const hasOwnSource =
      rawCh?.timbreId !== undefined || rawCh?.mode !== undefined || rawCh?.waveform !== undefined;
    if (hasOwnSource) {
      const cleanTid = sanitizeTimbreId(rawCh?.timbreId);
      const chMode: SynthModuleState['mode'] =
        rawCh?.mode === 'ANALOG' || (rawCh?.waveform && rawCh.waveform !== 'Sample')
          ? 'ANALOG'
          : rawCh?.mode === 'EXTERN'
          ? 'EXTERN'
          : 'SAMPLES';
      const chWave = rawCh?.waveform ?? (chMode === 'ANALOG' ? 'Sawtooth' : 'Sample');
      return {
        ...merged,
        timbreId: cleanTid,
        mode: chMode,
        waveform: chWave,
        waveformCategory: rawCh?.waveformCategory ?? (chWave === 'Sample' ? 'SMPL' : 'ANALOG'),
        octaveShift: rawCh?.octaveShift ?? saved.octaveShift ?? 0,
        kbZone: rawCh?.kbZone ?? saved.kbZone ?? 4,
      };
    }
    // Legacy migration: assign module-level timbre/waveform to channel A (and any legacy-enabled channel)
    if (isPrimary || merged.enabled) {
      return {
        ...merged,
        timbreId: tid,
        mode: hadNativeTimbre && inferredMode === 'SAMPLES' ? 'SAMPLES' : inferredMode,
        waveform: saved.waveform ?? (inferredMode === 'ANALOG' ? 'Sawtooth' : 'Sample'),
        waveformCategory: saved.waveformCategory ?? (inferredMode === 'ANALOG' ? 'ANALOG' : 'SMPL'),
        octaveShift: saved.octaveShift ?? 0,
        kbZone: saved.kbZone ?? 4,
      };
    }
    return {
      ...merged,
      timbreId: '',
      mode: 'SAMPLES',
      waveform: 'Sample',
      waveformCategory: 'SMPL',
      octaveShift: saved.octaveShift ?? 0,
      kbZone: saved.kbZone ?? 4,
    };
  };

  const chA = migrateChannel(saved.channelA, INITIAL_SYNTH_STATE.channelA, true);
  const chB = migrateChannel(saved.channelB, INITIAL_SYNTH_STATE.channelB, false);
  const chC = migrateChannel(saved.channelC, INITIAL_SYNTH_STATE.channelC, false);

  return {
    ...INITIAL_SYNTH_STATE,
    ...saved,
    on: hadNativeTimbre && !chB.timbreId && !chC.timbreId ? false : Boolean(saved.on),
    timbreId: chA.timbreId || tid,
    mode: hadNativeTimbre && inferredMode === 'SAMPLES' ? 'SAMPLES' : inferredMode,
    channelA: chA,
    channelB: chB,
    channelC: chC,
  };
}

const BUILTIN_ORGAN_TIMBRE_IDS = new Set(Object.values(ORGAN_MODEL_TIMBRE_IDS));

function sanitizeDrawbars(
  raw: unknown,
  fallback: OrganModuleState['drawbars']
): OrganModuleState['drawbars'] {
  if (Array.isArray(raw) && raw.length === 9) {
    return raw.map((v, idx) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(0, Math.min(8, Math.round(n))) : fallback[idx];
    }) as OrganModuleState['drawbars'];
  }
  return [...fallback] as OrganModuleState['drawbars'];
}

function mergeOrganState(saved?: Partial<OrganModuleState>): OrganModuleState {
  if (!saved) return INITIAL_ORGAN_STATE;
  const modelA = saved.channelA?.model ?? saved.model ?? INITIAL_ORGAN_STATE.channelA.model ?? 'B3';
  const cleanTidA = sanitizeTimbreId(saved.channelA?.timbreId) || sanitizeTimbreId(saved.timbreId);
  const tidA = cleanTidA || ORGAN_MODEL_TIMBRE_IDS[modelA] || INITIAL_ORGAN_STATE.timbreId;
  const octA = saved.channelA?.octaveShift ?? saved.octaveShift ?? INITIAL_ORGAN_STATE.octaveShift;
  const zoneA = saved.channelA?.kbZone ?? saved.kbZone ?? INITIAL_ORGAN_STATE.kbZone;
  const topDrawbars = sanitizeDrawbars(saved.drawbars, INITIAL_ORGAN_STATE.drawbars);
  const drawbarsA = sanitizeDrawbars(saved.channelA?.drawbars, topDrawbars);

  const modelB = saved.channelB?.model ?? INITIAL_ORGAN_STATE.channelB.model ?? 'VOX';
  const cleanTidB = sanitizeTimbreId(saved.channelB?.timbreId);
  const tidB =
    cleanTidB ||
    ORGAN_MODEL_TIMBRE_IDS[modelB] ||
    INITIAL_ORGAN_STATE.channelB.timbreId ||
    'or-vox';
  const octB = saved.channelB?.octaveShift ?? INITIAL_ORGAN_STATE.channelB.octaveShift ?? 0;
  const zoneB = saved.channelB?.kbZone ?? INITIAL_ORGAN_STATE.channelB.kbZone ?? 4;
  const drawbarsB = sanitizeDrawbars(
    saved.channelB?.drawbars,
    INITIAL_ORGAN_STATE.channelB.drawbars ?? INITIAL_ORGAN_STATE.drawbars
  );

  return {
    ...INITIAL_ORGAN_STATE,
    ...saved,
    model: modelA,
    timbreId: tidA,
    octaveShift: octA,
    kbZone: zoneA,
    drawbars: drawbarsA,
    channelA: {
      ...INITIAL_ORGAN_STATE.channelA,
      ...(saved.channelA || {}),
      model: modelA,
      timbreId: tidA,
      octaveShift: octA,
      kbZone: zoneA,
      drawbars: drawbarsA,
    },
    channelB: {
      ...INITIAL_ORGAN_STATE.channelB,
      ...(saved.channelB || {}),
      sustainPedal: Boolean(saved.channelB?.sustainPedal),
      model: modelB,
      timbreId: tidB,
      octaveShift: octB,
      kbZone: zoneB,
      drawbars: drawbarsB,
    },
  };
}

function mergeStringsState(saved?: Partial<StringsModuleState>): StringsModuleState {
  if (!saved) return INITIAL_STRINGS_STATE;
  const tid = sanitizeTimbreId(saved.timbreId);
  const hadNativeTimbre = Boolean(saved.timbreId && !tid);
  return {
    ...INITIAL_STRINGS_STATE,
    ...saved,
    on: hadNativeTimbre ? false : Boolean(saved.on),
    timbreId: tid,
  };
}

function mergePadsState(saved?: Partial<ContinuousPadsModuleState>): ContinuousPadsModuleState {
  if (!saved) return INITIAL_PADS_STATE;
  const tid = sanitizeTimbreId(saved.timbreId);
  const hadNativeTimbre = Boolean(saved.timbreId && !tid);
  return {
    ...INITIAL_PADS_STATE,
    ...saved,
    on: hadNativeTimbre ? false : Boolean(saved.on),
    isPlaying: false,
    timbreId: tid,
    character: tid ? saved.character || 'CUSTOM .WAV' : 'CUSTOM .WAV',
  };
}

function toFiniteNumber(value: unknown, fallback: number, min?: number, max?: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  let clamped = num;
  if (typeof min === 'number') clamped = Math.max(min, clamped);
  if (typeof max === 'number') clamped = Math.min(max, clamped);
  return clamped;
}

function mergeAudioSettings(saved?: Partial<AudioMidiSettings>): AudioMidiSettings {
  if (!saved || typeof saved !== 'object') return INITIAL_AUDIO_MIDI_SETTINGS;

  const validLatencyHints: AudioMidiSettings['latencyHint'][] = [
    'ultra-low',
    'interactive',
    'balanced',
    'playback',
  ];
  const latencyHint =
    saved.latencyHint && validLatencyHints.includes(saved.latencyHint)
      ? saved.latencyHint
      : INITIAL_AUDIO_MIDI_SETTINGS.latencyHint;

  const validReverbTypes: AudioMidiSettings['reverbType'][] = ['STAGE', 'HALL', 'ROOM', 'CATHEDRAL'];
  const reverbType =
    saved.reverbType && validReverbTypes.includes(saved.reverbType)
      ? saved.reverbType
      : INITIAL_AUDIO_MIDI_SETTINGS.reverbType;

  const validEngineModes: NonNullable<AudioMidiSettings['engineMode']>[] = [
    'auto',
    'native-desktop',
    'web',
  ];
  const engineMode =
    saved.engineMode && validEngineModes.includes(saved.engineMode)
      ? saved.engineMode
      : INITIAL_AUDIO_MIDI_SETTINGS.engineMode;

  const validVelocityCurves: AudioMidiSettings['velocityCurve'][] = [
    'LIGHT',
    'MEDIUM',
    'HEAVY',
    'FIXED',
  ];
  const velocityCurve =
    saved.velocityCurve && validVelocityCurves.includes(saved.velocityCurve)
      ? saved.velocityCurve
      : INITIAL_AUDIO_MIDI_SETTINGS.velocityCurve;

  const validSampleRates: NonNullable<AudioMidiSettings['nativeSampleRate']>[] = [
    44100,
    48000,
    96000,
  ];
  const nativeSampleRate = validSampleRates.includes(
    Number(saved.nativeSampleRate) as NonNullable<AudioMidiSettings['nativeSampleRate']>
  )
    ? (Number(saved.nativeSampleRate) as NonNullable<AudioMidiSettings['nativeSampleRate']>)
    : INITIAL_AUDIO_MIDI_SETTINGS.nativeSampleRate;

  const validBufferFrames: NonNullable<AudioMidiSettings['nativeBufferFrames']>[] = [
    64,
    128,
    256,
    512,
    1024,
  ];
  const nativeBufferFrames = validBufferFrames.includes(
    Number(saved.nativeBufferFrames) as NonNullable<AudioMidiSettings['nativeBufferFrames']>
  )
    ? (Number(saved.nativeBufferFrames) as NonNullable<AudioMidiSettings['nativeBufferFrames']>)
    : INITIAL_AUDIO_MIDI_SETTINGS.nativeBufferFrames;

  const defaultEq = INITIAL_AUDIO_MIDI_SETTINGS.masterEqBands ?? [0, 0, 0, 0, 0, 0, 0, 0];
  const rawEq = Array.isArray(saved.masterEqBands) && saved.masterEqBands.length === 8
    ? saved.masterEqBands
    : defaultEq;
  const masterEqBands = rawEq.map((band, idx) =>
    toFiniteNumber(band, defaultEq[idx] ?? 0, -12, 12)
  ) as NonNullable<AudioMidiSettings['masterEqBands']>;

  const rawChannels = (
    saved.midiChannels && typeof saved.midiChannels === 'object' ? saved.midiChannels : {}
  ) as Partial<AudioMidiSettings['midiChannels']>;
  const legacySynthCh = toFiniteNumber(rawChannels.synth, INITIAL_AUDIO_MIDI_SETTINGS.midiChannels.synth, 0, 16);
  const legacyOrganCh = toFiniteNumber(rawChannels.organ, INITIAL_AUDIO_MIDI_SETTINGS.midiChannels.organ, 0, 16);
  const midiChannels: AudioMidiSettings['midiChannels'] = {
    pianoA: toFiniteNumber(rawChannels.pianoA, INITIAL_AUDIO_MIDI_SETTINGS.midiChannels.pianoA, 0, 16),
    pianoB: toFiniteNumber(rawChannels.pianoB, INITIAL_AUDIO_MIDI_SETTINGS.midiChannels.pianoB, 0, 16),
    strings: toFiniteNumber(rawChannels.strings, INITIAL_AUDIO_MIDI_SETTINGS.midiChannels.strings, 0, 16),
    synth: legacySynthCh,
    synthA: toFiniteNumber(rawChannels.synthA, legacySynthCh, 0, 16),
    synthB: toFiniteNumber(rawChannels.synthB, legacySynthCh, 0, 16),
    synthC: toFiniteNumber(rawChannels.synthC, legacySynthCh, 0, 16),
    organ: legacyOrganCh,
    organA: toFiniteNumber(rawChannels.organA, legacyOrganCh, 0, 16),
    organB: toFiniteNumber(rawChannels.organB, legacyOrganCh, 0, 16),
    pads: toFiniteNumber(rawChannels.pads, INITIAL_AUDIO_MIDI_SETTINGS.midiChannels.pads, 0, 16),
    drums: toFiniteNumber(rawChannels.drums, INITIAL_AUDIO_MIDI_SETTINGS.midiChannels.drums, 0, 16),
  };

  const defaultInputs = INITIAL_AUDIO_MIDI_SETTINGS.midiInputIds!;
  const rawInputs: Partial<NonNullable<AudioMidiSettings['midiInputIds']>> =
    saved.midiInputIds && typeof saved.midiInputIds === 'object' ? saved.midiInputIds : {};
  const legacySynthIn = typeof rawInputs.synth === 'string' ? rawInputs.synth : defaultInputs.synth;
  const legacyOrganIn = typeof rawInputs.organ === 'string' ? rawInputs.organ : defaultInputs.organ;
  const midiInputIds: NonNullable<AudioMidiSettings['midiInputIds']> = {
    pianoA: typeof rawInputs.pianoA === 'string' ? rawInputs.pianoA : defaultInputs.pianoA,
    pianoB: typeof rawInputs.pianoB === 'string' ? rawInputs.pianoB : defaultInputs.pianoB,
    strings: typeof rawInputs.strings === 'string' ? rawInputs.strings : defaultInputs.strings,
    synth: legacySynthIn,
    synthA: typeof rawInputs.synthA === 'string' ? rawInputs.synthA : legacySynthIn,
    synthB: typeof rawInputs.synthB === 'string' ? rawInputs.synthB : legacySynthIn,
    synthC: typeof rawInputs.synthC === 'string' ? rawInputs.synthC : legacySynthIn,
    organ: legacyOrganIn,
    organA: typeof rawInputs.organA === 'string' ? rawInputs.organA : legacyOrganIn,
    organB: typeof rawInputs.organB === 'string' ? rawInputs.organB : legacyOrganIn,
    pads: typeof rawInputs.pads === 'string' ? rawInputs.pads : defaultInputs.pads,
    drums: typeof rawInputs.drums === 'string' ? rawInputs.drums : defaultInputs.drums,
  };

  const defaultPan = INITIAL_AUDIO_MIDI_SETTINGS.layerPan!;
  const rawPan: Partial<NonNullable<AudioMidiSettings['layerPan']>> =
    saved.layerPan && typeof saved.layerPan === 'object' ? saved.layerPan : {};
  const layerPan: NonNullable<AudioMidiSettings['layerPan']> = {
    pianoA: toFiniteNumber(rawPan.pianoA, defaultPan.pianoA, -50, 50),
    pianoB: toFiniteNumber(rawPan.pianoB, defaultPan.pianoB, -50, 50),
    strings: toFiniteNumber(rawPan.strings, defaultPan.strings, -50, 50),
    synth: toFiniteNumber(rawPan.synth, defaultPan.synth, -50, 50),
    organ: toFiniteNumber(rawPan.organ, defaultPan.organ, -50, 50),
    pads: toFiniteNumber(rawPan.pads, defaultPan.pads, -50, 50),
  };

  return {
    ...INITIAL_AUDIO_MIDI_SETTINGS,
    ...saved,
    masterVolume: toFiniteNumber(saved.masterVolume, INITIAL_AUDIO_MIDI_SETTINGS.masterVolume, 0, 100),
    reverbMix: toFiniteNumber(saved.reverbMix, INITIAL_AUDIO_MIDI_SETTINGS.reverbMix, 0, 100),
    reverbDecay: toFiniteNumber(saved.reverbDecay, INITIAL_AUDIO_MIDI_SETTINGS.reverbDecay, 0.5, 6),
    reverbType,
    compressorEnabled: typeof saved.compressorEnabled === 'boolean' ? saved.compressorEnabled : INITIAL_AUDIO_MIDI_SETTINGS.compressorEnabled,
    masterEqEnabled: typeof saved.masterEqEnabled === 'boolean' ? saved.masterEqEnabled : true,
    masterEqBands,
    latencyHint,
    selectedAudioOutputId: typeof saved.selectedAudioOutputId === 'string' && saved.selectedAudioOutputId ? saved.selectedAudioOutputId : 'default',
    selectedMidiInputId: typeof saved.selectedMidiInputId === 'string' && saved.selectedMidiInputId ? saved.selectedMidiInputId : 'all',
    engineMode,
    nativeWsUrl: typeof saved.nativeWsUrl === 'string' && saved.nativeWsUrl ? saved.nativeWsUrl : INITIAL_AUDIO_MIDI_SETTINGS.nativeWsUrl,
    nativeSampleRate,
    nativeBufferFrames,
    selectedNativeDeviceId: typeof saved.selectedNativeDeviceId === 'string' && saved.selectedNativeDeviceId ? saved.selectedNativeDeviceId : 'default',
    midiChannels,
    midiInputIds,
    layerPan,
    velocityCurve,
    localKeyboardEnabled: typeof saved.localKeyboardEnabled === 'boolean' ? saved.localKeyboardEnabled : INITIAL_AUDIO_MIDI_SETTINGS.localKeyboardEnabled,
  };
}

interface WorkstationErrorBoundaryProps {
  children: React.ReactNode;
  variant?: 'app' | 'modal';
  resetKey?: string;
  onRecover?: () => void;
  onClose?: () => void;
}

interface WorkstationErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class WorkstationErrorBoundary extends React.Component<
  WorkstationErrorBoundaryProps,
  WorkstationErrorBoundaryState
> {
  constructor(props: WorkstationErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): WorkstationErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Erro inesperado ao renderizar interface.',
    };
  }

  componentDidUpdate(prevProps: WorkstationErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[Workestra] UI ErrorBoundary:', error, info);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.variant === 'modal') {
      return (
        <div
          className="fixed inset-0 z-[120] bg-black/85 flex items-center justify-center p-4"
          onClick={() => {
            this.setState({ hasError: false, errorMessage: '' });
            this.props.onClose?.();
          }}
        >
          <div
            className="w-full max-w-md rounded-xl border border-rose-500/40 bg-[#12161f] p-5 shadow-2xl text-neutral-100 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h3 className="text-sm font-black tracking-wider uppercase text-rose-300">
                Falha ao abrir painel de Áudio / MIDI
              </h3>
              <p className="text-xs text-neutral-400 break-words">
                {this.state.errorMessage || 'Alguma configuração salva estava incompatível.'}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  this.props.onRecover?.();
                  this.setState({ hasError: false, errorMessage: '' });
                }}
                className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold"
              >
                Restaurar Áudio Padrão
              </button>
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, errorMessage: '' });
                  this.props.onClose?.();
                }}
                className="px-3 py-1.5 rounded-md bg-white/10 hover:bg-white/20 text-neutral-200 text-xs font-semibold"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-[#0b0e14] text-neutral-100 flex items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-xl border border-rose-500/40 bg-[#12161f] p-6 shadow-2xl space-y-4">
          <h2 className="text-base font-black tracking-wider uppercase text-rose-300">
            Workestra · Recuperação de Interface
          </h2>
          <p className="text-xs text-neutral-300 leading-relaxed">
            Ocorreu um erro inesperado na tela. Você pode recarregar a interface ou limpar apenas as preferências da sessão atual (seus timbres importados continuam salvos).
          </p>
          <p className="text-[11px] font-mono text-neutral-400 bg-black/40 border border-white/10 rounded px-3 py-2 break-words">
            {this.state.errorMessage}
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                try {
                  localStorage.removeItem(SESSION_STORAGE_KEY);
                } catch {
                  // ignore
                }
                this.setState({ hasError: false, errorMessage: '' });
                window.location.reload();
              }}
              className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold"
            >
              Limpar Sessão Corrompida
            </button>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, errorMessage: '' })}
              className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold"
            >
              Recarregar
            </button>
          </div>
        </div>
      </div>
    );
  }
}

const NON_ZOOM_TARGET_SELECTOR =
  'button, input, select, textarea, a, [role="button"], [data-knob="true"], [data-fader="true"], [data-drawbar="true"]';

interface ModuleZoomSlotProps {
  moduleId: ZoomModuleId;
  maximizedModule: ZoomModuleId | null;
  onToggleMaximize: (id: ZoomModuleId) => void;
  title: string;
  children: React.ReactNode;
}

const ModuleZoomSlot = React.memo(function ModuleZoomSlot({
  moduleId,
  maximizedModule,
  onToggleMaximize,
  title,
  children,
}: ModuleZoomSlotProps) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const isMaximized = maximizedModule === moduleId;
  const [zoomRect, setZoomRect] = useState<{
    width: number;
    height: number;
    scale: number;
  } | null>(null);

  const computeZoom = useCallback((baseWidth: number, baseHeight: number) => {
    const maxW = window.innerWidth * 0.86;
    const maxH = window.innerHeight * 0.85;
    const scale = Math.min(maxW / baseWidth, maxH / baseHeight, 2.35);
    return {
      width: baseWidth,
      height: baseHeight,
      scale: Math.max(1, scale),
    };
  }, []);

  useLayoutEffect(() => {
    if (!isMaximized) {
      setZoomRect(null);
      return;
    }
    const el = slotRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    setZoomRect(computeZoom(rect.width, rect.height));

    const handleResize = () => {
      setZoomRect((prev) => (prev ? computeZoom(prev.width, prev.height) : null));
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isMaximized, computeZoom]);

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest(NON_ZOOM_TARGET_SELECTOR)) {
        return;
      }
      e.stopPropagation();
      onToggleMaximize(moduleId);
    },
    [moduleId, onToggleMaximize]
  );

  return (
    <div
      ref={slotRef}
      className="min-w-0 min-h-0 h-full w-full"
      style={
        isMaximized && zoomRect
          ? { minWidth: zoomRect.width, minHeight: zoomRect.height }
          : undefined
      }
    >
      <div
        onDoubleClick={handleDoubleClick}
        title={isMaximized ? 'Duplo clique no módulo ou ESC para restaurar' : title}
        style={
          isMaximized && zoomRect
            ? {
                position: 'fixed',
                top: '50%',
                left: '50%',
                width: zoomRect.width,
                height: zoomRect.height,
                transform: `translate3d(-50%, -50%, 0) scale(${zoomRect.scale})`,
                transformOrigin: 'center center',
                zIndex: 45,
                boxShadow: '0 28px 80px rgba(0, 0, 0, 0.88)',
                borderRadius: '0.5rem',
              }
            : undefined
        }
        className={isMaximized ? 'transition-transform duration-150 ease-out' : 'h-full w-full min-w-0 min-h-0'}
      >
        {children}
      </div>
    </div>
  );
});

const ToastOverlay = React.memo(function ToastOverlay({ toastMsg }: { toastMsg: string | null }) {
  const midiBanner = useMidiLearnBanner();
  const msg = midiBanner || toastMsg;
  if (!msg) return null;
  return (
    <div className="fixed top-12 right-4 z-[60] px-3 py-1.5 rounded-lg bg-[#0d1117] border border-sky-400/50 text-xs font-mono text-sky-200 shadow-xl">
      {msg}
    </div>
  );
});

const SetlistMidiHooks: React.FC<{ onPrev: () => void; onNext: () => void }> = React.memo(
  ({ onPrev, onNext }) => {
    useMidiControllable({
      explicitId: 'prev',
      label: 'Setlist · Música Anterior',
      kind: 'trigger',
      onTrigger: onPrev,
    });
    useMidiControllable({
      explicitId: 'next',
      label: 'Setlist · Próxima Música',
      kind: 'trigger',
      onTrigger: onNext,
    });
    return null;
  }
);

const MasterMidiHooks: React.FC<{
  setSettings: React.Dispatch<React.SetStateAction<AudioMidiSettings>>;
}> = React.memo(({ setSettings }) => {
  useMidiControllable({
    explicitId: 'master.volume',
    label: 'Volume Master',
    kind: 'continuous',
    min: 0,
    max: 100,
    step: 1,
    onContinuous: (v) => setSettings((s) => ({ ...s, masterVolume: v })),
  });
  useMidiControllable({
    explicitId: 'master.reverbMix',
    label: 'Reverb Master Mix',
    kind: 'continuous',
    min: 0,
    max: 100,
    step: 1,
    onContinuous: (v) => setSettings((s) => ({ ...s, reverbMix: v })),
  });
  useMidiControllable({
    explicitId: 'master.reverbDecay',
    label: 'Reverb Decay',
    kind: 'continuous',
    min: 0.5,
    max: 6.0,
    step: 0.1,
    onContinuous: (v) => setSettings((s) => ({ ...s, reverbDecay: v })),
  });
  return null;
});

function WorkstationShell() {
  const midiMapping = useMidiMapping();
  const initialSession = React.useMemo(() => loadSavedSession(), []);

  const [piano, setPiano] = useState<PianoModuleState>(() => mergePianoState(initialSession.piano));
  const [synth, setSynth] = useState<SynthModuleState>(() => mergeSynthState(initialSession.synth));
  const [organ, setOrgan] = useState<OrganModuleState>(() => mergeOrganState(initialSession.organ));
  const [strings, setStrings] = useState<StringsModuleState>(() => mergeStringsState(initialSession.strings));
  const [pads, setPads] = useState<ContinuousPadsModuleState>(() => mergePadsState(initialSession.pads));
  const [drums, setDrums] = useState<DrumPadsModuleState>(() => {
    if (!initialSession.drums) return INITIAL_DRUMS_STATE;
    const normalizePads = (sourcePads?: typeof DEFAULT_DRUM_PADS) =>
      DEFAULT_DRUM_PADS.map((defPad) => {
        const savedPad = sourcePads?.find((p) => p.id === defPad.id);
        if (!savedPad) return { ...defPad };
        const cleanTid = sanitizeTimbreId(savedPad.timbreId);
        const isLegacyNative =
          !cleanTid && !savedPad.customFileName && LEGACY_NATIVE_DRUM_NAMES.has(savedPad.name);
        return {
          ...defPad,
          ...savedPad,
          timbreId: cleanTid || undefined,
          name: isLegacyNative ? defPad.name : savedPad.name,
          shortCode: isLegacyNative ? defPad.shortCode : savedPad.shortCode,
          loopTempo: savedPad.loopTempo ?? defPad.loopTempo ?? 120,
        };
      });
    const normalizedPresets = DEFAULT_DRUM_PRESETS.map((defPreset) => {
      const savedPreset = initialSession.drums?.presets?.find((pr) => pr.id === defPreset.id);
      if (!savedPreset) {
        return {
          ...defPreset,
          pads: defPreset.pads.map((p) => ({ ...p })),
        };
      }
      const normPads = normalizePads(savedPreset.pads);
      const isUntouchedLegacyDefault =
        defPreset.id === 0 &&
        savedPreset.isSaved &&
        savedPreset.name === 'Stage Kit 1' &&
        normPads.every((p, i) => {
          const def = DEFAULT_DRUM_PADS[i];
          return (
            !p.timbreId &&
            !p.customFileName &&
            !p.loop &&
            p.level === def.level &&
            p.pitch === def.pitch &&
            p.pan === def.pan &&
            (p.loopTempo ?? 120) === (def.loopTempo ?? 120)
          );
        });
      if (isUntouchedLegacyDefault) {
        return {
          ...defPreset,
          isSaved: false,
          name: 'Preset 1',
          pads: normPads,
        };
      }
      return {
        ...defPreset,
        ...savedPreset,
        pads: normPads,
      };
    });
    const rawActivePresetId = initialSession.drums.activePresetId ?? null;
    const validActivePresetId =
      rawActivePresetId !== null &&
      normalizedPresets.some((pr) => pr.id === rawActivePresetId && pr.isSaved)
        ? rawActivePresetId
        : null;
    return {
      ...INITIAL_DRUMS_STATE,
      ...initialSession.drums,
      activePresetId: validActivePresetId,
      presets: normalizedPresets,
      pads: normalizePads(initialSession.drums.pads),
    };
  });
  const [master, setMaster] = useState<MasterProgramState>(() => {
    if (!initialSession.master) return INITIAL_MASTER_STATE;
    const savedName = initialSession.master.programName;
    const cleanName = LEGACY_FACTORY_PRESET_NAMES.has(savedName) ? INITIAL_MASTER_STATE.programName : savedName;
    return { ...INITIAL_MASTER_STATE, ...initialSession.master, programName: cleanName };
  });
  const [audioSettings, setAudioSettings] = useState<AudioMidiSettings>(() =>
    mergeAudioSettings(initialSession.audioSettings)
  );

  const [timbres, setTimbres] = useState<TimbreItem[]>(() => [...DEFAULT_TIMBRES]);
  const [presets, setPresets] = useState<ProgramPresetSnapshot[]>(() => {
    try {
      const saved = localStorage.getItem(PRESETS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as ProgramPresetSnapshot[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          return FACTORY_PRESETS.map((fp) => {
            const sp = parsed.find((item) => item.bank === fp.bank && item.number === fp.number);
            if (!sp) return fp;
            const nextPiano = mergePianoState(sp.piano);
            const nextSynth = mergeSynthState(sp.synth);
            const nextOrgan = mergeOrganState(sp.organ);
            const nextStrings = mergeStringsState(sp.strings);
            const nextPads = mergePadsState(sp.pads);
            const isCustomOrganTimbre = (id?: string) =>
              Boolean(id && !BUILTIN_ORGAN_TIMBRE_IDS.has(id));
            const hasUserTimbre = Boolean(
              nextPiano.channelA.timbreId ||
                nextPiano.channelB.timbreId ||
                nextSynth.channelA.timbreId ||
                nextSynth.channelB.timbreId ||
                nextSynth.channelC.timbreId ||
                nextSynth.timbreId ||
                isCustomOrganTimbre(nextOrgan.channelA.timbreId) ||
                isCustomOrganTimbre(nextOrgan.channelB.timbreId) ||
                isCustomOrganTimbre(nextOrgan.timbreId) ||
                nextStrings.timbreId ||
                nextPads.timbreId
            );
            if (!hasUserTimbre && LEGACY_FACTORY_PRESET_NAMES.has(sp.name)) {
              return fp;
            }
            return {
              ...fp,
              ...sp,
              name: LEGACY_FACTORY_PRESET_NAMES.has(sp.name) ? fp.name : sp.name,
              piano: nextPiano,
              synth: nextSynth,
              organ: nextOrgan,
              strings: nextStrings,
              pads: nextPads,
            };
          });
        }
      }
    } catch {
      // ignore
    }
    return FACTORY_PRESETS;
  });

  const [splitCaptureTarget, setSplitCaptureTarget] = useState<'start' | 'end' | null>(null);
  const [activeSynthLayer, setActiveSynthLayer] = useState<'A' | 'B' | 'C'>('A');
  const [activeOrganChannel, setActiveOrganChannel] = useState<'A' | 'B'>('A');
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [maximizedModule, setMaximizedModule] = useState<ZoomModuleId | null>(null);

  const handleToggleMaximize = useCallback((id: ZoomModuleId) => {
    setMaximizedModule((prev) => (prev === id ? null : id));
  }, []);

  const handlePrevModule = useCallback(() => {
    setMaximizedModule((current) => {
      if (!current) return 'piano';
      const idx = ZOOM_MODULE_ORDER.indexOf(current);
      const prevIdx = (idx - 1 + ZOOM_MODULE_ORDER.length) % ZOOM_MODULE_ORDER.length;
      return ZOOM_MODULE_ORDER[prevIdx];
    });
  }, []);

  const handleNextModule = useCallback(() => {
    setMaximizedModule((current) => {
      if (!current) return 'piano';
      const idx = ZOOM_MODULE_ORDER.indexOf(current);
      const nextIdx = (idx + 1) % ZOOM_MODULE_ORDER.length;
      return ZOOM_MODULE_ORDER[nextIdx];
    });
  }, []);

  const handleSelectZoomModule = useCallback((id: ZoomModuleId) => {
    setMaximizedModule(id);
  }, []);

  const handleCloseZoom = useCallback(() => {
    setMaximizedModule(null);
  }, []);

  const [folderModal, setFolderModal] = useState<{
    open: boolean;
    folder: TimbreFolderId;
    drumPadId?: number;
  }>({ open: false, folder: 'piano-a' });

  const [timbreListModal, setTimbreListModal] = useState<{
    open: boolean;
    folder: TimbreFolderId;
  }>({ open: false, folder: 'piano-a' });

  const [audioMidiModal, setAudioMidiModal] = useState<{
    open: boolean;
    tab: 'audio' | 'midi' | 'mappings' | 'backup';
  }>({ open: false, tab: 'audio' });
  const [isRecordingWav, setIsRecordingWav] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [setlistModalOpen, setSetlistModalOpen] = useState(false);
  const [setlistStartInStageMode, setSetlistStartInStageMode] = useState(false);
  const [songs, setSongs] = useState<SongPageItem[]>(() => {
    try {
      const raw = localStorage.getItem(SETLIST_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as SongPageItem[];
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore
    }
    return DEFAULT_SETLIST;
  });
  const [activeSongId, setActiveSongId] = useState<string>(() => songs[0]?.id || 'song-1');
  const [showKeybed, setShowKeybed] = useState(true);

  const [midiDevices, setMidiDevices] = useState<MidiDeviceInfo[]>([]);
  const [midiStatus, setMidiStatus] = useState<{ supported: boolean; error?: string }>(() => ({
    supported: audioEngine.isMidiRuntimeSupported(),
  }));
  const [lastMidiMessage, setLastMidiMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastMsg(null);
    }, 2600);
  }, []);

  const handleToggleSplitCapture = useCallback(
    (target: 'start' | 'end') => {
      setSplitCaptureTarget((prev) => {
        const next = prev === target ? null : target;
        if (next) {
          showToast(
            next === 'start'
              ? 'Pressione a tecla INICIAL (DE) no controlador MIDI ou teclado...'
              : 'Pressione a tecla FINAL (ATÉ) no controlador MIDI ou teclado...'
          );
        } else {
          audioEngine.setSplitNoteCapture(null);
        }
        return next;
      });
    },
    [showToast]
  );

  useEffect(() => {
    if (!splitCaptureTarget) {
      audioEngine.setSplitNoteCapture(null);
      return;
    }
    const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const fmt = (m: number) => `${noteNames[m % 12]}${Math.floor(m / 12) - 1}`;
    audioEngine.setSplitNoteCapture((midi) => {
      setMaster((m) => {
        const nextStart = splitCaptureTarget === 'start' ? midi : m.splitStartNote ?? 48;
        const nextEnd = splitCaptureTarget === 'end' ? midi : m.splitEndNote ?? 84;
        return {
          ...m,
          splitEnabled: true,
          splitStartNote: nextStart,
          splitEndNote: nextEnd,
          splitNote: Math.round((nextStart + nextEnd) / 2),
        };
      });
      showToast(
        splitCaptureTarget === 'start'
          ? `Tecla inicial (DE) definida: ${fmt(midi)}`
          : `Tecla final (ATÉ) definida: ${fmt(midi)}`
      );
      setSplitCaptureTarget(null);
    });
    return () => {
      audioEngine.setSplitNoteCapture(null);
    };
  }, [splitCaptureTarget, showToast]);

  useEffect(() => {
    void loadAllUserTimbresMeta().then(async (userItems) => {
      if (userItems.length === 0) return;
      const upgraded = await Promise.all(
        userItems.map(async (item) => {
          const isNord =
            item.format === 'npno' ||
            item.format === 'nsmp' ||
            item.format === 'nsmp3' ||
            item.format === 'nsmp4';
          if (isNord && item.audioStatus === 'metadata-only') {
            const bin = await loadTimbreBinaryFromDB(item.id);
            if (bin) {
              const parsed = await parseTimbreFile(bin, item.format);
              if (parsed.audioStatus === 'ready') {
                const updated: TimbreItem = {
                  ...item,
                  audioStatus: 'ready',
                  metadataNote: parsed.metadataNote,
                  subLabel: parsed.metadataNote,
                };
                void updateUserTimbreMetaInDB(updated);
                return updated;
              }
            }
          }
          return item;
        })
      );
      setTimbres([...DEFAULT_TIMBRES, ...upgraded]);
    });
  }, []);

  const refreshMidi = useCallback(async () => {
    const res = await audioEngine.initWebMidi();
    setMidiStatus({ supported: res.supported, error: res.error });
    setMidiDevices(res.devices);
    if (!res.supported && res.error) {
      showToast(res.error);
    } else if (res.devices.length > 0) {
      showToast(`${res.devices.length} controlador(es) MIDI conectado(s)`);
    } else {
      showToast('Nenhum controlador MIDI conectado no momento.');
    }
  }, [showToast]);

  useEffect(() => {
    void audioEngine.initWebMidi().then((res) => {
      setMidiStatus({ supported: res.supported, error: res.error });
      if (res.supported) setMidiDevices(res.devices);
    });
    const unsub = audioEngine.onMidiDevicesChange(setMidiDevices);
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!audioMidiModal.open) return;
    const unsub = audioEngine.onMidiActivity(setLastMidiMessage);
    return () => {
      unsub();
    };
  }, [audioMidiModal.open]);

  useEffect(() => {
    void audioEngine.warmUpDesktopAudio();
    const handleUnlock = () => {
      audioEngine.unlockOnUserGesture();
    };
    window.addEventListener('pointerdown', handleUnlock, { capture: true, passive: true });
    window.addEventListener('keydown', handleUnlock, { capture: true, passive: true });
    const unsubRotary = audioEngine.onOrganRotaryChange((speed) => {
      setOrgan((prev) => (prev.rotarySpeed === speed ? prev : { ...prev, rotarySpeed: speed }));
    });
    return () => {
      window.removeEventListener('pointerdown', handleUnlock, { capture: true });
      window.removeEventListener('keydown', handleUnlock, { capture: true });
      unsubRotary();
    };
  }, []);

  useEffect(() => {
    if (!isRecordingWav) {
      setRecordingSec(0);
      return;
    }
    const id = window.setInterval(() => {
      setRecordingSec(Math.floor(audioEngine.getMasterRecordingDurationSec()));
    }, 250);
    return () => window.clearInterval(id);
  }, [isRecordingWav]);

  const handleToggleMasterRecord = useCallback(async () => {
    if (isRecordingWav) {
      const wavBlob = audioEngine.stopMasterRecording();
      setIsRecordingWav(false);
      setRecordingSec(0);
      if (!wavBlob) {
        showToast('Nenhum áudio gravado.');
        return;
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const url = URL.createObjectURL(wavBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `workestra-take-${stamp}.wav`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Áudio Master WAV exportado com sucesso!');
      return;
    }
    const res = await audioEngine.startMasterRecording();
    if (!res.ok) {
      showToast(res.error || 'Não foi possível iniciar a gravação WAV.');
      return;
    }
    setIsRecordingWav(true);
    setRecordingSec(0);
    showToast('Gravando saída Master (WAV Stereo 16-bit)...');
  }, [isRecordingWav, showToast]);

  const saveTimerRef = useRef<number | null>(null);
  const idleSaveHandleRef = useRef<number | null>(null);
  const latestSessionRef = useRef<SavedSessionState>({});
  latestSessionRef.current = {
    piano,
    synth,
    organ,
    strings,
    pads,
    drums,
    master,
    audioSettings,
  };

  useEffect(() => {
    audioEngine.syncState({
      piano,
      synth,
      organ,
      strings,
      pads,
      drums,
      master,
      settings: audioSettings,
      timbres,
    });
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    if (idleSaveHandleRef.current !== null && 'cancelIdleCallback' in window) {
      window.cancelIdleCallback(idleSaveHandleRef.current);
      idleSaveHandleRef.current = null;
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      const persist = () => {
        idleSaveHandleRef.current = null;
        try {
          const snap = latestSessionRef.current;
          const payload: SavedSessionState = {
            piano: snap.piano,
            synth: snap.synth,
            organ: snap.organ,
            strings: snap.strings,
            pads: snap.pads ? { ...snap.pads, isPlaying: false } : undefined,
            drums: snap.drums,
            master: snap.master,
            audioSettings: snap.audioSettings,
          };
          localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload));
        } catch {
          // ignore storage quota errors
        }
      };
      if ('requestIdleCallback' in window) {
        idleSaveHandleRef.current = window.requestIdleCallback(persist, { timeout: 1200 });
      } else {
        persist();
      }
    }, 900);
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      if (idleSaveHandleRef.current !== null && 'cancelIdleCallback' in window) {
        window.cancelIdleCallback(idleSaveHandleRef.current);
        idleSaveHandleRef.current = null;
      }
    };
  }, [piano, synth, organ, strings, pads, drums, master, audioSettings, timbres]);

  const localKeyboardEnabledRef = useRef(audioSettings.localKeyboardEnabled);
  const drumsPadsRef = useRef(drums.pads);
  const splitCaptureTargetRef = useRef(splitCaptureTarget);
  const midiLearnActiveRef = useRef(midiMapping.midiLearnActive);
  const setMidiLearnActiveRef = useRef(midiMapping.setMidiLearnActive);

  localKeyboardEnabledRef.current = audioSettings.localKeyboardEnabled;
  drumsPadsRef.current = drums.pads;
  splitCaptureTargetRef.current = splitCaptureTarget;
  midiLearnActiveRef.current = midiMapping.midiLearnActive;
  setMidiLearnActiveRef.current = midiMapping.setMidiLearnActive;

  useEffect(() => {
    const heldKeys = new Set<string>();

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.repeat) return;

      if (e.code === 'Escape') {
        if (midiLearnActiveRef.current) {
          setMidiLearnActiveRef.current(false);
          return;
        }
        if (splitCaptureTargetRef.current) {
          setSplitCaptureTarget(null);
          return;
        }
      }

      if (e.code === 'Space') {
        e.preventDefault();
        audioEngine.setSustain(true);
        return;
      }

      if (!localKeyboardEnabledRef.current) return;

      const k = e.key.toLowerCase();

      if (e.shiftKey) {
        const pad = drumsPadsRef.current.find((p) => p.keyBind.toLowerCase() === k);
        if (pad) {
          e.preventDefault();
          void audioEngine.triggerDrumPad(pad.id, 0.92);
          return;
        }
      }

      const midi = QWERTY_NOTE_MAP[k];
      if (midi !== undefined && !heldKeys.has(k)) {
        heldKeys.add(k);
        void audioEngine.noteOn(midi, 0.82);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        audioEngine.setSustain(false);
        return;
      }
      const k = e.key.toLowerCase();
      const midi = QWERTY_NOTE_MAP[k];
      if (midi !== undefined && heldKeys.has(k)) {
        heldKeys.delete(k);
        audioEngine.noteOff(midi);
      }
    };

    const onBlur = () => {
      for (const k of heldKeys) {
        const midi = QWERTY_NOTE_MAP[k];
        if (midi !== undefined) audioEngine.noteOff(midi);
      }
      heldKeys.clear();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      onBlur();
    };
  }, []);

  const handleOpenFolderBrowser = useCallback((folderId: TimbreFolderId, drumPadId?: number) => {
    setFolderModal({ open: true, folder: folderId, drumPadId });
  }, []);

  const handleOpenTimbreList = useCallback((folderId: TimbreFolderId) => {
    setTimbreListModal({ open: true, folder: folderId });
  }, []);

  const handleOpenAudioMidiTab = useCallback((tab: 'audio' | 'midi') => {
    setAudioMidiModal({ open: true, tab });
  }, []);

  const handleToggleSustain = useCallback(() => {
    audioEngine.toggleSustain();
  }, []);

  const drumsSelectedPadIdRef = useRef(drums.selectedPadId);
  drumsSelectedPadIdRef.current = drums.selectedPadId;

  const activeSynthLayerRef = useRef(activeSynthLayer);
  activeSynthLayerRef.current = activeSynthLayer;

  const activeOrganChannelRef = useRef(activeOrganChannel);
  activeOrganChannelRef.current = activeOrganChannel;

  const handleSelectTimbre = useCallback(
    (folderId: TimbreFolderId, item: TimbreItem, drumPadId?: number) => {
      if (folderId === 'piano-a') {
        setPiano((p) => ({ ...p, channelA: { ...p.channelA, timbreId: item.id, enabled: true } }));
      } else if (folderId === 'piano-b') {
        setPiano((p) => ({ ...p, channelB: { ...p.channelB, timbreId: item.id, enabled: true } }));
      } else if (folderId === 'strings') {
        setStrings((s) => ({
          ...s,
          timbreId: item.id,
          on: true,
        }));
      } else if (folderId === 'synth') {
        const targetLayer = activeSynthLayerRef.current;
        const chKey =
          targetLayer === 'A' ? 'channelA' : targetLayer === 'B' ? 'channelB' : 'channelC';
        setSynth((s) => ({
          ...s,
          on: true,
          timbreId: targetLayer === 'A' || !s.timbreId ? item.id : s.timbreId,
          mode: targetLayer === 'A' ? 'SAMPLES' : s.mode,
          waveform: targetLayer === 'A' ? 'Sample' : s.waveform,
          waveformCategory: targetLayer === 'A' ? 'SMPL' : s.waveformCategory,
          [chKey]: {
            ...s[chKey],
            enabled: true,
            timbreId: item.id,
            mode: 'SAMPLES',
            waveform: 'Sample',
            waveformCategory: 'SMPL',
          },
        }));
      } else if (folderId === 'organ') {
        const targetCh = activeOrganChannelRef.current;
        const chKey = targetCh === 'A' ? 'channelA' : 'channelB';
        const nativeModel =
          item.format === 'builtin' && item.builtinEngineKey
            ? (item.builtinEngineKey as OrganModuleState['model'])
            : undefined;
        setOrgan((o) => ({
          ...o,
          on: true,
          ...(targetCh === 'A'
            ? {
                timbreId: item.id,
                ...(nativeModel ? { model: nativeModel } : {}),
              }
            : {}),
          [chKey]: {
            ...o[chKey],
            enabled: true,
            timbreId: item.id,
            ...(nativeModel ? { model: nativeModel } : {}),
          },
        }));
      } else if (folderId === 'pads') {
        setPads((p) => ({
          ...p,
          timbreId: item.id,
          character: 'CUSTOM .WAV',
        }));
      } else if (folderId === 'drums') {
        const targetId = drumPadId ?? drumsSelectedPadIdRef.current;
        const cleanPadName = (item.name || item.fileName || '')
          .replace(/\.[^/.]+$/, '')
          .trim();
        setDrums((d) => ({
          ...d,
          pads: d.pads.map((pad) =>
            pad.id === targetId
              ? {
                  ...pad,
                  timbreId: item.id,
                  customFileName: item.fileName || item.name,
                  name: cleanPadName || pad.name,
                }
              : pad
          ),
        }));
      }
      void audioEngine.preloadTimbreBinary(item);
      if (item.audioStatus === 'error') {
        showToast(`${item.name} (.${item.format}): falha ao decodificar o arquivo.`);
      } else if (folderId === 'synth') {
        showToast(`Synth Camada ${activeSynthLayerRef.current}: ${item.name}`);
      } else if (folderId === 'organ') {
        showToast(`Organ Canal ${activeOrganChannelRef.current}: ${item.name}`);
      } else {
        showToast(`Timbre selecionado: ${item.name}`);
      }
    },
    [showToast]
  );

  const handleSelectSf2Preset = useCallback(
    (timbreId: string, presetIndex: number) => {
      setTimbres((prev) =>
        prev.map((t) => {
          if (t.id !== timbreId) return t;
          const updated = { ...t, selectedSf2PresetIndex: presetIndex };
          if (t.isUserImported) void updateUserTimbreMetaInDB(updated);
          const presetName = t.sf2Presets?.[presetIndex] || `Preset ${presetIndex + 1}`;
          showToast(`Preset SoundFont: ${presetName}`);
          return updated;
        })
      );
    },
    [showToast]
  );

  const handleDeleteTimbre = useCallback(
    (id: string) => {
      void deleteUserTimbreFromDB(id);
      audioEngine.unloadTimbre(id);
      setTimbres((prev) => prev.filter((t) => t.id !== id));
      showToast('Timbre removido da pasta.');
    },
    [showToast]
  );

  const handleLoadPreset = useCallback(
    (preset: ProgramPresetSnapshot) => {
      setPiano(mergePianoState(preset.piano));
      setSynth(mergeSynthState(preset.synth));
      setOrgan(mergeOrganState(preset.organ));
      setStrings({ ...INITIAL_STRINGS_STATE, ...preset.strings });
      setPads({ ...INITIAL_PADS_STATE, ...preset.pads, isPlaying: false });
      setMaster((m) => ({
        ...m,
        programBank: preset.bank,
        programNumber: preset.number,
        programName: preset.name,
      }));
      showToast(`Programa ${preset.bank}:${String(preset.number).padStart(2, '0')} — ${preset.name}`);
    },
    [showToast]
  );

  const savePresetCtxRef = useRef({ presets, master, piano, synth, organ, strings, pads });
  savePresetCtxRef.current = { presets, master, piano, synth, organ, strings, pads };

  const handleSavePreset = useCallback(
    (targetPreset?: ProgramPresetSnapshot) => {
      const snap = savePresetCtxRef.current;
      const targetBank = targetPreset ? targetPreset.bank : snap.master.programBank;
      const targetNumber = targetPreset ? targetPreset.number : snap.master.programNumber;
      const cleanName =
        snap.master.programName.trim() || targetPreset?.name || `Preset ${targetNumber}`;

      const activeSong = songsRef.current.find((s) => s.id === activeSongId);
      const presetPadKey = activeSong?.syncPadKey
        ? toPadChromaticKey(activeSong.key)
        : snap.pads.selectedKey;
      const snapshotPads = { ...snap.pads, selectedKey: presetPadKey };

      const updated = snap.presets.map((p) =>
        targetPreset
          ? p.id === targetPreset.id
            ? { ...p, name: cleanName, piano: snap.piano, synth: snap.synth, organ: snap.organ, strings: snap.strings, pads: snapshotPads }
            : p
          : p.bank === targetBank && p.number === targetNumber
          ? { ...p, name: cleanName, piano: snap.piano, synth: snap.synth, organ: snap.organ, strings: snap.strings, pads: snapshotPads }
          : p
      );
      setPresets(updated);
      setMaster((m) => ({
        ...m,
        programBank: targetBank,
        programNumber: targetNumber,
        programName: cleanName,
      }));
      try {
        localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(updated));
      } catch {
        // ignore
      }
      showToast(`Preset ${cleanName} salvo com Tom do Pad (${presetPadKey})!`);
    },
    [activeSongId, showToast]
  );

  useEffect(() => {
    try {
      localStorage.setItem(SETLIST_STORAGE_KEY, JSON.stringify(songs));
    } catch {
      // ignore
    }
  }, [songs]);

  const songsRef = useRef(songs);
  songsRef.current = songs;
  const presetsRef = useRef(presets);
  presetsRef.current = presets;

  const applyLinkedPresetForSong = useCallback(
    (song: SongPageItem, linkedPreset: ProgramPresetSnapshot | undefined) => {
      const targetPadKey = toPadChromaticKey(song.key);
      if (linkedPreset) {
        setPiano(mergePianoState(linkedPreset.piano));
        setSynth(mergeSynthState(linkedPreset.synth));
        setOrgan(mergeOrganState(linkedPreset.organ));
        setStrings({ ...INITIAL_STRINGS_STATE, ...linkedPreset.strings });
        setPads((prevPads) => ({
          ...INITIAL_PADS_STATE,
          ...linkedPreset.pads,
          selectedKey: song.syncPadKey ? targetPadKey : linkedPreset.pads.selectedKey,
          isPlaying: prevPads.isPlaying,
        }));
        setMaster((m) => ({
          ...m,
          programBank: linkedPreset.bank,
          programNumber: linkedPreset.number,
          programName: linkedPreset.name,
          masterClockBpm: song.syncBpm ? song.bpm : m.masterClockBpm,
        }));
      } else {
        if (song.syncPadKey) {
          setPads((p) => ({ ...p, selectedKey: targetPadKey }));
        }
        if (song.syncBpm) {
          setMaster((m) => ({ ...m, masterClockBpm: song.bpm }));
        }
      }
    },
    []
  );

  const handleSelectSong = useCallback(
    (song: SongPageItem) => {
      setActiveSongId(song.id);
      const linkedPreset = presets.find((p) => p.id === song.presetId);
      applyLinkedPresetForSong(song, linkedPreset);
    },
    [presets, applyLinkedPresetForSong]
  );

  const handleStepSong = useCallback(
    (dir: -1 | 1) => {
      if (songs.length === 0) return;
      const idx = Math.max(0, songs.findIndex((s) => s.id === activeSongId));
      const next = songs[(idx + dir + songs.length) % songs.length];
      if (next) handleSelectSong(next);
    },
    [songs, activeSongId, handleSelectSong]
  );

  const handleAddSong = useCallback(() => {
    const num = songs.length + 1;
    const newSong: SongPageItem = {
      id: `song-${Date.now()}`,
      title: `Música ${String(num).padStart(2, '0')}`,
      artist: '',
      key: pads.selectedKey || 'C',
      bpm: master.masterClockBpm || 120,
      presetId:
        presets.find(
          (p) => p.bank === master.programBank && p.number === master.programNumber
        )?.id ||
        presets[0]?.id ||
        'preset-a1',
      syncPadKey: true,
      syncBpm: true,
      cifra: '[Intro]\n\n[Verso]\n\n[Refrão]\n',
    };
    setSongs((prev) => [...prev, newSong]);
    setActiveSongId(newSong.id);
  }, [songs.length, pads.selectedKey, master, presets]);

  const handleUpdateSong = useCallback(
    (id: string, patch: Partial<SongPageItem>) => {
      const current = songsRef.current.find((s) => s.id === id);
      const updatedSong = current ? { ...current, ...patch } : null;

      setSongs((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));

      if (!updatedSong) return;

      // Sync Continuous Pad key inside the linked Program Preset whenever key/presetId/syncPadKey changes
      if (
        updatedSong.syncPadKey &&
        updatedSong.presetId &&
        (patch.presetId !== undefined || patch.key !== undefined || patch.syncPadKey !== undefined)
      ) {
        const targetPadKey = toPadChromaticKey(updatedSong.key);
        setPresets((prevPresets) => {
          let changed = false;
          const next = prevPresets.map((p) => {
            if (p.id === updatedSong.presetId && p.pads.selectedKey !== targetPadKey) {
              changed = true;
              return { ...p, pads: { ...p.pads, selectedKey: targetPadKey } };
            }
            return p;
          });
          if (changed) {
            try {
              localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(next));
            } catch {
              // ignore
            }
            return next;
          }
          return prevPresets;
        });
      }

      if (id !== activeSongId) return;

      if (patch.presetId !== undefined) {
        const linkedPreset = presetsRef.current.find((p) => p.id === updatedSong.presetId);
        applyLinkedPresetForSong(updatedSong, linkedPreset);
        return;
      }

      if ((patch.key !== undefined || patch.syncPadKey !== undefined) && updatedSong.syncPadKey) {
        const targetPadKey = toPadChromaticKey(updatedSong.key);
        setPads((p) => ({ ...p, selectedKey: targetPadKey }));
      }
      if ((patch.bpm !== undefined || patch.syncBpm !== undefined) && updatedSong.syncBpm) {
        setMaster((m) => ({ ...m, masterClockBpm: updatedSong.bpm }));
      }
    },
    [activeSongId, applyLinkedPresetForSong]
  );

  const handleMoveSong = useCallback((id: string, dir: -1 | 1) => {
    setSongs((prev) => {
      const idx = prev.findIndex((s) => s.id === id);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
  }, []);

  const currentPreset = useMemo(
    () =>
      presets.find(
        (p) => p.bank === master.programBank && p.number === master.programNumber
      ) || presets[0],
    [presets, master.programBank, master.programNumber]
  );

  const linkedSongForCurrentPreset = useMemo(() => {
    if (!currentPreset) return undefined;
    const activeMatch = songs.find(
      (s) => s.id === activeSongId && s.presetId === currentPreset.id
    );
    if (activeMatch) return activeMatch;
    return songs.find((s) => s.presetId === currentPreset.id);
  }, [songs, activeSongId, currentPreset]);

  const handleOpenPresetStageCifra = useCallback(() => {
    if (linkedSongForCurrentPreset) {
      setActiveSongId(linkedSongForCurrentPreset.id);
      setSetlistStartInStageMode(true);
      setSetlistModalOpen(true);
      return;
    }
    const presetLabel = currentPreset
      ? `${currentPreset.bank}:${String(currentPreset.number).padStart(2, '0')} (${currentPreset.name})`
      : `${master.programBank}:${String(master.programNumber).padStart(2, '0')}`;
    showToast(
      `Nenhuma cifra vinculada ao preset ${presetLabel}. Vincule uma música no Setlist!`
    );
    setSetlistStartInStageMode(false);
    setSetlistModalOpen(true);
  }, [linkedSongForCurrentPreset, currentPreset, master.programBank, master.programNumber, showToast]);

  const handleDeleteSong = useCallback(
    (id: string) => {
      setSongs((prev) => {
        if (prev.length <= 1) return prev;
        const filtered = prev.filter((s) => s.id !== id);
        if (activeSongId === id && filtered[0]) {
          setActiveSongId(filtered[0].id);
        }
        return filtered;
      });
    },
    [activeSongId]
  );

  const activeTimbreIds = useMemo<Record<TimbreFolderId, string>>(() => {
    const synthLayerKey =
      activeSynthLayer === 'A' ? 'channelA' : activeSynthLayer === 'B' ? 'channelB' : 'channelC';
    const organChKey = activeOrganChannel === 'A' ? 'channelA' : 'channelB';
    return {
      'piano-a': piano.channelA.timbreId,
      'piano-b': piano.channelB.timbreId,
      strings: strings.timbreId,
      synth: synth[synthLayerKey].timbreId ?? synth.timbreId,
      organ: organ[organChKey].timbreId ?? organ.timbreId,
      pads: pads.timbreId,
      drums: drums.pads.find((p) => p.id === drums.selectedPadId)?.timbreId || '',
    };
  }, [
    piano.channelA.timbreId,
    piano.channelB.timbreId,
    strings.timbreId,
    synth,
    activeSynthLayer,
    organ.channelA.timbreId,
    organ.channelB.timbreId,
    organ.timbreId,
    activeOrganChannel,
    pads.timbreId,
    drums.pads,
    drums.selectedPadId,
  ]);

  const handleExportSetupBackup = useCallback(() => {
    const bundle = createWorkestraBackupBundle({
      presets,
      songs,
      activeSongId,
      session: {
        piano,
        synth,
        organ,
        strings,
        pads: { ...pads, isPlaying: false },
        drums,
        master,
        audioSettings,
      },
      midiMappings: midiMapping.mappings,
    });
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: 'application/json',
    });
    const dateStamp = new Date().toISOString().slice(0, 10);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `workestra-setup-${dateStamp}.workestra.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Setup completo (.workestra.json) exportado!');
  }, [presets, songs, activeSongId, piano, synth, organ, strings, pads, drums, master, audioSettings, midiMapping.mappings, showToast]);

  const handleImportSetupBackup = useCallback(
    async (file: File): Promise<{ ok: boolean; message: string }> => {
      try {
        const text = await file.text();
        const bundle = parseWorkestraBackupBundle(text);

        if (bundle.presets.length > 0) {
          const restoredPresets = FACTORY_PRESETS.map((fp) => {
            const sp = bundle.presets.find((item) => item.bank === fp.bank && item.number === fp.number);
            if (!sp) return fp;
            return {
              ...fp,
              ...sp,
              piano: mergePianoState(sp.piano),
              synth: mergeSynthState(sp.synth),
              organ: mergeOrganState(sp.organ),
              strings: mergeStringsState(sp.strings),
              pads: mergePadsState(sp.pads),
            };
          });
          setPresets(restoredPresets);
          try {
            localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(restoredPresets));
          } catch {
            // ignore
          }
        }

        if (bundle.songs.length > 0) {
          setSongs(bundle.songs);
          const nextActiveId =
            bundle.activeSongId && bundle.songs.some((s) => s.id === bundle.activeSongId)
              ? bundle.activeSongId
              : bundle.songs[0].id;
          setActiveSongId(nextActiveId);
          try {
            localStorage.setItem(SETLIST_STORAGE_KEY, JSON.stringify(bundle.songs));
          } catch {
            // ignore
          }
        }

        const sess = bundle.session;
        if (sess.piano) setPiano(mergePianoState(sess.piano));
        if (sess.synth) setSynth(mergeSynthState(sess.synth));
        if (sess.organ) setOrgan(mergeOrganState(sess.organ));
        if (sess.strings) setStrings(mergeStringsState(sess.strings));
        if (sess.pads) setPads(mergePadsState(sess.pads));
        if (sess.drums) setDrums({ ...INITIAL_DRUMS_STATE, ...sess.drums });
        if (sess.master) setMaster({ ...INITIAL_MASTER_STATE, ...sess.master });
        if (sess.audioSettings) setAudioSettings(mergeAudioSettings(sess.audioSettings));

        midiMapping.importMappings(bundle.midiMappings);
        showToast('Setup completo restaurado com sucesso!');
        return {
          ok: true,
          message: `Setup restaurado: ${bundle.presets.length} presets, ${bundle.songs.length} músicas no setlist e ${Object.keys(bundle.midiMappings).length} mapeamentos MIDI.`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Falha ao importar arquivo de setup.';
        return { ok: false, message: msg };
      }
    },
    [midiMapping, showToast]
  );

  const mappedCount = Object.keys(midiMapping.mappings).length;
  const recMins = String(Math.floor(recordingSec / 60)).padStart(2, '0');
  const recSecs = String(recordingSec % 60).padStart(2, '0');

  return (
    <div className="min-h-screen lg:h-[100dvh] lg:overflow-hidden flex flex-col bg-[#111419] text-slate-100">
      {/* Top Bar */}
      <header className="shrink-0 z-30 bg-gradient-to-b from-[#1a1f29] to-[#13171f] border-b border-black/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] px-3 lg:px-4 h-10 flex items-center justify-between gap-3 lg:gap-5">
        <div className="flex-1 min-w-0 flex items-center gap-4">
          <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-0 select-none">
            <span className="w-1.5 h-5 rounded-xs bg-gradient-to-b from-[#c93b47] via-[#96232b] to-[#68101a] shadow-[0_0_10px_rgba(150,35,43,0.55)] shrink-0" />
            <h1 className="font-display flex items-baseline gap-2.5 sm:gap-3.5 uppercase whitespace-nowrap truncate">
              <span className="font-extrabold text-sm sm:text-lg lg:text-[21px] tracking-[0.18em] sm:tracking-[0.24em] lg:tracking-[0.28em] text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                Workestra
              </span>
              <span className="hidden sm:inline-block w-px h-3.5 bg-white/20 self-center" />
              <span className="font-semibold text-xs sm:text-sm lg:text-[16px] tracking-[0.2em] sm:tracking-[0.28em] lg:tracking-[0.34em] text-[#cf3a47] drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                Stage Pianos
              </span>
            </h1>
          </div>
          <div className="hidden md:block flex-1 h-px bg-gradient-to-r from-[#96232b]/70 via-slate-600/35 to-transparent" />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleToggleMasterRecord()}
            title={
              isRecordingWav
                ? 'Parar gravação e baixar arquivo .WAV Master Stereo'
                : 'Gravar saída Master direto em .WAV Stereo 16-bit (sem microfone)'
            }
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-mono font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              isRecordingWav
                ? 'bg-red-600 text-white border-red-400 shadow-[0_0_12px_rgba(220,38,38,0.55)]'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-red-300'
            }`}
          >
            {isRecordingWav ? (
              <>
                <Square className="w-3 h-3 fill-white" />
                <span className="tabular-nums">STOP {recMins}:{recSecs}</span>
              </>
            ) : (
              <>
                <span className="w-2 h-2 rounded-full bg-red-500" />
                <span>REC</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => midiMapping.setMidiLearnActive(!midiMapping.midiLearnActive)}
            title="Clique para mapear qualquer botão, knob, fader ou pad ao seu controlador MIDI"
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              midiMapping.midiLearnActive
                ? 'bg-amber-400 text-slate-950 border-amber-300 shadow-[0_0_12px_rgba(251,191,36,0.45)]'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-amber-300'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            <span>
              {midiMapping.midiLearnActive
                ? 'MIDI Learn: ATIVO'
                : `MIDI Learn${mappedCount > 0 ? ` (${mappedCount})` : ''}`}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowKeybed((v) => !v)}
            title={showKeybed ? 'Ocultar Teclado' : 'Mostrar Teclado'}
            aria-label={showKeybed ? 'Ocultar Teclado' : 'Mostrar Teclado'}
            aria-pressed={showKeybed}
            className={`group relative flex items-center justify-center px-2 py-1 rounded-md border cursor-pointer transition-all shrink-0 ${
              showKeybed
                ? 'bg-slate-800 hover:bg-slate-700 border-sky-400/60 shadow-[0_0_10px_rgba(56,189,248,0.18)]'
                : 'bg-slate-900/90 hover:bg-slate-800 border-slate-700/90 opacity-75 hover:opacity-100'
            }`}
          >
            <svg
              width="26"
              height="18"
              viewBox="0 0 26 18"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className="shrink-0"
            >
              <rect
                x="0.5"
                y="0.5"
                width="25"
                height="17"
                rx="2.5"
                fill="#090c10"
                stroke={showKeybed ? '#64748b' : '#334155'}
                strokeWidth="1"
              />
              <rect x="2" y="2" width="6.6" height="14" rx="1" fill={showKeybed ? '#f8fafc' : '#94a3b8'} />
              <rect x="9.7" y="2" width="6.6" height="14" rx="1" fill={showKeybed ? '#f8fafc' : '#94a3b8'} />
              <rect x="17.4" y="2" width="6.6" height="14" rx="1" fill={showKeybed ? '#f8fafc' : '#94a3b8'} />
              <rect x="2" y="2" width="22" height="1.4" fill="rgba(0,0,0,0.22)" />
              <rect
                x="6.65"
                y="2"
                width="4.4"
                height="8.8"
                rx="0.7"
                fill="#262930"
                stroke="#090b0f"
                strokeWidth="0.75"
              />
              <rect x="7.15" y="9.1" width="3.4" height="1.3" rx="0.3" fill="#0d0f14" />
              <rect
                x="14.95"
                y="2"
                width="4.4"
                height="8.8"
                rx="0.7"
                fill="#262930"
                stroke="#090b0f"
                strokeWidth="0.75"
              />
              <rect x="15.45" y="9.1" width="3.4" height="1.3" rx="0.3" fill="#0d0f14" />
            </svg>
            <span
              className={`ml-1.5 w-1.5 h-1.5 rounded-full transition-colors ${
                showKeybed ? 'bg-sky-400 shadow-[0_0_6px_#38bdf8]' : 'bg-slate-600'
              }`}
            />
          </button>

          <button
            type="button"
            onClick={() => {
              setSetlistStartInStageMode(false);
              setSetlistModalOpen(true);
            }}
            title="Setlist & Cifras de Palco (troque músicas com sincronia de preset, tom e BPM)"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-medium text-emerald-300 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <ListMusic className="w-3.5 h-3.5 text-emerald-400" />
            <span>Setlist</span>
          </button>

          <button
            type="button"
            onClick={() => handleOpenFolderBrowser('piano-a')}
            className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-medium text-slate-200 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
            <span>Pastas</span>
          </button>

          <button
            type="button"
            onClick={() => setAudioMidiModal({ open: true, tab: 'audio' })}
            className="flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#96232b] hover:bg-[#ad2b35] border border-[#c94a55]/45 text-white text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Áudio / MIDI</span>
          </button>
        </div>
      </header>

      {/* MIDI Learn Active Bar */}
      {midiMapping.midiLearnActive && (
        <div className="shrink-0 bg-amber-400/15 border-b border-amber-400/40 px-4 py-1.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[11px]">
            <Radio className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            {midiMapping.armedControl ? (
              <span className="text-amber-100">
                Aguardando sinal do controlador MIDI para:{' '}
                <strong className="font-mono text-amber-300">{midiMapping.armedControl.label}</strong>{' '}
                — mexa um knob, fader ou pressione um botão no seu controlador.
              </span>
            ) : (
              <span className="text-amber-100">
                <strong>Modo MIDI Learn ativo:</strong> clique em qualquer botão, knob, fader, drawbar ou pad abaixo (ou clique com o botão direito a qualquer momento) para vincular ao seu controlador MIDI.
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {midiMapping.armedControl && midiMapping.mappings[midiMapping.armedControl.controlId] && (
              <button
                type="button"
                onClick={() => {
                  midiMapping.removeMapping(midiMapping.armedControl!.controlId);
                  midiMapping.cancelArm();
                }}
                className="px-2 py-0.5 rounded bg-red-700 hover:bg-red-600 text-white text-[10px] font-semibold cursor-pointer"
              >
                Remover Vínculo
              </button>
            )}
            {midiMapping.armedControl && (
              <button
                type="button"
                onClick={midiMapping.cancelArm}
                className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] cursor-pointer"
              >
                Cancelar
              </button>
            )}
            <button
              type="button"
              onClick={() => setAudioMidiModal({ open: true, tab: 'mappings' })}
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-sky-300 text-[10px] font-mono cursor-pointer"
            >
              Tabela ({mappedCount})
            </button>
            <button
              type="button"
              onClick={() => midiMapping.setMidiLearnActive(false)}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-amber-400 text-slate-950 text-[10px] font-bold cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>Concluir</span>
            </button>
          </div>
        </div>
      )}

      {/* Toast Feedback (oculta durante Setlist para nunca cobrir os botões Anterior/Próxima/Fechar) */}
      {!setlistModalOpen && <ToastOverlay toastMsg={toastMsg} />}

      {/* Main Single-Screen Workstation Rack */}
      <main className="flex-1 min-h-0 lg:overflow-y-auto w-full max-w-[1760px] mx-auto p-1 flex flex-col min-w-0">
        <div className="shrink-0 w-full min-w-0 lg:h-[calc(100dvh-156px)] xl:h-[calc(100dvh-166px)] lg:min-h-[696px] grid grid-cols-1 lg:grid-rows-[repeat(2,minmax(0,1fr))] gap-1">
            {/* Row 1: Organ | Piano & 5-Line OLED Display | Synth */}
            <div className="min-w-0 min-h-0 h-full lg:overflow-hidden grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_minmax(0,1.3fr)] gap-1">
              <ModuleZoomSlot
                moduleId="organ"
                maximizedModule={maximizedModule}
                onToggleMaximize={handleToggleMaximize}
                title="Duplo clique para ampliar módulo Organ"
              >
                <MidiSectionProvider prefix="organ">
                  <MemoOrganModule
                    organ={organ}
                    setOrgan={setOrgan}
                    timbres={timbres}
                    activeChannel={activeOrganChannel}
                    onSelectChannel={setActiveOrganChannel}
                    onOpenFolderBrowser={handleOpenFolderBrowser}
                  />
                </MidiSectionProvider>
              </ModuleZoomSlot>

              <ModuleZoomSlot
                moduleId="piano"
                maximizedModule={maximizedModule}
                onToggleMaximize={handleToggleMaximize}
                title="Duplo clique para ampliar módulo Piano"
              >
                <MidiSectionProvider prefix="piano">
                  <MemoPianoProgramModule
                    piano={piano}
                    setPiano={setPiano}
                    master={master}
                    setMaster={setMaster}
                    strings={strings}
                    synth={synth}
                    organ={organ}
                    timbres={timbres}
                    presets={presets}
                    onLoadPreset={handleLoadPreset}
                    onSavePreset={handleSavePreset}
                    onOpenTimbreList={handleOpenTimbreList}
                    onOpenAudioMidi={handleOpenAudioMidiTab}
                    splitCaptureTarget={splitCaptureTarget}
                    onToggleSplitCapture={handleToggleSplitCapture}
                    linkedSongTitle={linkedSongForCurrentPreset?.title}
                    onOpenPresetStageCifra={handleOpenPresetStageCifra}
                  />
                </MidiSectionProvider>
              </ModuleZoomSlot>

              <ModuleZoomSlot
                moduleId="synth"
                maximizedModule={maximizedModule}
                onToggleMaximize={handleToggleMaximize}
                title="Duplo clique para ampliar módulo Synth"
              >
                <MidiSectionProvider prefix="synth">
                  <MemoSynthModule
                    synth={synth}
                    setSynth={setSynth}
                    timbres={timbres}
                    activeLayer={activeSynthLayer}
                    onSelectLayer={setActiveSynthLayer}
                    onOpenFolderBrowser={handleOpenFolderBrowser}
                  />
                </MidiSectionProvider>
              </ModuleZoomSlot>
            </div>

            {/* Row 2: Strings | Continuous Pads | Drum Pads */}
            <div className="min-w-0 min-h-0 h-full lg:overflow-hidden grid grid-cols-1 lg:grid-cols-[repeat(3,minmax(0,1fr))] gap-1">
              <ModuleZoomSlot
                moduleId="strings"
                maximizedModule={maximizedModule}
                onToggleMaximize={handleToggleMaximize}
                title="Duplo clique para ampliar módulo Strings"
              >
                <MidiSectionProvider prefix="strings">
                  <MemoStringsModule
                    strings={strings}
                    setStrings={setStrings}
                    timbres={timbres}
                    onOpenFolderBrowser={handleOpenFolderBrowser}
                  />
                </MidiSectionProvider>
              </ModuleZoomSlot>

              <ModuleZoomSlot
                moduleId="pads"
                maximizedModule={maximizedModule}
                onToggleMaximize={handleToggleMaximize}
                title="Duplo clique para ampliar módulo Pads"
              >
                <MidiSectionProvider prefix="pads">
                  <MemoContinuousPadsModule
                    pads={pads}
                    setPads={setPads}
                    timbres={timbres}
                    onOpenFolderBrowser={handleOpenFolderBrowser}
                  />
                </MidiSectionProvider>
              </ModuleZoomSlot>

              <ModuleZoomSlot
                moduleId="drums"
                maximizedModule={maximizedModule}
                onToggleMaximize={handleToggleMaximize}
                title="Duplo clique para ampliar módulo Drums"
              >
                <MidiSectionProvider prefix="drums">
                  <MemoDrumPadsModule
                    drums={drums}
                    setDrums={setDrums}
                    timbres={timbres}
                    onOpenFolderBrowser={handleOpenFolderBrowser}
                    onNotify={showToast}
                  />
                </MidiSectionProvider>
              </ModuleZoomSlot>
          </div>
        </div>
      </main>

      {/* Module Zoom Navigator (Interactive Left/Right Mappable Arrows, HUD and Backdrop) */}
      <MidiSectionProvider prefix="zoom">
        <ModuleZoomNavigator
          maximizedModule={maximizedModule}
          onPrev={handlePrevModule}
          onNext={handleNextModule}
          onSelectModule={handleSelectZoomModule}
          onClose={handleCloseZoom}
        />
      </MidiSectionProvider>

      <MidiSectionProvider prefix="keybed">
        <MemoStageKeybed
          visible={showKeybed}
          splitEnabled={master.splitEnabled}
          splitNote={master.splitNote}
          splitStartNote={master.splitStartNote ?? 48}
          splitEndNote={master.splitEndNote ?? 84}
          splitCaptureTarget={splitCaptureTarget}
          onToggleSustain={handleToggleSustain}
        />
      </MidiSectionProvider>

      <Suspense fallback={null}>
        {timbreListModal.open && (
          <TimbreQuickListModal
            isOpen={timbreListModal.open}
            folderId={timbreListModal.folder}
            timbres={timbres}
            activeTimbreId={activeTimbreIds[timbreListModal.folder] || ''}
            synthActiveLayer={activeSynthLayer}
            onSelectSynthLayer={setActiveSynthLayer}
            organActiveChannel={activeOrganChannel}
            onSelectOrganChannel={setActiveOrganChannel}
            onSelectTimbre={(fId, item) => handleSelectTimbre(fId, item)}
            onSelectSf2Preset={handleSelectSf2Preset}
            onGoToImport={(fId) => {
              setTimbreListModal((m) => ({ ...m, open: false }));
              setFolderModal({ open: true, folder: fId });
            }}
            onClose={() => setTimbreListModal((m) => ({ ...m, open: false }))}
          />
        )}

        {folderModal.open && (
          <TimbreBrowserModal
            isOpen={folderModal.open}
            initialFolder={folderModal.folder}
            assignToDrumPadId={folderModal.drumPadId}
            timbres={timbres}
            activeTimbreIds={activeTimbreIds}
            synthActiveLayer={activeSynthLayer}
            onSelectSynthLayer={setActiveSynthLayer}
            organActiveChannel={activeOrganChannel}
            onSelectOrganChannel={setActiveOrganChannel}
            onSelectTimbre={handleSelectTimbre}
            onSelectSf2Preset={handleSelectSf2Preset}
            onAddTimbres={(items) => setTimbres((prev) => [...prev, ...items])}
            onDeleteTimbre={handleDeleteTimbre}
            onClose={() => setFolderModal((m) => ({ ...m, open: false }))}
          />
        )}
      </Suspense>

      <WorkstationErrorBoundary
        variant="modal"
        resetKey={audioMidiModal.open ? `open-${audioMidiModal.tab}` : 'closed'}
        onRecover={() => setAudioSettings(INITIAL_AUDIO_MIDI_SETTINGS)}
        onClose={() => setAudioMidiModal((m) => ({ ...m, open: false }))}
      >
        <MidiSectionProvider prefix="master">
          <MasterMidiHooks setSettings={setAudioSettings} />
          {audioMidiModal.open && (
            <Suspense fallback={null}>
              <AudioMidiModal
                isOpen={audioMidiModal.open}
                initialTab={audioMidiModal.tab}
                settings={audioSettings}
                setSettings={setAudioSettings}
                midiDevices={midiDevices}
                midiSupported={midiStatus.supported}
                midiError={midiStatus.error}
                lastMidiMessage={lastMidiMessage}
                onRefreshMidi={refreshMidi}
                backupSummary={{
                  presetsCount: presets.length,
                  songsCount: songs.length,
                  mappingsCount: mappedCount,
                }}
                onExportSetup={handleExportSetupBackup}
                onImportSetup={handleImportSetupBackup}
                onClose={() => setAudioMidiModal((m) => ({ ...m, open: false }))}
              />
            </Suspense>
          )}
        </MidiSectionProvider>
      </WorkstationErrorBoundary>

      <MidiSectionProvider prefix="setlist">
        <SetlistMidiHooks
          onPrev={() => handleStepSong(-1)}
          onNext={() => handleStepSong(1)}
        />
        {setlistModalOpen && (
          <Suspense fallback={null}>
            <SongSetlistModal
              isOpen={setlistModalOpen}
              startInStageMode={setlistStartInStageMode}
              songs={songs}
              activeSongId={activeSongId}
              presets={presets}
              onSelectSong={handleSelectSong}
              onStepSong={handleStepSong}
              onAddSong={handleAddSong}
              onUpdateSong={handleUpdateSong}
              onMoveSong={handleMoveSong}
              onDeleteSong={handleDeleteSong}
              onClose={() => {
                setSetlistStartInStageMode(false);
                setSetlistModalOpen(false);
              }}
            />
          </Suspense>
        )}
      </MidiSectionProvider>
    </div>
  );
}

export default function App() {
  return (
    <WorkstationErrorBoundary>
      <MidiMappingProvider>
        <WorkstationShell />
      </MidiMappingProvider>
    </WorkstationErrorBoundary>
  );
}

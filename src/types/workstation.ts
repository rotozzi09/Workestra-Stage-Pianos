export type TimbreFolderId =
  | 'piano-a'
  | 'piano-b'
  | 'strings'
  | 'synth'
  | 'organ'
  | 'pads'
  | 'drums';

export type TimbreFileFormat = 'builtin' | 'sf2' | 'sf3' | 'npno' | 'nsmp' | 'nsmp3' | 'nsmp4' | 'wav' | 'sfz' | 'flac';

export interface ParsedSampleRegion {
  name: string;
  originalPitch: number; // MIDI note 0-127
  lowKey?: number;
  highKey?: number;
  velMin?: number;
  velMax?: number;
  sampleRate: number;
  loopStart?: number;
  loopEnd?: number;
  pcmFloat32?: Float32Array;
  pcmRightFloat32?: Float32Array;
  gainLinear?: number;
  detuneCents?: number;
  decayDbPerSec?: number;
  encodedAudioBytes?: Uint8Array;
}

export interface Sf2PresetInfo {
  name: string;
  bankMSB: number;
  bankLSB: number;
  program: number;
  isDrum: boolean;
}

export interface TimbreItem {
  id: string;
  folderId: TimbreFolderId;
  name: string;
  subLabel?: string;
  format: TimbreFileFormat;
  fileName?: string;
  fileSize?: number;
  builtinEngineKey?: string;
  sampleRate?: number;
  rootMidi?: number;
  isUserImported: boolean;
  /** Raw bytes stored in IndexedDB when user imports a file */
  hasBinaryData?: boolean;
  metadataNote?: string;
  sf2Presets?: string[];
  sf2PresetInfos?: Sf2PresetInfo[];
  selectedSf2PresetIndex?: number;
  audioStatus?: 'ready' | 'metadata-only' | 'error';
  addedAt: number;
}

export type KbZoneMask = 1 | 2 | 3 | 4; // 1: Lo, 2: Lo-Mid, 3: Hi-Mid, 4: Full/All

export interface PianoChannelState {
  enabled: boolean;
  level: number; // 0..100
  timbreId: string;
  octaveShift: number; // -2..+2
  kbZone: KbZoneMask;
  sustainPedal: boolean;
  pitchStick: boolean;
  auxKb: boolean;
  category: 'GRAND' | 'UPRIGHT' | 'ELECTRIC' | 'CLAV' | 'DIGITAL' | 'MISC';
  timbreTone: 'BRIGHT' | 'MID' | 'SOFT' | 'FELT' | 'DYNO1' | 'DYNO2';
  filterCutoff: number; // 0..10
  reverbMix?: number; // 0..100
  delayMix?: number; // 0..100
  delayTime?: number; // 0..10
  pulse?: number; // 0..10 (Channel B pulse effect)
}

export interface PianoModuleState {
  on: boolean;
  solo: boolean;
  fxFocus: boolean;
  channelA: PianoChannelState;
  channelB: PianoChannelState;
  softRelease: boolean;
  stringRes: boolean;
  pedalNoise: boolean;
  keyNoise: boolean;
  kbTouch: 'LIGHT' | 'MED' | 'HEAVY';
  dynComp: 0 | 1 | 2 | 3;
  unison: 0 | 1 | 2 | 3;
  reverbMix: number; // 0..100
  delayMix: number; // 0..100
  delayTime: number; // 0..10
}

export interface SynthChannelState {
  enabled: boolean;
  level: number;
  sustainPedal: boolean;
  pitchStick: boolean;
  pan: number; // -50..+50
  auxKb: boolean;
  pulse?: number; // 0..10
  timbreId?: string;
  mode?: 'SAMPLES' | 'ANALOG' | 'EXTERN';
  waveform?: 'Super Saw' | 'Sawtooth' | 'Square' | 'Pulse 25%' | 'Triangle' | 'Sine FM' | 'Sample';
  waveformCategory?: string;
  octaveShift?: number;
  kbZone?: KbZoneMask;
}

export interface SynthModuleState {
  on: boolean;
  solo: boolean;
  fxFocus: boolean;
  pulse?: number; // 0..10 (Module-level Synth pulse effect)
  timbreId: string;
  channelA: SynthChannelState;
  channelB: SynthChannelState;
  channelC: SynthChannelState;
  mode: 'SAMPLES' | 'ANALOG' | 'EXTERN';
  waveform: 'Super Saw' | 'Sawtooth' | 'Square' | 'Pulse 25%' | 'Triangle' | 'Sine FM' | 'Sample';
  waveformCategory: string;
  detune: number; // 0..10
  kbHold: boolean;
  arpRun: boolean;
  arpMode: 'POLY' | 'ARP';
  arpGate: boolean;
  arpRate: number; // 0..10
  arpRange: 1 | 2 | 3 | 4;
  arpPattern: 'UP' | 'DOWN' | 'UP/DN' | 'RANDOM';
  voiceMode: 'POLY' | 'MONO' | 'LEGATO';
  glide: number; // 0..10
  vibratoMode: 'OFF' | 'WHL' | 'DLY' | 'ON';
  lfoWaveform: 'TRI' | 'SAW' | 'SQR' | 'S&H';
  lfoRate: number; // 0..10
  lfoModAmt: number; // 0..10
  lfoTarget: 'OSC PITCH' | 'OSC CTRL' | 'FILTER';
  oscCtrl: number; // 0..10
  oscEnvAmt: number; // -10..10
  filterType: 'LP24' | 'LP12' | 'HP24' | 'BP12';
  filterFreq: number; // 0..10
  filterRes: number; // 0..10
  filterEnvAmt: number; // 0..10
  filterOn: boolean;
  filterKeyTrack?: boolean; // Filter Cutoff follows keyboard pitch
  subLevel?: number; // 0..10 dedicated Sub-Oscillator (-1 oct)
  noiseMode?: 'OFF' | 'WHT' | 'PNK'; // dedicated White/Pink Noise generator
  ampEnvelope: 'FAST' | 'PAD' | 'PLUCK';
  ampVelocity: 0 | 1 | 2;
  unison: 0 | 1 | 2 | 3;
  octaveShift: number;
  kbZone: KbZoneMask;
}

export interface OrganModuleState {
  on: boolean;
  fxFocus: boolean;
  timbreId: string;
  channelA: {
    enabled: boolean;
    level: number;
    sustainPedal: boolean;
    auxKb: boolean;
    model?: 'B3' | 'VOX' | 'FARF' | 'PIPE1' | 'PIPE2' | 'B3 BASS';
    timbreId?: string;
    octaveShift?: number;
    kbZone?: KbZoneMask;
    drawbars?: [number, number, number, number, number, number, number, number, number];
  };
  channelB: {
    enabled: boolean;
    level: number;
    sustainPedal?: boolean;
    pitchStick: boolean;
    auxKb: boolean;
    model?: 'B3' | 'VOX' | 'FARF' | 'PIPE1' | 'PIPE2' | 'B3 BASS';
    timbreId?: string;
    octaveShift?: number;
    kbZone?: KbZoneMask;
    drawbars?: [number, number, number, number, number, number, number, number, number];
  };
  model: 'B3' | 'VOX' | 'FARF' | 'PIPE1' | 'PIPE2' | 'B3 BASS';
  drawbars: [number, number, number, number, number, number, number, number, number]; // each 0..8
  vibChorusOn: boolean;
  vibChorusType: 'V1' | 'C1' | 'V2' | 'C2' | 'V3' | 'C3';
  percussionOn: boolean;
  percussionSoft: boolean;
  percussionFast: boolean;
  percussionThird: boolean;
  rotarySpeed: 'STOP' | 'SLOW' | 'FAST';
  leslieModWheel?: boolean; // Mod Wheel (CC1) switches Leslie SLOW/FAST
  overdrive?: number; // 0..10 tube preamp overdrive
  presetSync: boolean;
  octaveShift: number;
  kbZone: KbZoneMask;
}

export interface StringsModuleState {
  on: boolean;
  solo: boolean;
  fxFocus: boolean;
  timbreId: string;
  level: number; // 0..100
  ensembleMode: 'SYMPHONIC' | 'CHAMBER' | 'SOLO' | 'SYNTH STR';
  articulation: 'SUSTAIN' | 'LEGATO' | 'STACCATO' | 'PIZZICATO' | 'TREMOLO';
  attack: number; // 0..10
  release: number; // 0..10
  brightness: number; // 0..10
  vibratoDepth: number; // 0..10
  chorusLevel: 0 | 1 | 2 | 3;
  octaveLayer: boolean;
  subOctave: boolean;
  sustainPedal: boolean;
  octaveShift: number;
  kbZone: KbZoneMask;
}

export interface ContinuousPadsModuleState {
  on: boolean;
  fxFocus: boolean;
  timbreId: string;
  level: number; // 0..100
  selectedKey: string; // 'C', 'C#', ..., 'B'
  isPlaying: boolean;
  holdLatch: boolean;
  character: 'WARM' | 'AIRY' | 'SHIMMER' | 'SUB OCT' | 'CUSTOM .WAV';
  cutoff: number; // 0..10
  shimmer: number; // 0..10
  crossfadeTime: number; // 1..8 seconds
  addFifth: boolean;
  addOctave: boolean;
}

export interface DrumPadSlot {
  id: number; // 0..15
  name: string;
  shortCode: string;
  keyBind: string;
  midiNote: number;
  colorHex: string;
  colorName: string;
  timbreId?: string; // optional custom .wav timbre id from 'drums' folder
  customFileName?: string;
  synthVoice:
    | 'kick'
    | 'snare'
    | 'rim'
    | 'clap'
    | 'chh'
    | 'ohh'
    | 'lowtom'
    | 'midtom'
    | 'hitom'
    | 'crash'
    | 'ride'
    | 'tamb'
    | 'shaker'
    | 'cowbell'
    | 'fxhit'
    | 'subdrop';
  level: number; // 0..100
  pitch: number; // -12..+12 semitones
  pan: number; // -50..+50
  loop: boolean;
  loopTempo?: number; // BPM (30..500), default 120
}

export interface DrumPadPreset {
  id: number; // 0..7 (displayed as 1..8)
  name: string;
  isSaved: boolean;
  masterLevel: number;
  pads: DrumPadSlot[];
}

export interface DrumPadsModuleState {
  on: boolean;
  fxFocus: boolean;
  masterLevel: number; // 0..100
  selectedPadId: number;
  activePresetId?: number | null;
  presets?: DrumPadPreset[];
  pads: DrumPadSlot[];
}

export interface MasterProgramState {
  programNumber: number;
  programBank: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';
  programName: string;
  liveMode: boolean;
  layerSceneII: boolean;
  splitEnabled: boolean;
  splitNote: number; // MIDI note 36..84 (default 60 = C4)
  splitStartNote: number; // Initial key ("DE"), e.g. 48 (C3)
  splitEndNote: number; // Final key ("ATÉ"), e.g. 84 (C6)
  masterClockBpm: number; // 40..240
  morphWheel: boolean;
  morphAftertouch: boolean;
  morphCtrlPedal: boolean;
  activeProgramTab: 'SYSTEM' | 'SOUND' | 'ORGANIZE' | 'AUX KB' | 'OUTPUT' | 'PEDAL' | 'MIDI' | 'EXTERN' | null;
}

export type AudioEngineMode = 'auto' | 'native-desktop' | 'web';

export interface AudioMidiSettings {
  masterVolume: number; // 0..100
  reverbMix: number; // 0..100
  reverbDecay: number; // 0.5..6.0
  reverbType: 'STAGE' | 'HALL' | 'ROOM' | 'CATHEDRAL';
  compressorEnabled: boolean;
  masterEqEnabled?: boolean;
  masterEqBands?: [number, number, number, number, number, number, number, number]; // dB (-12..+12) at [63,125,250,500,1k,2k,4k,8k]
  latencyHint: 'ultra-low' | 'interactive' | 'balanced' | 'playback';
  selectedAudioOutputId: string; // 'default' or MediaDeviceInfo.deviceId
  selectedMidiInputId: string; // 'all' or device id
  engineMode?: AudioEngineMode;
  nativeWsUrl?: string;
  nativeSampleRate?: 44100 | 48000 | 96000;
  nativeBufferFrames?: 64 | 128 | 256 | 512 | 1024;
  selectedNativeDeviceId?: string;
  midiChannels: {
    pianoA: number; // 0 = Omni, 1..16
    pianoB: number;
    strings: number;
    synth: number;
    synthA?: number;
    synthB?: number;
    synthC?: number;
    organ: number;
    organA?: number;
    organB?: number;
    pads: number;
    drums: number;
  };
  midiInputIds?: {
    pianoA: string; // 'all' or MidiDeviceInfo.id
    pianoB: string;
    strings: string;
    synth: string;
    synthA?: string;
    synthB?: string;
    synthC?: string;
    organ: string;
    organA?: string;
    organB?: string;
    pads: string;
    drums: string;
  };
  layerPan?: {
    pianoA: number; // -50..+50
    pianoB: number;
    strings: number;
    synth: number;
    organ: number;
    pads: number;
  };
  velocityCurve: 'LIGHT' | 'MEDIUM' | 'HEAVY' | 'FIXED';
  localKeyboardEnabled: boolean;
}

export interface ProgramPresetSnapshot {
  id: string;
  bank: MasterProgramState['programBank'];
  number: number;
  name: string;
  piano: PianoModuleState;
  synth: SynthModuleState;
  organ: OrganModuleState;
  strings: StringsModuleState;
  pads: ContinuousPadsModuleState;
}

export interface SongPageItem {
  id: string;
  title: string;
  artist?: string;
  key: string;
  bpm: number;
  presetId: string; // e.g. 'preset-a1' .. 'preset-a8'
  syncPadKey: boolean;
  syncBpm: boolean;
  cifra: string;
}

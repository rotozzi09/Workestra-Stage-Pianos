import type { MidiMappingEntry } from '../context/MidiMappingContext';
import type {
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
} from '../types/workstation';

export const WORKESTRA_BACKUP_FORMAT = 'workestra-setup-v1' as const;

export interface WorkestraSessionSnapshot {
  piano?: PianoModuleState;
  synth?: SynthModuleState;
  organ?: OrganModuleState;
  strings?: StringsModuleState;
  pads?: ContinuousPadsModuleState;
  drums?: DrumPadsModuleState;
  master?: MasterProgramState;
  audioSettings?: AudioMidiSettings;
}

export interface WorkestraBackupBundle {
  format: typeof WORKESTRA_BACKUP_FORMAT;
  version: 1;
  exportedAt: string;
  appName: string;
  presets: ProgramPresetSnapshot[];
  songs: SongPageItem[];
  activeSongId?: string;
  session: WorkestraSessionSnapshot;
  midiMappings: Record<string, MidiMappingEntry>;
}

export function createWorkestraBackupBundle(input: {
  presets: ProgramPresetSnapshot[];
  songs: SongPageItem[];
  activeSongId?: string;
  session: WorkestraSessionSnapshot;
  midiMappings: Record<string, MidiMappingEntry>;
}): WorkestraBackupBundle {
  return {
    format: WORKESTRA_BACKUP_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    appName: 'Workestra Stage Pianos',
    presets: input.presets,
    songs: input.songs,
    activeSongId: input.activeSongId,
    session: input.session,
    midiMappings: input.midiMappings,
  };
}

export function parseWorkestraBackupBundle(rawText: string): WorkestraBackupBundle {
  const parsed = JSON.parse(rawText) as Partial<WorkestraBackupBundle>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Arquivo JSON inválido.');
  }
  if (parsed.format !== WORKESTRA_BACKUP_FORMAT) {
    throw new Error('Formato não reconhecido. Selecione um arquivo .workestra.json exportado pelo Workestra.');
  }
  const presets = Array.isArray(parsed.presets) ? parsed.presets : [];
  const songs = Array.isArray(parsed.songs) ? parsed.songs : [];
  const session =
    parsed.session && typeof parsed.session === 'object' ? parsed.session : {};
  const midiMappings =
    parsed.midiMappings && typeof parsed.midiMappings === 'object'
      ? parsed.midiMappings
      : {};

  return {
    format: WORKESTRA_BACKUP_FORMAT,
    version: 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    appName: typeof parsed.appName === 'string' ? parsed.appName : 'Workestra Stage Pianos',
    presets,
    songs,
    activeSongId: typeof parsed.activeSongId === 'string' ? parsed.activeSongId : undefined,
    session,
    midiMappings,
  };
}

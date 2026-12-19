import React from 'react';
import { FolderOpen, Play, Square } from 'lucide-react';
import { audioEngine } from '../../audio/WorkstationAudioEngine';
import { MidiLearnTag, useMidiControllable } from '../../context/MidiMappingContext';
import { ContinuousPadsModuleState, TimbreFolderId, TimbreItem } from '../../types/workstation';
import {
  HardwareButton,
  LedDot,
  RotaryKnob,
  SectionHeaderBar,
  VerticalFader,
} from '../hardware/HardwareControls';

interface ContinuousPadsModuleProps {
  pads: ContinuousPadsModuleState;
  setPads: React.Dispatch<React.SetStateAction<ContinuousPadsModuleState>>;
  timbres: TimbreItem[];
  onOpenFolderBrowser: (folderId: TimbreFolderId) => void;
}

const KEYS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PAD_TYPE_OPTIONS: ContinuousPadsModuleState['character'][] = [
  'CUSTOM .WAV',
  'WARM',
  'AIRY',
  'SHIMMER',
  'SUB OCT',
];

const ChromaticPadKey: React.FC<{
  noteKey: string;
  selected: boolean;
  onSelect: () => void;
}> = React.memo(({ noteKey, selected, onSelect }) => {
  const midi = useMidiControllable({
    explicitId: `key.${noteKey}`,
    label: `Pad Tom ${noteKey}`,
    kind: 'trigger',
    onTrigger: onSelect,
  });

  const isSharp = noteKey.includes('#');
  return (
    <div className="relative h-full min-h-0" onContextMenu={midi.handleContextMenu}>
      <MidiLearnTag mapping={midi.mapping} isArmed={midi.isArmed} isLearnMode={midi.isLearnMode} />
      <button
        type="button"
        onClick={(e) => {
          if (midi.handleLearnClick(e)) return;
          onSelect();
        }}
        title={`Selecionar tom ${noteKey} (aperte PLAY para tocar · botão direito p/ MIDI)`}
        className={`w-full h-full min-h-[28px] rounded-[4px] border flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
          isSharp
            ? 'bg-gradient-to-b from-[#1e242e] to-[#11151b] text-slate-200 border-black hover:border-slate-500'
            : 'bg-gradient-to-b from-[#343e4c] to-[#232b36] text-white border-black/80 hover:border-slate-400'
        } ${
          midi.isArmed
            ? 'ring-2 ring-amber-400 animate-pulse'
            : midi.isLearnMode && midi.mapping
            ? 'ring-2 ring-sky-400'
            : ''
        }`}
      >
        <div className="flex items-center justify-center gap-1 w-full px-0.5">
          <LedDot active={selected} color="red" size="xs" />
          <span className="font-mono font-bold text-[11px] leading-none w-5 text-center tabular-nums shrink-0">
            {noteKey}
          </span>
        </div>
      </button>
    </div>
  );
});

export const ContinuousPadsModule: React.FC<ContinuousPadsModuleProps> = ({
  pads,
  setPads,
  timbres,
  onOpenFolderBrowser,
}) => {
  const padTimbres = timbres.filter((t) => t.folderId === 'pads');
  const currentTimbre = padTimbres.find((t) => t.id === pads.timbreId);

  const cycleCharacter = (dir: 1 | -1) => {
    const idx = PAD_TYPE_OPTIONS.indexOf(pads.character);
    const next =
      idx === -1
        ? dir === 1
          ? PAD_TYPE_OPTIONS[0]
          : PAD_TYPE_OPTIONS[PAD_TYPE_OPTIONS.length - 1]
        : PAD_TYPE_OPTIONS[(idx + dir + PAD_TYPE_OPTIONS.length) % PAD_TYPE_OPTIONS.length];
    setPads((p) => ({ ...p, character: next }));
  };

  const handleSelectKey = (key: string) => {
    void audioEngine.unlockOnUserGesture();
    setPads((p) => ({ ...p, selectedKey: key }));
  };

  const handleTogglePlayStop = () => {
    void audioEngine.unlockOnUserGesture();
    setPads((p) => {
      const nextPlaying = !p.isPlaying;
      return {
        ...p,
        isPlaying: nextPlaying,
        on: nextPlaying ? true : p.on,
      };
    });
  };

  const playStopMidi = useMidiControllable({
    explicitId: 'playstop',
    label: 'Pad Play / Stop',
    kind: 'toggle',
    onTrigger: handleTogglePlayStop,
  });

  return (
    <div className="w-full h-full min-w-0 rounded-lg border border-black/80 shadow-lg overflow-hidden stage-slate-panel flex flex-col">
      <SectionHeaderBar
        title="PADS CONTÍNUOS"
        on={pads.on}
        onToggle={() => {
          setPads((p) => {
            const nextOn = !p.on;
            if (!nextOn) {
              audioEngine.stopContinuousPad();
              return { ...p, on: false, isPlaying: false };
            }
            return { ...p, on: true };
          });
        }}
        fxFocus={pads.fxFocus}
        onToggleFxFocus={() => setPads((p) => ({ ...p, fxFocus: !p.fxFocus }))}
        rightBadge={
          pads.isPlaying ? `TOCANDO: ${pads.selectedKey}` : `TOM: ${pads.selectedKey} (PARADO)`
        }
      />

      <div className="flex-1 min-w-0 min-h-0 p-1.5 flex gap-2">
        {/* Left: Level Fader + Harmonics + Unified PLAY/STOP Button */}
        <div className="flex flex-col justify-between gap-1 w-[86px] shrink-0 border-r border-white/10 pr-2">
          <div className="flex items-start gap-2">
            <VerticalFader
              midiId="pad.level"
              value={pads.level}
              onChange={(v) => setPads((p) => ({ ...p, level: v }))}
              meterKey="pads"
              isOn={pads.on && pads.isPlaying}
              heightClass="h-14"
              label="VOL"
            />
            <div className="flex flex-col gap-1.5 pt-0.5">
              <HardwareButton
                midiId="add5th"
                label="+5TH"
                size="xs"
                active={pads.addFifth}
                ledColor="amber"
                onClick={() => setPads((p) => ({ ...p, addFifth: !p.addFifth }))}
              />
              <HardwareButton
                midiId="addoct"
                label="+OCT"
                size="xs"
                active={pads.addOctave}
                ledColor="amber"
                onClick={() => setPads((p) => ({ ...p, addOctave: !p.addOctave }))}
              />
            </div>
          </div>

          {/* Single Unified PLAY / STOP Toggle Button */}
          <div className="relative" onContextMenu={playStopMidi.handleContextMenu}>
            <MidiLearnTag
              mapping={playStopMidi.mapping}
              isArmed={playStopMidi.isArmed}
              isLearnMode={playStopMidi.isLearnMode}
            />
            <button
              type="button"
              onClick={(e) => {
                if (playStopMidi.handleLearnClick(e)) return;
                handleTogglePlayStop();
              }}
              title="Aperte uma vez para PLAY, aperte novamente para STOP (Botão direito p/ MIDI)"
              className={`w-full h-7 flex items-center justify-center gap-1 px-1 rounded border font-mono font-extrabold text-[11px] cursor-pointer ${
                pads.isPlaying
                  ? 'bg-gradient-to-b from-[#a82b35] via-[#8c1826] to-[#6d101b] border-[#d66a73] text-white'
                  : 'bg-gradient-to-b from-emerald-500 to-emerald-700 border-emerald-300 text-slate-950'
              } ${playStopMidi.isArmed ? 'ring-2 ring-amber-400 animate-pulse' : ''}`}
            >
              {pads.isPlaying ? (
                <>
                  <Square className="w-3.5 h-3.5 fill-current shrink-0" />
                  <span className="whitespace-nowrap">STOP</span>
                  <span className="w-7 text-center tabular-nums shrink-0">({pads.selectedKey})</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                  <span className="whitespace-nowrap">PLAY</span>
                  <span className="w-7 text-center tabular-nums shrink-0">({pads.selectedKey})</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Right: OLED + Pad Type Arrows + Compact Knobs & Folder Button + 12 Key Selectors */}
        <div className="flex-1 min-w-0 overflow-hidden flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => onOpenFolderBrowser('pads')}
            title="Abrir pasta de Pads Contínuos (.wav)"
            className="flex-[0.7] min-h-[44px] w-full min-w-0 overflow-hidden stage-oled-screen rounded px-2 py-1.5 border border-black text-left hover:border-sky-400/50 cursor-pointer group flex flex-col justify-between"
          >
            <div className="flex items-center justify-between text-[8.5px] font-mono text-sky-300 border-b border-sky-300/20 pb-0.5 mb-0.5 w-full">
              <span>PASTA PADS (.WAV)</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-sky-200/80 uppercase">
                  {pads.isPlaying ? `PLAYING ${pads.selectedKey}` : `READY ${pads.selectedKey}`}
                </span>
                <FolderOpen className="w-2.5 h-2.5 group-hover:text-white" />
              </div>
            </div>
            <div className="font-mono text-xs font-bold text-white uppercase truncate w-full">
              {currentTimbre?.name || 'Sem pad carregado'}
            </div>
          </button>

          <div className="shrink-0 flex items-center justify-between gap-1.5 bg-[#12161d] px-2 py-1 rounded border border-black/80 min-w-0">
            <span className="text-[8.5px] font-mono font-bold text-slate-300 uppercase tracking-wider shrink-0">
              PAD TYPE:
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => cycleCharacter(-1)}
                title="Tipo de Pad Anterior"
                className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 flex items-center justify-center text-xs font-bold cursor-pointer"
              >
                ◄
              </button>
              <span className="font-mono text-xs font-extrabold text-amber-300 uppercase tracking-wider w-[96px] truncate text-center">
                {pads.character}
              </span>
              <button
                type="button"
                onClick={() => cycleCharacter(1)}
                title="Próximo Tipo de Pad"
                className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 flex items-center justify-center text-xs font-bold cursor-pointer"
              >
                ►
              </button>
            </div>
          </div>

          <div className="flex-[0.95] min-h-[62px] w-full min-w-0 rounded bg-[#9aa7b6] text-[#171d26] px-2.5 py-1.5 border border-black/40 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <RotaryKnob
                midiId="pad.cutoff"
                label="CUTOFF"
                size="sm"
                darkLabel
                value={pads.cutoff}
                min={0}
                max={10}
                step={0.2}
                onChange={(v) => setPads((p) => ({ ...p, cutoff: v }))}
              />
              <RotaryKnob
                midiId="pad.shimmer"
                label="SHIMMER"
                size="sm"
                darkLabel
                value={pads.shimmer}
                min={0}
                max={10}
                step={0.2}
                onChange={(v) => setPads((p) => ({ ...p, shimmer: v }))}
              />
              <RotaryKnob
                midiId="pad.xfade"
                label="XFADE"
                size="sm"
                darkLabel
                unit="s"
                value={pads.crossfadeTime}
                min={1}
                max={8}
                step={0.5}
                onChange={(v) => setPads((p) => ({ ...p, crossfadeTime: v }))}
              />
            </div>

            <button
              type="button"
              onClick={() => onOpenFolderBrowser('pads')}
              title="Abrir pasta para selecionar ou importar tipos de pad (.wav)"
              className="w-[74px] flex flex-col items-center justify-center gap-1 px-2 py-1.5 rounded bg-[#1d2530] hover:bg-[#293444] active:translate-y-px border border-black/75 text-sky-200 hover:text-white cursor-pointer shadow-sm shrink-0"
            >
              <FolderOpen className="w-4 h-4 text-sky-300" />
              <span className="text-[8.5px] font-mono font-bold uppercase tracking-wider leading-none whitespace-nowrap tabular-nums">
                PASTA ({padTimbres.length})
              </span>
            </button>
          </div>

          <div className="flex-[1.5] min-h-[88px] bg-[#1b222c] rounded p-1.5 border border-black/60 flex flex-col gap-1.5">
            <div className="shrink-0 flex items-center justify-between gap-1">
              <span className="text-[8px] font-bold tracking-wider text-slate-300 uppercase truncate">
                ESCOLHA O TOM E APERTE PLAY
              </span>
            </div>

            <div className="flex-1 min-h-0 grid grid-cols-6 grid-rows-2 gap-1.5">
              {KEYS.map((key) => (
                <ChromaticPadKey
                  key={key}
                  noteKey={key}
                  selected={pads.selectedKey === key}
                  onSelect={() => handleSelectKey(key)}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

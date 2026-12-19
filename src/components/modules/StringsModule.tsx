import React from 'react';
import { FolderOpen } from 'lucide-react';
import { StringsModuleState, TimbreFolderId, TimbreItem } from '../../types/workstation';
import {
  HardwareButton,
  LedDot,
  OctaveZoneStrip,
  RotaryKnob,
  SectionHeaderBar,
  VerticalFader,
} from '../hardware/HardwareControls';

interface StringsModuleProps {
  strings: StringsModuleState;
  setStrings: React.Dispatch<React.SetStateAction<StringsModuleState>>;
  timbres: TimbreItem[];
  onOpenFolderBrowser: (folderId: TimbreFolderId) => void;
}

const ENSEMBLE_MODES: StringsModuleState['ensembleMode'][] = [
  'SYMPHONIC',
  'CHAMBER',
  'SOLO',
  'SYNTH STR',
];

const ARTICULATIONS: StringsModuleState['articulation'][] = [
  'SUSTAIN',
  'LEGATO',
  'STACCATO',
  'PIZZICATO',
  'TREMOLO',
];

export const StringsModule: React.FC<StringsModuleProps> = ({
  strings,
  setStrings,
  timbres,
  onOpenFolderBrowser,
}) => {
  const stringTimbres = timbres.filter((t) => t.folderId === 'strings');
  const currentTimbre = stringTimbres.find((t) => t.id === strings.timbreId);

  return (
    <div className="w-full h-full min-w-0 rounded-lg border border-black/80 shadow-lg overflow-hidden stage-slate-panel flex flex-col">
      <SectionHeaderBar
        title="STRINGS"
        on={strings.on}
        onToggle={() => setStrings((s) => ({ ...s, on: !s.on }))}
        fxFocus={strings.fxFocus}
        onToggleFxFocus={() => setStrings((s) => ({ ...s, fxFocus: !s.fxFocus }))}
        solo={strings.solo}
        onToggleSolo={() => setStrings((s) => ({ ...s, solo: !s.solo }))}
        rightBadge={currentTimbre ? currentTimbre.name : 'SEM TIMBRE'}
      />

      <div className="flex-1 min-w-0 min-h-0 p-1.5 flex gap-2">
        {/* Left: Level Fader + Sustain + Octave Layering + Zone */}
        <div className="flex flex-col justify-between gap-1 w-[108px] shrink-0 border-r border-white/10 pr-2">
          <div className="flex items-start gap-2">
            <VerticalFader
              midiId="strings.level"
              value={strings.level}
              onChange={(v) => setStrings((s) => ({ ...s, level: v }))}
              meterKey="strings"
              isOn={strings.on}
              heightClass="h-14"
              label="LEVEL"
            />
            <div className="flex flex-col gap-1.5 pt-0.5">
              <HardwareButton
                midiId="sustped"
                label="SUSTPED"
                size="xs"
                active={strings.sustainPedal}
                onClick={() => setStrings((s) => ({ ...s, sustainPedal: !s.sustainPedal }))}
              />
              <HardwareButton
                midiId="octlayer"
                label="OCT +1"
                size="xs"
                active={strings.octaveLayer}
                ledColor="amber"
                onClick={() => setStrings((s) => ({ ...s, octaveLayer: !s.octaveLayer }))}
              />
              <HardwareButton
                midiId="suboct"
                label="SUB -1"
                size="xs"
                active={strings.subOctave}
                ledColor="amber"
                onClick={() => setStrings((s) => ({ ...s, subOctave: !s.subOctave }))}
              />
            </div>
          </div>

          <OctaveZoneStrip
            octave={strings.octaveShift}
            onOctaveChange={(oct) => setStrings((s) => ({ ...s, octaveShift: oct }))}
            kbZone={strings.kbZone}
            onZoneChange={(z) => setStrings((s) => ({ ...s, kbZone: z }))}
          />
        </div>

        {/* Right: OLED + Model/Chorus | Full-width Ensemble/Bow | Full-width Large Crisp Knobs Card */}
        <div className="flex-1 min-w-0 overflow-hidden flex flex-col gap-1.5">
          <div className="flex-[0.95] min-h-[58px] grid grid-cols-[repeat(12,minmax(0,1fr))] gap-1.5 items-stretch min-w-0">
            <button
              type="button"
              onClick={() => onOpenFolderBrowser('strings')}
              title="Abrir pasta de Strings (.sf2, .sf3, .npno, .nsmp, .nsmp3, .nsmp4, .wav)"
              className="col-span-7 min-w-0 overflow-hidden h-full stage-oled-screen rounded p-2 border border-black text-left hover:border-sky-400/50 cursor-pointer group flex flex-col justify-between"
            >
              <div className="flex items-center justify-between text-[8px] font-mono text-sky-300 border-b border-sky-300/20 pb-0.5 mb-0.5 w-full">
                <span>PASTA STRINGS (C)</span>
                <FolderOpen className="w-2.5 h-2.5 group-hover:text-white shrink-0" />
              </div>
              <div className="font-mono text-[11px] font-bold text-white uppercase truncate w-full">
                {currentTimbre?.name || 'Sem timbre carregado'}
              </div>
              <div className="font-mono text-[9px] text-sky-200/80 flex items-center justify-between gap-1 w-full min-w-0">
                <span className="truncate">{strings.ensembleMode} · {strings.articulation}</span>
                <span className="uppercase shrink-0">
                  {currentTimbre ? `.${currentTimbre.format}` : 'VAZIO'}
                </span>
              </div>
            </button>

            <div className="col-span-5 min-w-0 overflow-hidden h-full border border-white/20 rounded px-1.5 py-1 bg-black/15 flex items-center justify-around">
              <RotaryKnob
                midiId="strings.model"
                label="MODEL"
                size="sm"
                value={Math.max(0, stringTimbres.findIndex((t) => t.id === strings.timbreId))}
                min={0}
                max={Math.max(1, stringTimbres.length - 1)}
                step={1}
                onChange={(v) => {
                  const item = stringTimbres[Math.round(v)];
                  if (item) setStrings((s) => ({ ...s, timbreId: item.id }));
                }}
              />
              <div className="flex flex-col items-center gap-0.5">
                <span className="text-[8px] font-bold text-slate-200 uppercase">CHORUS</span>
                <div className="flex gap-1 text-[7.5px] font-mono text-slate-300">
                  {[1, 2, 3].map((n) => (
                    <span key={n} className="flex items-center gap-0.5">
                      {n}
                      <LedDot active={strings.chorusLevel === n} color="red" size="xs" />
                    </span>
                  ))}
                </div>
                <HardwareButton
                  midiId="chorus.cycle"
                  title="Strings Chorus"
                  size="xs"
                  onClick={() =>
                    setStrings((s) => ({
                      ...s,
                      chorusLevel: ((s.chorusLevel + 1) % 4) as 0 | 1 | 2 | 3,
                    }))
                  }
                />
              </div>
            </div>
          </div>

          <div className="flex-[1.05] min-h-[62px] w-full min-w-0 rounded bg-[#9aa7b6] text-[#171d26] px-2.5 py-1.5 border border-black/40 flex items-center justify-between gap-2">
            <div className="grid grid-cols-2 gap-x-3.5 gap-y-1">
              {ENSEMBLE_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setStrings((s) => ({ ...s, ensembleMode: mode }))}
                  className="flex items-center gap-1.5 text-left cursor-pointer hover:opacity-80"
                >
                  <LedDot active={strings.ensembleMode === mode} color="red" size="sm" />
                  <span
                    className={`text-[9.5px] font-extrabold tracking-tight leading-none whitespace-nowrap ${
                      strings.ensembleMode === mode ? 'text-black' : 'text-[#242c38]'
                    }`}
                  >
                    {mode}
                  </span>
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 border-l border-black/15 pl-2 shrink-0">
              <div className="flex flex-col items-center gap-1">
                <span className="text-[8.5px] font-extrabold tracking-tight leading-none">
                  ENS
                </span>
                <HardwareButton
                  midiId="ensemble.cycle"
                  title="Alterar modo (Symphonic / Chamber / Solo / Synth Str)"
                  size="xs"
                  onClick={() => {
                    const idx = ENSEMBLE_MODES.indexOf(strings.ensembleMode);
                    setStrings((s) => ({
                      ...s,
                      ensembleMode: ENSEMBLE_MODES[(idx + 1) % ENSEMBLE_MODES.length],
                    }));
                  }}
                />
              </div>

              <div className="flex flex-col items-center gap-1 w-[84px] shrink-0">
                <span className="text-[8.5px] font-extrabold tracking-tight leading-none whitespace-nowrap w-full text-center truncate">
                  BOW: {strings.articulation}
                </span>
                <HardwareButton
                  midiId="bow.cycle"
                  title="Alterar articulação (Sustain / Legato / Staccato / Pizzicato / Tremolo)"
                  size="xs"
                  redFrame
                  onClick={() => {
                    const idx = ARTICULATIONS.indexOf(strings.articulation);
                    setStrings((s) => ({
                      ...s,
                      articulation: ARTICULATIONS[(idx + 1) % ARTICULATIONS.length],
                    }));
                  }}
                />
              </div>
            </div>
          </div>

          <div className="flex-[1.1] min-h-[72px] w-full rounded bg-[#9aa7b6] text-[#171d26] px-2 py-1.5 border border-black/40 flex items-center justify-around">
            <RotaryKnob
              midiId="strings.attack"
              label="ATTACK"
              size="sm"
              darkLabel
              value={strings.attack}
              min={0}
              max={10}
              step={0.2}
              onChange={(v) => setStrings((s) => ({ ...s, attack: v }))}
            />
            <RotaryKnob
              midiId="strings.release"
              label="RELEASE"
              size="sm"
              darkLabel
              value={strings.release}
              min={0}
              max={10}
              step={0.2}
              onChange={(v) => setStrings((s) => ({ ...s, release: v }))}
            />
            <RotaryKnob
              midiId="strings.bright"
              label="BRIGHT"
              size="sm"
              darkLabel
              value={strings.brightness}
              min={0}
              max={10}
              step={0.2}
              onChange={(v) => setStrings((s) => ({ ...s, brightness: v }))}
            />
            <RotaryKnob
              midiId="strings.vibrato"
              label="VIBRATO"
              size="sm"
              darkLabel
              value={strings.vibratoDepth}
              min={0}
              max={10}
              step={0.2}
              onChange={(v) => setStrings((s) => ({ ...s, vibratoDepth: v }))}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

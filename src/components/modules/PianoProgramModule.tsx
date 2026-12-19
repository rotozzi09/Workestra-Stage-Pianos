import React from 'react';
import { MidiLearnTag, useMidiControllable } from '../../context/MidiMappingContext';
import {
  KbZoneMask,
  MasterProgramState,
  OrganModuleState,
  PianoModuleState,
  ProgramPresetSnapshot,
  StringsModuleState,
  SynthModuleState,
  TimbreFolderId,
  TimbreItem,
} from '../../types/workstation';
import {
  HardwareButton,
  LedDot,
  OctaveZoneStrip,
  RotaryKnob,
  SectionHeaderBar,
  VerticalFader,
} from '../hardware/HardwareControls';

interface PianoProgramModuleProps {
  piano: PianoModuleState;
  setPiano: React.Dispatch<React.SetStateAction<PianoModuleState>>;
  master: MasterProgramState;
  setMaster: React.Dispatch<React.SetStateAction<MasterProgramState>>;
  strings: StringsModuleState;
  synth: SynthModuleState;
  organ: OrganModuleState;
  timbres: TimbreItem[];
  presets: ProgramPresetSnapshot[];
  onLoadPreset: (preset: ProgramPresetSnapshot) => void;
  onSavePreset: (targetPreset?: ProgramPresetSnapshot) => void;
  onOpenTimbreList: (folderId: TimbreFolderId) => void;
  onOpenAudioMidi: (tab: 'audio' | 'midi') => void;
  splitCaptureTarget: 'start' | 'end' | null;
  onToggleSplitCapture: (target: 'start' | 'end') => void;
  linkedSongTitle?: string;
  onOpenPresetStageCifra?: () => void;
}

const MIDI_NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function formatNoteName(midi: number) {
  return `${MIDI_NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

export const PianoProgramModule: React.FC<PianoProgramModuleProps> = ({
  piano,
  setPiano,
  master,
  setMaster,
  strings,
  synth,
  organ,
  timbres,
  presets,
  onLoadPreset,
  onSavePreset,
  onOpenTimbreList,
  onOpenAudioMidi,
  splitCaptureTarget,
  onToggleSplitCapture,
  linkedSongTitle,
  onOpenPresetStageCifra,
}) => {
  const [editingChannel, setEditingChannel] = React.useState<'A' | 'B'>('A');
  const [editingPresetName, setEditingPresetName] = React.useState(false);
  const [storeArmed, setStoreArmed] = React.useState(false);
  const [savedFlashId, setSavedFlashId] = React.useState<string | null>(null);
  const [blinkOn, setBlinkOn] = React.useState(true);

  React.useEffect(() => {
    if (!storeArmed && !savedFlashId) {
      setBlinkOn(true);
      return;
    }
    setBlinkOn(true);
    const id = window.setInterval(() => {
      setBlinkOn((prev) => !prev);
    }, 200);
    return () => window.clearInterval(id);
  }, [storeArmed, savedFlashId]);

  React.useEffect(() => {
    if (!savedFlashId) return;
    const timeoutId = window.setTimeout(() => {
      setSavedFlashId(null);
    }, 1500);
    return () => window.clearTimeout(timeoutId);
  }, [savedFlashId]);

  const handleSelectPresetSlot = (preset: ProgramPresetSnapshot) => {
    if (storeArmed) {
      setEditingPresetName(false);
      onSavePreset(preset);
      setStoreArmed(false);
      setSavedFlashId(preset.id);
      return;
    }
    onLoadPreset(preset);
  };

  const activeCh = editingChannel === 'A' ? piano.channelA : piano.channelB;

  const updateChannel = (ch: 'A' | 'B', patch: Partial<PianoModuleState['channelA']>) => {
    setPiano((prev) => ({
      ...prev,
      [ch === 'A' ? 'channelA' : 'channelB']: {
        ...(ch === 'A' ? prev.channelA : prev.channelB),
        ...patch,
      },
    }));
  };

  const cycleModelInFolder = (dir: 1 | -1) => {
    const targetFolder: TimbreFolderId = editingChannel === 'A' ? 'piano-a' : 'piano-b';
    const folderList = timbres.filter((t) => t.folderId === targetFolder);
    if (folderList.length === 0) return;
    const idx = folderList.findIndex((t) => t.id === activeCh.timbreId);
    const nextIdx = (idx + dir + folderList.length) % folderList.length;
    updateChannel(editingChannel, { timbreId: folderList[nextIdx].id });
  };


  const getTimbre = (id: string) => timbres.find((t) => t.id === id);

  const displayLines: Array<{
    code: 'A' | 'B' | 'C' | 'D' | 'E';
    label: string;
    folderId: TimbreFolderId;
    timbre: TimbreItem | undefined;
    isEnabled: boolean;
  }> = [
    {
      code: 'A',
      label: 'Piano A',
      folderId: 'piano-a',
      timbre: getTimbre(piano.channelA.timbreId),
      isEnabled: piano.on && piano.channelA.enabled,
    },
    {
      code: 'B',
      label: 'Piano B',
      folderId: 'piano-b',
      timbre: getTimbre(piano.channelB.timbreId),
      isEnabled: piano.on && piano.channelB.enabled,
    },
    {
      code: 'C',
      label: 'Strings',
      folderId: 'strings',
      timbre: getTimbre(strings.timbreId),
      isEnabled: strings.on,
    },
    {
      code: 'D',
      label: 'Synth',
      folderId: 'synth',
      timbre: (() => {
        const layerNames = (
          [
            ['A', synth.channelA, synth.timbreId],
            ['B', synth.channelB, ''],
            ['C', synth.channelC, ''],
          ] as const
        )
          .map(([lbl, ch, fallbackTid]) => {
            const tid = ch.timbreId !== undefined ? ch.timbreId : fallbackTid;
            const found = tid ? getTimbre(tid) : undefined;
            if (!ch.enabled && !found) return null;
            if (found) return { lbl, item: found, label: found.name };
            if (ch.mode === 'ANALOG' && ch.waveform && ch.waveform !== 'Sample') {
              return { lbl, item: undefined, label: ch.waveform };
            }
            return null;
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
        if (layerNames.length === 0) return getTimbre(synth.timbreId);
        if (layerNames.length === 1 && layerNames[0].item) return layerNames[0].item;
        const base = layerNames.find((x) => x.item)?.item;
        return {
          ...(base || {
            id: 'synth-multi',
            folderId: 'synth' as const,
            format: 'builtin' as const,
            isUserImported: false,
            addedAt: 0,
            subLabel: 'Multi-Layer Synth',
          }),
          name: layerNames.map((x) => `${x.lbl}:${x.label}`).join(' + '),
        };
      })(),
      isEnabled: synth.on,
    },
    {
      code: 'E',
      label: 'Organ',
      folderId: 'organ',
      timbre: (() => {
        const chAId = organ.channelA.timbreId ?? organ.timbreId;
        const chBId = organ.channelB.timbreId ?? organ.timbreId;
        const itemA = chAId ? getTimbre(chAId) : undefined;
        const itemB = chBId ? getTimbre(chBId) : undefined;
        const lblA = itemA?.name || organ.channelA.model || organ.model;
        const lblB = itemB?.name || organ.channelB.model || organ.model;
        if (organ.channelA.enabled && organ.channelB.enabled) {
          const base = itemA || itemB;
          if (base) return { ...base, name: `A:${lblA} + B:${lblB}` };
        }
        if (organ.channelB.enabled && !organ.channelA.enabled) {
          return itemB || getTimbre(organ.timbreId);
        }
        return itemA || getTimbre(organ.timbreId);
      })(),
      isEnabled: organ.on,
    },
  ];

  const categories: PianoModuleState['channelA']['category'][] = [
    'ELECTRIC',
    'UPRIGHT',
    'GRAND',
    'CLAV',
    'DIGITAL',
    'MISC',
  ];

  const tones: PianoModuleState['channelA']['timbreTone'][] = ['BRIGHT', 'MID', 'SOFT', 'DYNO1', 'DYNO2'];

  const currentPresetIndex = Math.max(
    0,
    presets.findIndex((p) => p.bank === master.programBank && p.number === master.programNumber)
  );

  const stepPreset = (dir: 1 | -1) => {
    if (presets.length === 0) return;
    setStoreArmed(false);
    const next = presets[(currentPresetIndex + dir + presets.length) % presets.length];
    onLoadPreset(next);
  };

  return (
    <div className="w-full h-full min-w-0 rounded-lg border border-black/80 shadow-lg overflow-hidden stage-red-chassis flex flex-col">
      <SectionHeaderBar
        title="PIANOS / EP'S"
        on={piano.on}
        onToggle={() => setPiano((p) => ({ ...p, on: !p.on }))}
        fxFocus={piano.fxFocus}
        onToggleFxFocus={() => setPiano((p) => ({ ...p, fxFocus: !p.fxFocus }))}
        solo={piano.solo}
        onToggleSolo={() => setPiano((p) => ({ ...p, solo: !p.solo }))}
        rightBadge={`${master.programBank}:${String(master.programNumber).padStart(2, '0')} · ${master.programName}`}
      />

      <div className="flex-1 min-w-0 min-h-0 p-1 grid grid-cols-1 lg:grid-cols-[repeat(12,minmax(0,1fr))] gap-1.5">
        {/* LEFT: PIANO SECTION (Channels A & B + Acoustics + Select) */}
        <div className="lg:col-span-6 stage-slate-panel rounded-md border border-black/60 p-1.5 flex gap-1.5 min-w-0 min-h-0">
          {/* Channel A & B Faders + Zone/Octave */}
          <div className="flex flex-col justify-between gap-0.5 w-[102px] shrink-0 border-r border-white/10 pr-1.5">
            <div className="flex items-start gap-2">
              {/* Channel A */}
              <div className="flex flex-col items-center gap-0.5">
                <VerticalFader
                  midiId="chA.level"
                  label="CH A"
                  value={piano.channelA.level}
                  onChange={(v) => updateChannel('A', { level: v })}
                  meterKey="pianoA"
                  isOn={piano.on && piano.channelA.enabled}
                  heightClass="h-14"
                />
                <button
                  type="button"
                  onClick={() => setEditingChannel('A')}
                  title="Selecionar Canal A para editar Reverb, Delay, Time, Oitava, Split e Timbre"
                  className={`flex items-center gap-1 text-[8px] font-bold px-1.5 py-0.5 rounded cursor-pointer leading-none ${
                    editingChannel === 'A'
                      ? 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/70'
                      : 'text-slate-300 hover:bg-white/5'
                  }`}
                >
                  <span>A</span>
                  <LedDot active={editingChannel === 'A'} color="amber" size="xs" />
                </button>
                <HardwareButton
                  midiId="chA.onoff"
                  label="ON"
                  variant="gray"
                  size="xs"
                  active={piano.channelA.enabled}
                  ledColor="amber"
                  onClick={() => updateChannel('A', { enabled: !piano.channelA.enabled })}
                />
                <button
                  type="button"
                  onClick={() => updateChannel('A', { sustainPedal: !piano.channelA.sustainPedal })}
                  className="flex items-center gap-0.5 text-[7.5px] font-semibold text-slate-300 cursor-pointer"
                >
                  <LedDot active={piano.channelA.sustainPedal} color="red" size="xs" />
                  <span>SUST</span>
                </button>
              </div>

              {/* Channel B */}
              <div className="flex flex-col items-center gap-0.5">
                <VerticalFader
                  midiId="chB.level"
                  label="CH B"
                  value={piano.channelB.level}
                  onChange={(v) => updateChannel('B', { level: v })}
                  meterKey="pianoB"
                  isOn={piano.on && piano.channelB.enabled}
                  heightClass="h-14"
                />
                <button
                  type="button"
                  onClick={() => setEditingChannel('B')}
                  title="Selecionar Canal B para editar Reverb, Delay, Time, Oitava, Split e Timbre"
                  className={`flex items-center gap-1 text-[8px] font-bold px-1.5 py-0.5 rounded cursor-pointer leading-none ${
                    editingChannel === 'B'
                      ? 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/70'
                      : 'text-slate-300 hover:bg-white/5'
                  }`}
                >
                  <span>B</span>
                  <LedDot active={editingChannel === 'B'} color="amber" size="xs" />
                </button>
                <HardwareButton
                  midiId="chB.onoff"
                  label="ON"
                  variant="gray"
                  size="xs"
                  active={piano.channelB.enabled}
                  ledColor="amber"
                  onClick={() => updateChannel('B', { enabled: !piano.channelB.enabled })}
                />
                <button
                  type="button"
                  onClick={() => updateChannel('B', { pitchStick: !piano.channelB.pitchStick })}
                  className="flex items-center gap-0.5 text-[7.5px] font-semibold text-slate-300 cursor-pointer"
                >
                  <LedDot active={piano.channelB.pitchStick} color="red" size="xs" />
                  <span>PSTK</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col items-center justify-center">
              <RotaryKnob
                midiId="piano.chB.pulse"
                label="PULSE"
                subLabel="CH B"
                size="xxs"
                value={piano.channelB.pulse ?? 0}
                min={0}
                max={10}
                step={0.1}
                defaultValue={0}
                onChange={(v) => updateChannel('B', { pulse: v })}
              />
            </div>

            <OctaveZoneStrip
              octave={activeCh.octaveShift}
              onOctaveChange={(oct) => updateChannel(editingChannel, { octaveShift: oct })}
              kbZone={activeCh.kbZone}
              onZoneChange={(z: KbZoneMask) => updateChannel(editingChannel, { kbZone: z })}
            />
          </div>

          {/* Center-Left: Stacked Acoustics + Piano Select */}
          <div className="flex-1 min-w-0 flex flex-col justify-between gap-1">
            {/* Top: Acoustics & Realism (Pedal / Key / Resonance opt-in) */}
            <div className="border border-white/15 rounded p-1 bg-black/15">
              <div className="flex flex-col justify-between gap-0.5">
                <div className="flex items-center justify-between border-b border-white/10 pb-0.5">
                  <span className="text-[7.5px] font-bold tracking-wider text-slate-300 uppercase">
                    ACOUSTICS
                  </span>
                  <HardwareButton
                    midiId="acoustics.realism"
                    label="REALISMO"
                    size="xs"
                    active={Boolean(piano.pedalNoise || piano.keyNoise || piano.stringRes)}
                    ledColor="amber"
                    onClick={() =>
                      setPiano((p) => {
                        const anyOn = Boolean(p.pedalNoise || p.keyNoise || p.stringRes);
                        const next = !anyOn;
                        return {
                          ...p,
                          pedalNoise: next,
                          keyNoise: next,
                          stringRes: next,
                        };
                      })
                    }
                    title="Ativar / Desativar todo o realismo do piano (Pedal, Teclas e Ressonância das Cordas)"
                  />
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <HardwareButton
                    midiId="acoustics.pednoise"
                    label="PED NOISE"
                    size="xs"
                    active={Boolean(piano.pedalNoise)}
                    onClick={() => setPiano((p) => ({ ...p, pedalNoise: !p.pedalNoise }))}
                    title="Som mecânico do pedal de sustain"
                  />
                  <HardwareButton
                    midiId="acoustics.keynoise"
                    label="KEY NOISE"
                    size="xs"
                    active={Boolean(piano.keyNoise)}
                    onClick={() => setPiano((p) => ({ ...p, keyNoise: !p.keyNoise }))}
                    title="Som mecânico das teclas e martelos ao tocar/soltar"
                  />
                  <HardwareButton
                    midiId="acoustics.strres"
                    label="STR RES"
                    size="xs"
                    active={Boolean(piano.stringRes)}
                    onClick={() => setPiano((p) => ({ ...p, stringRes: !p.stringRes }))}
                    title="Ressonância simpática das cordas com sustain"
                  />
                  <HardwareButton
                    midiId="acoustics.softrel"
                    label="SOFT REL"
                    size="xs"
                    active={Boolean(piano.softRelease)}
                    onClick={() => setPiano((p) => ({ ...p, softRelease: !p.softRelease }))}
                    title="Decaimento suave ao soltar as teclas"
                  />
                </div>
                <HardwareButton
                  midiId={`piano.ch${editingChannel}.felt`}
                  label={`FELT CH ${editingChannel}`}
                  size="xs"
                  active={activeCh.timbreTone === 'FELT'}
                  ledColor="amber"
                  onClick={() =>
                    updateChannel(editingChannel, {
                      timbreTone: activeCh.timbreTone === 'FELT' ? 'MID' : 'FELT',
                    })
                  }
                  title="Modo Felt Piano (som abafado intimista e quente com filtro suave)"
                />
              </div>
            </div>

            {/* Reverb & Delay (Individual per selected Channel A / B) */}
            <div className="border border-white/15 rounded p-1 bg-black/15">
              <div className="flex flex-col justify-between gap-0.5">
                <div className="flex items-center justify-between border-b border-white/10 pb-0.5">
                  <span className="text-[7.5px] font-bold tracking-wider text-slate-300 uppercase">
                    REVERB & DELAY
                  </span>
                  <span className="text-[7.5px] font-mono font-bold text-amber-300 uppercase">
                    CH {editingChannel}
                  </span>
                </div>
                <div className="flex items-center justify-around">
                  <RotaryKnob
                    midiId={`piano.ch${editingChannel}.reverbMix`}
                    label="REVERB"
                    size="xxs"
                    value={activeCh.reverbMix ?? piano.reverbMix ?? 35}
                    min={0}
                    max={100}
                    step={1}
                    unit="%"
                    onChange={(v) => updateChannel(editingChannel, { reverbMix: v })}
                  />
                  <RotaryKnob
                    midiId={`piano.ch${editingChannel}.delayMix`}
                    label="DELAY"
                    size="xxs"
                    value={activeCh.delayMix ?? piano.delayMix ?? 15}
                    min={0}
                    max={100}
                    step={1}
                    unit="%"
                    onChange={(v) => updateChannel(editingChannel, { delayMix: v })}
                  />
                  <RotaryKnob
                    midiId={`piano.ch${editingChannel}.delayTime`}
                    label="TIME"
                    size="xxs"
                    value={activeCh.delayTime ?? piano.delayTime ?? 4.0}
                    min={0}
                    max={10}
                    step={0.2}
                    onChange={(v) => updateChannel(editingChannel, { delayTime: v })}
                  />
                </div>
              </div>
            </div>

            {/* Bottom: Cutoff A & B Knobs + Category Selector Buttons */}
            <div className="flex-1 min-h-0 border border-white/20 rounded p-1 flex flex-col justify-between bg-black/15">
              {/* Cutoff A & B Knobs */}
              <div className="flex items-center justify-around py-0.5">
                <div className="flex flex-col items-center">
                  <RotaryKnob
                    midiId="piano.cutoffA"
                    label="CUT A"
                    size="xs"
                    value={piano.channelA.filterCutoff ?? 10}
                    min={0}
                    max={10}
                    step={0.1}
                    onChange={(v) => updateChannel('A', { filterCutoff: v })}
                  />
                </div>

                <div className="flex flex-col items-center">
                  <RotaryKnob
                    midiId="piano.cutoffB"
                    label="CUT B"
                    size="xs"
                    value={piano.channelB.filterCutoff ?? 10}
                    min={0}
                    max={10}
                    step={0.1}
                    onChange={(v) => updateChannel('B', { filterCutoff: v })}
                  />
                </div>
              </div>

              {/* Category Radio Buttons with Cycle Button */}
              <div className="pt-1 border-t border-white/10 flex flex-col gap-0.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[7px] font-bold text-slate-300 uppercase tracking-wider">CATEGORIAS</span>
                  <HardwareButton
                    midiId="category.cycle"
                    label="►"
                    size="xs"
                    variant="red"
                    title="Alternar próxima categoria de timbre"
                    onClick={() => {
                      const idx = categories.indexOf(activeCh.category);
                      const nextCat = categories[(idx + 1) % categories.length];
                      updateChannel(editingChannel, { category: nextCat });
                    }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-x-1.5 gap-y-0.5">
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => updateChannel(editingChannel, { category: cat })}
                      className="flex items-center gap-1 px-1 py-0.5 rounded bg-black/30 hover:bg-white/10 text-[7.5px] font-bold text-slate-200 hover:text-white cursor-pointer truncate"
                    >
                      <LedDot active={activeCh.category === cat} color="red" size="xs" />
                      <span className="truncate">{cat}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT: MASTER PROGRAM / PRESETS / 5-LINE OLED DISPLAY */}
        <div className="lg:col-span-6 flex flex-col justify-between gap-1 min-w-0 min-h-0">
          {/* Top Strip: MORPH ASSIGN | CIFRA | SPLIT */}
          <div className="flex items-center justify-between gap-1 bg-black/25 rounded px-1 py-0.5 border border-black/30 min-w-0 overflow-hidden shrink-0">
            <HardwareButton
              midiId="master.aftertouch"
              label="AFTERTOUCH"
              size="xs"
              active={master.morphAftertouch}
              onClick={() => setMaster((m) => ({ ...m, morphAftertouch: !m.morphAftertouch }))}
              title="Aftertouch (pressão contínua nas teclas)"
            />

            <div className="flex items-center gap-1 border-l border-white/15 pl-1 shrink-0">
              <HardwareButton
                midiId="program.cifra"
                label="CIFRA"
                size="xs"
                active={Boolean(linkedSongTitle)}
                ledColor="green"
                onClick={() => onOpenPresetStageCifra?.()}
                title={
                  linkedSongTitle
                    ? `Abrir cifra do Setlist em Modo Palco: ${linkedSongTitle}`
                    : 'Nenhuma música vinculada a este preset no Setlist (clique para vincular)'
                }
              />
              <HardwareButton
                midiId="split.toggle"
                label="SPLIT"
                size="xs"
                active={master.splitEnabled}
                onClick={() => setMaster((m) => ({ ...m, splitEnabled: !m.splitEnabled }))}
                title="Ligar / Desligar Split de teclado"
              />
              <HardwareButton
                midiId="split.start"
                label={
                  splitCaptureTarget === 'start'
                    ? 'TECLA...'
                    : `DE:${formatNoteName(master.splitStartNote ?? 48)}`
                }
                size="xs"
                active={splitCaptureTarget === 'start' ? true : master.splitEnabled}
                ledColor={splitCaptureTarget === 'start' ? 'amber' : 'green'}
                className={`w-[42px] ${splitCaptureTarget === 'start' ? 'ring-2 ring-amber-400 rounded animate-pulse' : ''}`}
                onClick={() => onToggleSplitCapture('start')}
                title="Clique e pressione a tecla inicial (DE) no controlador MIDI ou teclado"
              />
              <HardwareButton
                midiId="split.end"
                label={
                  splitCaptureTarget === 'end'
                    ? 'TECLA...'
                    : `ATÉ:${formatNoteName(master.splitEndNote ?? 84)}`
                }
                size="xs"
                active={splitCaptureTarget === 'end' ? true : master.splitEnabled}
                ledColor={splitCaptureTarget === 'end' ? 'amber' : 'red'}
                className={`w-[46px] ${splitCaptureTarget === 'end' ? 'ring-2 ring-amber-400 rounded animate-pulse' : ''}`}
                onClick={() => onToggleSplitCapture('end')}
                title="Clique e pressione a tecla final (ATÉ) no controlador MIDI ou teclado"
              />
            </div>
          </div>

          {/* Middle: STORE + Stacked Arrows + Tight 5-LINE INTERACTIVE OLED DISPLAY */}
          <div className="shrink-0 flex gap-1.5 items-stretch">
            {/* Compact Program Store & Stacked Step Arrows */}
            <div className="w-[46px] shrink-0 flex flex-col justify-between items-center gap-1 bg-black/25 rounded px-1 py-1 border border-black/30">
              <StoreButton
                armed={storeArmed}
                blinkOn={blinkOn}
                onToggle={() => {
                  setEditingPresetName(false);
                  setSavedFlashId(null);
                  setStoreArmed((prev) => !prev);
                }}
              />

              <div className="flex flex-col items-center gap-0.5">
                <span className="text-[7px] font-bold tracking-wider text-white/80 uppercase leading-none">
                  PRESET
                </span>
                <div className="flex flex-col items-center justify-center gap-0.5">
                  <PresetStepButton
                    midiId="prog.prev"
                    direction="prev"
                    label="Preset Anterior"
                    onTrigger={() => stepPreset(-1)}
                  />
                  <PresetStepButton
                    midiId="prog.next"
                    direction="next"
                    label="Próximo Preset"
                    onTrigger={() => stepPreset(1)}
                  />
                </div>
              </div>
            </div>

            {/* Tight 5-LINE OLED DISPLAY (A..E Tags + Timbre Names) */}
            <div className="flex-1 min-w-0 stage-oled-screen rounded-md px-1 py-0.5 flex flex-col justify-start border border-black">
              <div className="h-[18px] flex items-center gap-1 border-b border-sky-300/20 pb-0.5 mb-0.5 px-0.5 min-w-0">
                <span className="font-mono font-bold text-[11px] text-sky-300 tabular-nums shrink-0">
                  {master.programBank}:{String(master.programNumber).padStart(2, '0')} -
                </span>
                {editingPresetName ? (
                  <input
                    type="text"
                    autoFocus
                    maxLength={32}
                    value={master.programName}
                    onChange={(e) => setMaster((m) => ({ ...m, programName: e.target.value }))}
                    onBlur={() => setEditingPresetName(false)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === 'Escape') {
                        setEditingPresetName(false);
                      }
                    }}
                    className="flex-1 min-w-0 h-4 leading-4 bg-sky-950/80 text-white font-mono text-[11px] font-semibold px-1 py-0 rounded border border-sky-400/70 focus:outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setEditingPresetName(true)}
                    title="Clique para editar o nome do preset e clique em STORE para salvar"
                    className="flex-1 min-w-0 h-4 leading-4 text-left font-mono text-[11px] text-white hover:text-sky-200 font-semibold uppercase truncate cursor-text rounded px-0.5 hover:bg-white/5"
                  >
                    {master.programName || 'SEM NOME'}
                  </button>
                )}
              </div>

              {/* 5 Interactive Timbre Lines: Tag A..E + Timbre Name cleanly aligned */}
              <div className="flex flex-col justify-start gap-[2px] min-w-0">
                {displayLines.map((line) => (
                  <button
                    key={line.code}
                    type="button"
                    onClick={() => onOpenTimbreList(line.folderId)}
                    title={`Abrir lista de timbres: ${line.label}`}
                    className={`w-full h-[19px] flex items-center justify-start gap-1.5 pl-0.5 pr-1 py-0 rounded text-left cursor-pointer min-w-0 overflow-hidden ${
                      line.isEnabled
                        ? 'bg-sky-400/12 hover:bg-sky-400/25 border border-sky-300/25'
                        : 'bg-white/[0.03] hover:bg-white/10 border border-transparent opacity-70'
                    }`}
                  >
                    <span
                      className={`font-mono font-bold text-[10px] w-[15px] h-[15px] flex items-center justify-center rounded shrink-0 ${
                        line.isEnabled ? 'bg-sky-300 text-[#070b10]' : 'bg-slate-700 text-slate-300'
                      }`}
                    >
                      {line.code}
                    </span>
                    <span className="flex-1 min-w-0 font-mono text-[11px] leading-tight font-semibold text-white tracking-wide uppercase truncate">
                      {line.timbre?.name || '—'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Bottom: Relocated & Crisp Presets 1 to 8 Matrix (2x4 Grid) */}
          <div className="flex-1 min-h-[66px] flex flex-col justify-between gap-0.5 bg-black/25 rounded p-1 border border-black/40 overflow-hidden">
            <div className="flex items-center justify-between px-0.5 shrink-0">
              <span className="text-[8px] font-bold tracking-wider text-white/85 uppercase leading-none">
                PRESETS
              </span>
              <span
                className={`text-[8px] font-mono font-bold tracking-wider uppercase tabular-nums leading-none ${
                  storeArmed
                    ? blinkOn
                      ? 'text-red-300'
                      : 'text-amber-300'
                    : 'text-amber-300/90'
                }`}
              >
                {storeArmed ? 'CLIQUE NO PRESET (1–8)' : `BANK ${master.programBank} · 1–8`}
              </span>
            </div>
            <div className="flex-1 min-h-0 grid grid-cols-4 grid-rows-[repeat(2,minmax(0,1fr))] gap-1">
              {presets.slice(0, 8).map((preset, idx) => {
                const isSelected =
                  preset.bank === master.programBank && preset.number === master.programNumber;
                return (
                  <PresetSlotButton
                    key={preset.id}
                    slotNumber={idx + 1}
                    preset={preset}
                    selected={isSelected}
                    storeArmed={storeArmed}
                    isSavedFlash={savedFlashId === preset.id}
                    blinkOn={blinkOn}
                    onSelect={() => handleSelectPresetSlot(preset)}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const StoreButton: React.FC<{
  armed: boolean;
  blinkOn: boolean;
  onToggle: () => void;
}> = ({ armed, blinkOn, onToggle }) => {
  const midi = useMidiControllable({
    explicitId: 'program.store',
    label: 'Botão STORE',
    kind: 'toggle',
    onTrigger: onToggle,
  });

  const isLit = armed && blinkOn;

  return (
    <div
      onContextMenu={midi.handleContextMenu}
      className="relative inline-flex flex-col items-center gap-0.5"
    >
      <MidiLearnTag mapping={midi.mapping} isArmed={midi.isArmed} isLearnMode={midi.isLearnMode} />
      <button
        type="button"
        onClick={(e) => {
          if (midi.handleLearnClick(e)) return;
          onToggle();
        }}
        title={
          armed
            ? 'Modo STORE ativo: clique em um preset (1–8) para salvar ou clique aqui para cancelar'
            : 'Clique para gravar (STORE) e depois escolha o número do preset (1–8)'
        }
        className={`relative w-9 h-5 flex items-center justify-center rounded-[3px] border cursor-pointer active:translate-y-[1px] select-none ${
          armed
            ? isLit
              ? 'bg-[#b82835] border-[#ffd6da]'
              : 'bg-[#590d16] border-[#8c1826]'
            : 'stage-button-red border-black/90'
        } ${
          midi.isArmed
            ? 'ring-2 ring-amber-400 animate-pulse'
            : midi.isLearnMode && midi.mapping
            ? 'ring-2 ring-sky-400'
            : ''
        }`}
      >
        <LedDot active={armed ? blinkOn : false} color="amber" size="xs" />
      </button>
      <span
        className={`font-semibold tracking-wider uppercase whitespace-nowrap leading-none text-[8px] ${
          armed && blinkOn ? 'text-amber-300' : 'text-slate-200'
        }`}
      >
        STORE
      </span>
    </div>
  );
};

const PresetStepButton: React.FC<{
  midiId: string;
  direction: 'prev' | 'next';
  label: string;
  onTrigger: () => void;
}> = ({ midiId, direction, label, onTrigger }) => {
  const midi = useMidiControllable({
    explicitId: midiId,
    label,
    kind: 'trigger',
    onTrigger,
  });

  return (
    <div className="relative" onContextMenu={midi.handleContextMenu}>
      <MidiLearnTag mapping={midi.mapping} isArmed={midi.isArmed} isLearnMode={midi.isLearnMode} />
      <button
        type="button"
        onClick={(e) => {
          if (midi.handleLearnClick(e)) return;
          onTrigger();
        }}
        aria-label={label}
        title={`${label} (Botão direito p/ MIDI)`}
        className={`w-9 h-5 rounded-[3px] border border-black/90 stage-button-bevel flex items-center justify-center text-slate-100 hover:text-white cursor-pointer active:translate-y-[1px] select-none ${
          midi.isArmed
            ? 'ring-2 ring-amber-400 animate-pulse'
            : midi.isLearnMode && midi.mapping
            ? 'ring-2 ring-sky-400'
            : ''
        }`}
      >
        <svg viewBox="0 0 12 12" className="w-2.5 h-2.5 fill-current pointer-events-none" aria-hidden="true">
          {direction === 'prev' ? (
            <polygon points="8.5,1.5 2.5,6 8.5,10.5" />
          ) : (
            <polygon points="3.5,1.5 9.5,6 3.5,10.5" />
          )}
        </svg>
      </button>
    </div>
  );
};

const PresetSlotButton: React.FC<{
  slotNumber: number;
  preset: ProgramPresetSnapshot;
  selected: boolean;
  storeArmed: boolean;
  isSavedFlash: boolean;
  blinkOn: boolean;
  onSelect: () => void;
}> = ({ slotNumber, preset, selected, storeArmed, isSavedFlash, blinkOn, onSelect }) => {
  const midi = useMidiControllable({
    explicitId: `preset.${slotNumber}`,
    label: `Preset ${slotNumber} (${preset.name})`,
    kind: 'trigger',
    onTrigger: onSelect,
  });

  const flashLit = isSavedFlash && blinkOn;
  const flashDim = isSavedFlash && !blinkOn;

  return (
    <div className="relative h-full min-h-0 overflow-hidden" onContextMenu={midi.handleContextMenu}>
      <MidiLearnTag mapping={midi.mapping} isArmed={midi.isArmed} isLearnMode={midi.isLearnMode} />
      <button
        type="button"
        onClick={(e) => {
          if (midi.handleLearnClick(e)) return;
          onSelect();
        }}
        title={
          storeArmed
            ? `Salvar som atual no Preset ${slotNumber}`
            : `${preset.bank}:0${preset.number} ${preset.name} (Botão direito p/ MIDI)`
        }
        className={`w-full h-full flex flex-row items-center justify-center gap-1.5 px-1.5 py-0.5 rounded-[4px] border cursor-pointer active:translate-y-[1px] overflow-hidden ${
          flashLit
            ? 'bg-gradient-to-b from-amber-300 to-amber-500 border-white'
            : flashDim
            ? 'bg-[#22190b] border-amber-500/40'
            : selected
            ? 'bg-gradient-to-b from-[#453518] to-[#22190b] border-amber-400'
            : storeArmed
            ? 'stage-button-bevel border-black/90 hover:border-red-400'
            : 'stage-button-bevel border-black/90 hover:border-slate-500'
        } ${
          midi.isArmed
            ? 'ring-2 ring-amber-400 animate-pulse'
            : midi.isLearnMode && midi.mapping
            ? 'ring-2 ring-sky-400'
            : ''
        }`}
      >
        <span
          className={`w-2.5 h-2 rounded-[2px] border shrink-0 ${
            flashLit
              ? 'bg-white border-amber-100'
              : flashDim
              ? 'bg-[#10141a] border-black/80'
              : selected
              ? 'bg-amber-400 border-amber-200'
              : 'bg-[#10141a] border-black/80'
          }`}
        />
        <span
          className={`text-xs font-mono font-bold leading-none tabular-nums ${
            flashLit
              ? 'text-slate-950'
              : flashDim
              ? 'text-amber-400/70'
              : selected
              ? 'text-amber-300'
              : 'text-white'
          }`}
        >
          {slotNumber}
        </span>
      </button>
    </div>
  );
};

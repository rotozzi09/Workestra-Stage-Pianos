import React, { useEffect, useRef, useState } from 'react';
import { MidiLearnTag, useMidiControllable } from '../../context/MidiMappingContext';
import { ORGAN_MODEL_TIMBRE_IDS } from '../../data/defaultLibrary';
import { OrganModuleState, TimbreFolderId, TimbreItem } from '../../types/workstation';
import {
  HardwareButton,
  LedDot,
  OctaveZoneStrip,
  RotaryKnob,
  SectionHeaderBar,
  VerticalFader,
} from '../hardware/HardwareControls';

interface OrganModuleProps {
  organ: OrganModuleState;
  setOrgan: React.Dispatch<React.SetStateAction<OrganModuleState>>;
  timbres: TimbreItem[];
  activeChannel: 'A' | 'B';
  onSelectChannel: (ch: 'A' | 'B') => void;
  onOpenFolderBrowser: (folderId: TimbreFolderId) => void;
}

const DRAWBAR_META: Array<{
  topLabel: string;
  subLabel: string;
  foot: string;
  isWhite: boolean;
}> = [
  { topLabel: 'BASS16', subLabel: "16'", foot: "16'", isWhite: false },
  { topLabel: 'STR16', subLabel: "8'", foot: "5¹/₃'", isWhite: false },
  { topLabel: 'FLUTE8', subLabel: "4'", foot: "8'", isWhite: true },
  { topLabel: 'OBOE8', subLabel: "2'", foot: "4'", isWhite: true },
  { topLabel: 'TRMP8', subLabel: 'II', foot: "2²/₃'", isWhite: false },
  { topLabel: 'STR8', subLabel: 'III', foot: "2'", isWhite: true },
  { topLabel: 'FLUTE4', subLabel: 'IV', foot: "1³/₅'", isWhite: false },
  { topLabel: 'STR4', subLabel: '', foot: "1¹/₃'", isWhite: false },
  { topLabel: '2 2/3', subLabel: '~ - ~', foot: "1'", isWhite: true },
];

export const OrganModule: React.FC<OrganModuleProps> = ({
  organ,
  setOrgan,
  timbres,
  activeChannel,
  onSelectChannel,
  onOpenFolderBrowser,
}) => {
  const models: OrganModuleState['model'][] = ['FARF', 'VOX', 'B3', 'PIPE1', 'PIPE2', 'B3 BASS'];
  const vibTypes: OrganModuleState['vibChorusType'][] = ['C1', 'V1', 'C2', 'V2', 'C3', 'V3'];

  const getChannelInfo = (ch: 'A' | 'B') => {
    const st = ch === 'A' ? organ.channelA : organ.channelB;
    const model = st.model ?? organ.model;
    const timbreId = st.timbreId !== undefined ? st.timbreId : organ.timbreId;
    const timbre = timbres.find((t) => t.id === timbreId);
    const octaveShift = st.octaveShift ?? organ.octaveShift ?? 0;
    const kbZone = st.kbZone ?? organ.kbZone ?? 4;
    const drawbars =
      Array.isArray(st.drawbars) && st.drawbars.length === 9 ? st.drawbars : organ.drawbars;
    const label = timbre ? timbre.name : model;
    return { st, model, timbreId, timbre, octaveShift, kbZone, drawbars, label };
  };

  const infoA = getChannelInfo('A');
  const infoB = getChannelInfo('B');
  const activeInfo = activeChannel === 'A' ? infoA : infoB;

  const updateChannelConfig = (
    ch: 'A' | 'B',
    patch: {
      model?: OrganModuleState['model'];
      timbreId?: string;
      octaveShift?: number;
      kbZone?: OrganModuleState['kbZone'];
    }
  ) => {
    setOrgan((o) => ({
      ...o,
      ...(ch === 'A'
        ? {
            ...(patch.model !== undefined ? { model: patch.model } : {}),
            ...(patch.timbreId !== undefined ? { timbreId: patch.timbreId } : {}),
            ...(patch.octaveShift !== undefined ? { octaveShift: patch.octaveShift } : {}),
            ...(patch.kbZone !== undefined ? { kbZone: patch.kbZone } : {}),
          }
        : {}),
      [ch === 'A' ? 'channelA' : 'channelB']: {
        ...(ch === 'A' ? o.channelA : o.channelB),
        ...patch,
      },
    }));
  };

  const headerBadge = (() => {
    const parts: string[] = [];
    if (organ.channelA.enabled) parts.push(`A:${infoA.label}`);
    if (organ.channelB.enabled) parts.push(`B:${infoB.label}`);
    if (parts.length === 0) return `${activeChannel}:${activeInfo.label}`;
    return parts.join(' · ');
  })();

  const setDrawbar = (index: number, val: number) => {
    const clamped = Math.max(0, Math.min(8, Math.round(val)));
    setOrgan((prev) => {
      const chKey = activeChannel === 'A' ? 'channelA' : 'channelB';
      const base =
        Array.isArray(prev[chKey].drawbars) && prev[chKey].drawbars!.length === 9
          ? prev[chKey].drawbars!
          : prev.drawbars;
      const next = [...base] as OrganModuleState['drawbars'];
      next[index] = clamped;
      return {
        ...prev,
        ...(activeChannel === 'A' ? { drawbars: next } : {}),
        [chKey]: {
          ...prev[chKey],
          drawbars: next,
        },
      };
    });
  };

  const toggleLeslie = () =>
    setOrgan((o) => ({
      ...o,
      rotarySpeed: o.rotarySpeed === 'STOP' ? 'SLOW' : o.rotarySpeed === 'SLOW' ? 'FAST' : 'STOP',
    }));

  const leslieMidi = useMidiControllable({
    explicitId: 'leslie.speed',
    label: 'Leslie Rotary Speed',
    kind: 'toggle',
    onTrigger: toggleLeslie,
  });

  const leslieMwMidi = useMidiControllable({
    explicitId: 'leslie.mw',
    label: 'Leslie ModWheel Switch',
    kind: 'toggle',
    onTrigger: () => setOrgan((o) => ({ ...o, leslieModWheel: !o.leslieModWheel })),
  });

  const sustMidi = useMidiControllable({
    explicitId: 'chA.sustped',
    label: 'Ch A Sustain Pedal',
    kind: 'toggle',
    onTrigger: () =>
      setOrgan((o) => ({ ...o, channelA: { ...o.channelA, sustainPedal: !o.channelA.sustainPedal } })),
  });

  const sustBMidi = useMidiControllable({
    explicitId: 'chB.sustped',
    label: 'Ch B Sustain Pedal',
    kind: 'toggle',
    onTrigger: () =>
      setOrgan((o) => ({
        ...o,
        channelB: { ...o.channelB, sustainPedal: !o.channelB.sustainPedal },
      })),
  });

  const pstickMidi = useMidiControllable({
    explicitId: 'chB.pstick',
    label: 'Ch B Pitch Stick',
    kind: 'toggle',
    onTrigger: () =>
      setOrgan((o) => ({ ...o, channelB: { ...o.channelB, pitchStick: !o.channelB.pitchStick } })),
  });

  return (
    <div className="w-full h-full min-w-0 rounded-lg border border-black/80 shadow-lg overflow-hidden stage-slate-panel flex flex-col">
      <SectionHeaderBar
        title="ORGAN"
        on={organ.on}
        onToggle={() => setOrgan((o) => ({ ...o, on: !o.on }))}
        fxFocus={organ.fxFocus}
        onToggleFxFocus={() => setOrgan((o) => ({ ...o, fxFocus: !o.fxFocus }))}
        rightBadge={headerBadge}
      />

      <div className="flex-1 min-w-0 min-h-0 p-1.5 flex gap-1.5">
        {/* Left: Channel A & B Faders + Preset Sync + Octave/Zone */}
        <div className="flex flex-col justify-between gap-1 w-[104px] shrink-0 border-r border-white/10 pr-1.5">
          <div className="flex items-start gap-2">
            <div className="flex flex-col items-center gap-1">
              <VerticalFader
                midiId="chA.level"
                label="CH A"
                value={organ.channelA.level}
                onChange={(v) => setOrgan((o) => ({ ...o, channelA: { ...o.channelA, level: v } }))}
                meterKey="organA"
                isOn={organ.on && organ.channelA.enabled}
                heightClass="h-14"
              />
              <button
                type="button"
                onClick={() => onSelectChannel('A')}
                title="Selecionar Canal A para escolher o tipo/timbre de Organ, oitava e zona"
                className={`flex items-center gap-1 text-[8px] font-bold px-1.5 py-0.5 rounded cursor-pointer leading-none ${
                  activeChannel === 'A'
                    ? 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/70'
                    : 'text-slate-300 hover:bg-white/5'
                }`}
              >
                <span>A</span>
                <LedDot active={activeChannel === 'A'} color="amber" size="xs" />
              </button>
              <HardwareButton
                midiId="chA.onoff"
                label="ON"
                variant="gray"
                size="xs"
                active={organ.channelA.enabled}
                ledColor="amber"
                onClick={() =>
                  setOrgan((o) => ({ ...o, channelA: { ...o.channelA, enabled: !o.channelA.enabled } }))
                }
              />
              <div className="relative" onContextMenu={sustMidi.handleContextMenu}>
                <MidiLearnTag
                  mapping={sustMidi.mapping}
                  isArmed={sustMidi.isArmed}
                  isLearnMode={sustMidi.isLearnMode}
                />
                <button
                  type="button"
                  onClick={(e) => {
                    if (sustMidi.handleLearnClick(e)) return;
                    setOrgan((o) => ({
                      ...o,
                      channelA: { ...o.channelA, sustainPedal: !o.channelA.sustainPedal },
                    }));
                  }}
                  className={`flex items-center gap-0.5 text-[7.5px] font-semibold text-slate-300 cursor-pointer px-0.5 rounded ${
                    sustMidi.isArmed ? 'ring-1 ring-amber-400 animate-pulse' : ''
                  }`}
                >
                  <LedDot active={organ.channelA.sustainPedal} color="red" size="xs" />
                  <span>SUST</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col items-center gap-1">
              <VerticalFader
                midiId="chB.level"
                label="CH B"
                value={organ.channelB.level}
                onChange={(v) => setOrgan((o) => ({ ...o, channelB: { ...o.channelB, level: v } }))}
                meterKey="organB"
                isOn={organ.on && organ.channelB.enabled}
                heightClass="h-14"
              />
              <button
                type="button"
                onClick={() => onSelectChannel('B')}
                title="Selecionar Canal B para escolher o tipo/timbre de Organ, oitava e zona"
                className={`flex items-center gap-1 text-[8px] font-bold px-1.5 py-0.5 rounded cursor-pointer leading-none ${
                  activeChannel === 'B'
                    ? 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/70'
                    : 'text-slate-300 hover:bg-white/5'
                }`}
              >
                <span>B</span>
                <LedDot active={activeChannel === 'B'} color="amber" size="xs" />
              </button>
              <HardwareButton
                midiId="chB.onoff"
                label="ON"
                variant="gray"
                size="xs"
                active={organ.channelB.enabled}
                ledColor="amber"
                onClick={() =>
                  setOrgan((o) => ({ ...o, channelB: { ...o.channelB, enabled: !o.channelB.enabled } }))
                }
              />
              <div className="flex items-center gap-1">
                <div className="relative" onContextMenu={sustBMidi.handleContextMenu}>
                  <MidiLearnTag
                    mapping={sustBMidi.mapping}
                    isArmed={sustBMidi.isArmed}
                    isLearnMode={sustBMidi.isLearnMode}
                  />
                  <button
                    type="button"
                    title="Sustain Pedal no Canal B"
                    onClick={(e) => {
                      if (sustBMidi.handleLearnClick(e)) return;
                      setOrgan((o) => ({
                        ...o,
                        channelB: { ...o.channelB, sustainPedal: !o.channelB.sustainPedal },
                      }));
                    }}
                    className={`flex items-center gap-0.5 text-[7px] font-semibold text-slate-300 cursor-pointer px-0.5 rounded ${
                      sustBMidi.isArmed ? 'ring-1 ring-amber-400 animate-pulse' : ''
                    }`}
                  >
                    <LedDot active={Boolean(organ.channelB.sustainPedal)} color="red" size="xs" />
                    <span>S</span>
                  </button>
                </div>
                <div className="relative" onContextMenu={pstickMidi.handleContextMenu}>
                  <MidiLearnTag
                    mapping={pstickMidi.mapping}
                    isArmed={pstickMidi.isArmed}
                    isLearnMode={pstickMidi.isLearnMode}
                  />
                  <button
                    type="button"
                    onClick={(e) => {
                      if (pstickMidi.handleLearnClick(e)) return;
                      setOrgan((o) => ({
                        ...o,
                        channelB: { ...o.channelB, pitchStick: !o.channelB.pitchStick },
                      }));
                    }}
                    className={`flex items-center gap-0.5 text-[7px] font-semibold text-slate-300 cursor-pointer px-0.5 rounded ${
                      pstickMidi.isArmed ? 'ring-1 ring-amber-400 animate-pulse' : ''
                    }`}
                  >
                    <LedDot active={organ.channelB.pitchStick} color="red" size="xs" />
                    <span>PST</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-1">
            <HardwareButton
              midiId="preset.sync"
              label="SYNC"
              size="xs"
              active={organ.presetSync}
              onClick={() => setOrgan((o) => ({ ...o, presetSync: !o.presetSync }))}
            />
            <HardwareButton
              midiId="pasta.organ"
              label="PASTA"
              size="xs"
              onClick={() => onOpenFolderBrowser('organ')}
            />
          </div>

          <OctaveZoneStrip
            octave={activeInfo.octaveShift}
            onOctaveChange={(oct) => updateChannelConfig(activeChannel, { octaveShift: oct })}
            kbZone={activeInfo.kbZone}
            onZoneChange={(z) => updateChannelConfig(activeChannel, { kbZone: z })}
          />
        </div>

        {/* Right: Top Controls + 9 Digital Drawbars */}
        <div className="flex-1 min-w-0 overflow-hidden flex flex-col justify-between gap-1">
          <div className="grid grid-cols-[minmax(0,1.12fr)_minmax(0,0.94fr)_minmax(0,0.92fr)_minmax(0,0.58fr)] gap-1">
            {/* ORGAN MODEL + LESLIE + MW */}
            <div className="min-w-0 border border-white/20 rounded p-1 bg-black/15 flex flex-col items-center justify-between gap-0.5">
              <div className="w-full flex items-center justify-between px-0.5">
                <span className="text-[8px] font-bold tracking-wider text-slate-200 uppercase leading-none">
                  MODEL
                </span>
                <span className="text-[7px] font-mono font-bold text-amber-300 uppercase leading-none">
                  CH {activeChannel}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-x-1 gap-y-0.5 text-[7px] font-semibold text-slate-200">
                {models.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() =>
                      updateChannelConfig(activeChannel, {
                        model: m,
                        timbreId: ORGAN_MODEL_TIMBRE_IDS[m],
                      })
                    }
                    className="flex items-center gap-0.5 hover:text-white cursor-pointer truncate"
                  >
                    <LedDot active={activeInfo.model === m} color="red" size="xs" />
                    <span className="truncate">{m}</span>
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-0.5">
                <HardwareButton
                  midiId="model.cycle"
                  title={`Organ Model (Canal ${activeChannel})`}
                  size="xs"
                  onClick={() => {
                    const idx = models.indexOf(activeInfo.model);
                    const nextModel = models[(idx + 1) % models.length];
                    updateChannelConfig(activeChannel, {
                      model: nextModel,
                      timbreId: ORGAN_MODEL_TIMBRE_IDS[nextModel],
                    });
                  }}
                />
                <div className="relative" onContextMenu={leslieMidi.handleContextMenu}>
                  <MidiLearnTag
                    mapping={leslieMidi.mapping}
                    isArmed={leslieMidi.isArmed}
                    isLearnMode={leslieMidi.isLearnMode}
                  />
                  <button
                    type="button"
                    onClick={(e) => {
                      if (leslieMidi.handleLearnClick(e)) return;
                      toggleLeslie();
                    }}
                    className={`w-[30px] text-center px-0.5 py-0.5 rounded text-[7px] font-mono font-bold border cursor-pointer ${
                      organ.rotarySpeed === 'FAST'
                        ? 'bg-red-600/80 border-red-400 text-white'
                        : organ.rotarySpeed === 'SLOW'
                        ? 'bg-amber-500/30 border-amber-400/60 text-amber-200'
                        : 'bg-black/40 border-white/20 text-slate-300'
                    } ${leslieMidi.isArmed ? 'ring-2 ring-amber-400 animate-pulse' : ''}`}
                  >
                    {organ.rotarySpeed}
                  </button>
                </div>
                <div className="relative" onContextMenu={leslieMwMidi.handleContextMenu}>
                  <MidiLearnTag
                    mapping={leslieMwMidi.mapping}
                    isArmed={leslieMwMidi.isArmed}
                    isLearnMode={leslieMwMidi.isLearnMode}
                  />
                  <button
                    type="button"
                    title="Controlar Leslie SLOW/FAST pelo Mod Wheel (CC1)"
                    onClick={(e) => {
                      if (leslieMwMidi.handleLearnClick(e)) return;
                      setOrgan((o) => ({ ...o, leslieModWheel: !o.leslieModWheel }));
                    }}
                    className={`px-1 py-0.5 rounded text-[6.5px] font-mono font-bold border cursor-pointer ${
                      organ.leslieModWheel
                        ? 'bg-sky-500/35 border-sky-400 text-sky-200'
                        : 'bg-black/40 border-white/15 text-slate-400 hover:text-slate-200'
                    } ${leslieMwMidi.isArmed ? 'ring-2 ring-amber-400 animate-pulse' : ''}`}
                  >
                    MW
                  </button>
                </div>
              </div>
            </div>

            {/* VIB / CHORUS */}
            <div className="min-w-0 border border-white/20 rounded p-1 bg-black/15 flex flex-col items-center justify-between gap-0.5">
              <span className="text-[8px] font-bold tracking-wider text-slate-200 uppercase leading-none">
                VIB/CHORUS
              </span>
              <div className="grid grid-cols-3 gap-x-1 gap-y-0.5 text-[7.5px] font-mono text-slate-200">
                {vibTypes.map((vt) => (
                  <button
                    key={vt}
                    type="button"
                    onClick={() => setOrgan((o) => ({ ...o, vibChorusType: vt }))}
                    className="flex items-center gap-0.5 cursor-pointer"
                  >
                    <LedDot active={organ.vibChorusType === vt} color="red" size="xs" />
                    <span>{vt}</span>
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1">
                <HardwareButton
                  midiId="vib.type"
                  title="Vib/Chorus Type"
                  size="xs"
                  onClick={() => {
                    const idx = vibTypes.indexOf(organ.vibChorusType);
                    setOrgan((o) => ({ ...o, vibChorusType: vibTypes[(idx + 1) % vibTypes.length] }));
                  }}
                />
                <HardwareButton
                  midiId="vib.on"
                  label="ON"
                  variant="gray"
                  size="xs"
                  active={organ.vibChorusOn}
                  ledColor="amber"
                  onClick={() => setOrgan((o) => ({ ...o, vibChorusOn: !o.vibChorusOn }))}
                />
              </div>
            </div>

            {/* PERCUSSION */}
            <div className="min-w-0 border border-white/20 rounded p-1 bg-black/15 flex flex-col items-center justify-between gap-0.5">
              <span className="text-[8px] font-bold tracking-wider text-slate-200 uppercase leading-none">
                PERCUSSION
              </span>
              <div className="flex items-center gap-0.5">
                <HardwareButton
                  midiId="perc.soft"
                  label="SFT"
                  size="xs"
                  active={organ.percussionSoft}
                  onClick={() => setOrgan((o) => ({ ...o, percussionSoft: !o.percussionSoft }))}
                />
                <HardwareButton
                  midiId="perc.fast"
                  label="FST"
                  size="xs"
                  active={organ.percussionFast}
                  onClick={() => setOrgan((o) => ({ ...o, percussionFast: !o.percussionFast }))}
                />
                <HardwareButton
                  midiId="perc.third"
                  label="3RD"
                  size="xs"
                  active={organ.percussionThird}
                  onClick={() => setOrgan((o) => ({ ...o, percussionThird: !o.percussionThird }))}
                />
              </div>
              <HardwareButton
                midiId="perc.on"
                label="ON"
                variant="gray"
                size="xs"
                active={organ.percussionOn}
                ledColor="amber"
                onClick={() => setOrgan((o) => ({ ...o, percussionOn: !o.percussionOn }))}
              />
            </div>

            {/* TUBE OVERDRIVE */}
            <div
              className={`min-w-0 border rounded p-1 bg-black/20 flex flex-col items-center justify-between gap-0.5 ${
                (organ.overdrive ?? 0) > 0.2 ? 'border-amber-400/50' : 'border-white/20'
              }`}
            >
              <span className="text-[7.5px] font-bold tracking-wider text-amber-200 uppercase leading-none">
                DRIVE
              </span>
              <RotaryKnob
                midiId="overdrive"
                label={`${(organ.overdrive ?? 0).toFixed(1)}`}
                size="xxs"
                value={organ.overdrive ?? 0}
                min={0}
                max={10}
                step={0.2}
                onChange={(v) => setOrgan((o) => ({ ...o, overdrive: v }))}
              />
            </div>
          </div>

          {/* 9 Interactive Digital LED Drawbars (Independent per Channel A / B) */}
          <div className="flex-1 min-h-0 flex flex-col bg-[#2a313b] rounded px-0.5 py-0.5 border border-black/70 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
            <div className="flex items-center justify-between px-1 pb-0.5 mb-0.5 border-b border-white/10 shrink-0">
              <span className="text-[6.5px] font-mono font-bold tracking-wider text-slate-400 uppercase leading-none">
                DRAWBARS
              </span>
              <span className="text-[6.5px] font-mono font-bold text-amber-300 uppercase leading-none">
                CH {activeChannel}
              </span>
            </div>
            <div className="flex-1 min-h-0 grid grid-cols-9 gap-0 items-stretch">
              {DRAWBAR_META.map((db, idx) => (
                <DrawbarUnit
                  key={idx}
                  index={idx}
                  topLabel={db.topLabel}
                  subLabel={db.subLabel}
                  foot={db.foot}
                  isWhite={db.isWhite}
                  value={activeInfo.drawbars[idx] ?? 0}
                  onChange={(val) => setDrawbar(idx, val)}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const DrawbarUnit: React.FC<{
  index: number;
  topLabel: string;
  subLabel: string;
  foot: string;
  isWhite: boolean;
  value: number; // 0..8
  onChange: (val: number) => void;
}> = React.memo(({ index, topLabel, subLabel, foot, isWhite, value, onChange }) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const lastEmittedRef = useRef(value);
  const rectRef = useRef<{ top: number; height: number } | null>(null);

  useEffect(() => {
    lastEmittedRef.current = value;
  }, [value]);

  const midi = useMidiControllable({
    explicitId: `drawbar.${index}`,
    label: `Drawbar ${foot} (${topLabel})`,
    kind: 'continuous',
    min: 0,
    max: 8,
    step: 1,
    onContinuous: onChange,
  });

  const calcFromY = (clientY: number) => {
    let rect = rectRef.current;
    if (!rect) {
      const el = trackRef.current;
      if (!el) return;
      const measured = el.getBoundingClientRect();
      rect = { top: measured.top, height: measured.height };
      rectRef.current = rect;
    }
    const travelStart = rect.top + rect.height * 0.02;
    const travelSpan = rect.height * 0.62;
    if (travelSpan <= 0) return;
    const rel = Math.max(0, Math.min(1, (clientY - travelStart) / travelSpan));
    const next = Math.round(rel * 8);
    if (next !== lastEmittedRef.current) {
      lastEmittedRef.current = next;
      onChange(next);
    }
  };

  return (
    <div
      onContextMenu={midi.handleContextMenu}
      className="relative flex flex-col items-center select-none h-full min-w-0"
    >
      <MidiLearnTag mapping={midi.mapping} isArmed={midi.isArmed} isLearnMode={midi.isLearnMode} />
      <div className="text-[6px] font-bold tracking-tight text-slate-100 leading-none text-center whitespace-nowrap">
        {topLabel}
      </div>
      <div className="text-[6px] font-mono text-slate-200 h-2 leading-none mt-0.5 text-center whitespace-nowrap">
        {subLabel}
      </div>

      <div
        ref={trackRef}
        data-drawbar="true"
        onPointerDown={(e) => {
          if (e.button === 2) return;
          if (midi.handleLearnClick(e)) return;
          e.preventDefault();
          const measured = (e.currentTarget as HTMLElement).getBoundingClientRect();
          rectRef.current = { top: measured.top, height: measured.height };
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          setDragging(true);
          calcFromY(e.clientY);
        }}
        onPointerMove={(e) => {
          if (dragging) calcFromY(e.clientY);
        }}
        onPointerUp={(e) => {
          if (dragging) {
            setDragging(false);
            rectRef.current = null;
            try {
              (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
            } catch {
              // ignore
            }
          }
        }}
        onPointerCancel={() => {
          setDragging(false);
          rectRef.current = null;
        }}
        title={`${foot}: ${value}/8 · Botão direito p/ mapear MIDI`}
        className={`relative w-full flex-1 min-h-[68px] mt-0.5 cursor-ns-resize touch-none rounded ${
          midi.isArmed
            ? 'ring-2 ring-amber-400 animate-pulse'
            : midi.isLearnMode && midi.mapping
            ? 'ring-2 ring-sky-400'
            : ''
        }`}
      >
        {/* Vertical dark drawbar mechanical slot aligned at top with LED housing */}
        <div className="absolute left-[30%] top-0 bottom-[8%] w-[3.5px] -translate-x-1/2 rounded-full bg-[#090b0e] shadow-[inset_0_1px_3px_rgba(0,0,0,1),0_0_0_0.5px_rgba(0,0,0,0.8)] pointer-events-none" />

        {/* Right light-silver framed 1..8 LED meter housing */}
        <div className="absolute right-0 top-0 w-[38%] h-[62%] bg-[#dce1e8] p-[1px] rounded-[1px] shadow-[0_1px_2px_rgba(0,0,0,0.6)] flex pointer-events-none">
          {/* Numbers 1..8 column on light silver strip */}
          <div className="w-[36%] h-full flex flex-col justify-between py-[1.5px] items-center">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((step) => (
              <span
                key={step}
                className="text-[4.8px] font-sans font-bold text-[#14171c] leading-none"
              >
                {step}
              </span>
            ))}
          </div>

          {/* Recessed dark LED window with 8 coral-red / charcoal LEDs */}
          <div className="flex-1 h-full bg-[#16181d] rounded-[1px] p-[1px] flex flex-col justify-between gap-[1.5px] shadow-[inset_0_1px_2px_rgba(0,0,0,0.95)]">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((step) => {
              const lit = step <= value;
              return (
                <span
                  key={step}
                  className={`w-full flex-1 rounded-[0.5px] border ${
                    lit
                      ? 'bg-gradient-to-b from-[#ff6178] via-[#ef3855] to-[#cc1f3b] border-[#ff8b9c]/45 shadow-[0_0_4px_rgba(244,63,94,0.85),inset_0_1px_0_rgba(255,255,255,0.45)]'
                      : 'bg-gradient-to-b from-[#34373e] to-[#23252a] border-black/60'
                  }`}
                />
              );
            })}
          </div>
        </div>

        {/* Custom Image Drawbar Handle */}
        <div
          style={{
            top: `calc(${(value / 8) * 62}%)`,
          }}
          className="absolute -left-[14%] w-[88%] h-[38%] z-10 flex items-start justify-start pointer-events-none"
        >
          <img
            src={
              isWhite
                ? '/assets/aistudio/alavanca_organ_branca_8f745a45.png'
                : '/assets/aistudio/alavanca_organ_preta_92e2bdcd.png'
            }
            alt={`Alavanca ${topLabel}`}
            draggable={false}
            className="w-full h-full object-contain object-left-top select-none pointer-events-none"
          />
        </div>
      </div>

      <span className="text-[7px] font-sans font-semibold text-slate-200 mt-0.5 leading-none whitespace-nowrap">
        {foot}
      </span>
    </div>
  );
});

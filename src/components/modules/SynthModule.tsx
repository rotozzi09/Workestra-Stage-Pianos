import React from 'react';
import { MidiLearnTag, useMidiControllable } from '../../context/MidiMappingContext';
import { SynthModuleState, TimbreFolderId, TimbreItem } from '../../types/workstation';
import {
  HardwareButton,
  LedDot,
  OctaveZoneStrip,
  RotaryKnob,
  SectionHeaderBar,
  VerticalFader,
} from '../hardware/HardwareControls';

interface SynthModuleProps {
  synth: SynthModuleState;
  setSynth: React.Dispatch<React.SetStateAction<SynthModuleState>>;
  timbres: TimbreItem[];
  activeLayer: 'A' | 'B' | 'C';
  onSelectLayer: (layer: 'A' | 'B' | 'C') => void;
  onOpenFolderBrowser: (folderId: TimbreFolderId) => void;
}

const WAVEFORMS: SynthModuleState['waveform'][] = [
  'Super Saw',
  'Sawtooth',
  'Square',
  'Pulse 25%',
  'Triangle',
  'Sine FM',
  'Sample',
];

const WAVEFORM_CAT_MAP: Record<SynthModuleState['waveform'], string> = {
  'Super Saw': 'SUPER',
  Sawtooth: 'ANALOG',
  Square: 'PULSE',
  'Pulse 25%': 'PULSE',
  Triangle: 'CLASSIC',
  'Sine FM': 'FM',
  Sample: 'SMPL',
};

export const SynthModule: React.FC<SynthModuleProps> = ({
  synth,
  setSynth,
  timbres,
  activeLayer,
  onSelectLayer,
  onOpenFolderBrowser,
}) => {
  const synthTimbres = timbres.filter((t) => t.folderId === 'synth');
  const layerKey: 'channelA' | 'channelB' | 'channelC' =
    activeLayer === 'A' ? 'channelA' : activeLayer === 'B' ? 'channelB' : 'channelC';

  const getLayerInfo = (k: 'channelA' | 'channelB' | 'channelC') => {
    const chSt = synth[k];
    const timbreId = chSt.timbreId !== undefined ? chSt.timbreId : k === 'channelA' ? synth.timbreId : '';
    const mode = chSt.mode ?? (k === 'channelA' ? synth.mode : 'SAMPLES');
    const waveform = chSt.waveform ?? (k === 'channelA' ? synth.waveform : 'Sample');
    const waveformCategory =
      chSt.waveformCategory ?? (k === 'channelA' ? synth.waveformCategory : WAVEFORM_CAT_MAP[waveform]);
    const octaveShift = chSt.octaveShift ?? synth.octaveShift;
    const kbZone = chSt.kbZone ?? synth.kbZone;
    const timbre = synthTimbres.find((t) => t.id === timbreId);
    return { chSt, timbreId, timbre, mode, waveform, waveformCategory, octaveShift, kbZone };
  };

  const activeInfo = getLayerInfo(layerKey);
  const currentTimbre = activeInfo.timbre;

  const updateActiveLayer = (patch: Partial<SynthModuleState['channelA']>) => {
    setSynth((s) => ({
      ...s,
      ...(activeLayer === 'A'
        ? {
            ...(patch.timbreId !== undefined ? { timbreId: patch.timbreId } : {}),
            ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
            ...(patch.waveform !== undefined ? { waveform: patch.waveform } : {}),
            ...(patch.waveformCategory !== undefined
              ? { waveformCategory: patch.waveformCategory }
              : {}),
            ...(patch.octaveShift !== undefined ? { octaveShift: patch.octaveShift } : {}),
            ...(patch.kbZone !== undefined ? { kbZone: patch.kbZone } : {}),
          }
        : {}),
      [layerKey]: {
        ...s[layerKey],
        ...patch,
      },
    }));
  };

  const headerBadge = (() => {
    const parts: string[] = [];
    for (const [lbl, k] of [
      ['A', 'channelA'],
      ['B', 'channelB'],
      ['C', 'channelC'],
    ] as const) {
      const info = getLayerInfo(k);
      if (!info.chSt.enabled && !info.timbre && info.mode !== 'ANALOG') continue;
      if (info.timbre) parts.push(`${lbl}:${info.timbre.name}`);
      else if (info.mode === 'ANALOG' || info.waveform !== 'Sample') parts.push(`${lbl}:${info.waveform}`);
    }
    return parts.length > 0 ? parts.join(' · ') : 'SEM TIMBRE';
  })();

  const cycleWaveform = (dir: 1 | -1) => {
    const idx = WAVEFORMS.indexOf(activeInfo.waveform);
    const next = WAVEFORMS[(idx + dir + WAVEFORMS.length) % WAVEFORMS.length];
    updateActiveLayer({
      waveform: next,
      waveformCategory: WAVEFORM_CAT_MAP[next],
      mode: next === 'Sample' ? 'SAMPLES' : activeInfo.mode === 'SAMPLES' ? 'ANALOG' : activeInfo.mode,
    });
  };

  const resetSoundInit = () => {
    setSynth((s) => ({
      ...s,
      waveform: 'Sawtooth',
      waveformCategory: 'ANALOG',
      detune: 0,
      filterFreq: 8.5,
      filterRes: 0.5,
      filterEnvAmt: 0,
      filterKeyTrack: false,
      subLevel: 0,
      noiseMode: 'OFF',
      lfoModAmt: 0,
      unison: 0,
      glide: 0,
    }));
  };

  const subMidi = useMidiControllable({
    explicitId: 'osc.sub',
    label: 'Sub Oscillator (-1 Oct)',
    kind: 'continuous',
    min: 0,
    max: 10,
    step: 1,
    onContinuous: (v) => setSynth((s) => ({ ...s, subLevel: v })),
  });

  const noiseMidi = useMidiControllable({
    explicitId: 'osc.noise',
    label: 'Synth Noise Generator',
    kind: 'toggle',
    onTrigger: () =>
      setSynth((s) => {
        const order: Array<'OFF' | 'WHT' | 'PNK'> = ['OFF', 'WHT', 'PNK'];
        const cur = s.noiseMode ?? 'OFF';
        return { ...s, noiseMode: order[(order.indexOf(cur) + 1) % order.length] };
      }),
  });

  const filterKbdMidi = useMidiControllable({
    explicitId: 'filter.kbd',
    label: 'Filter Key Tracking',
    kind: 'toggle',
    onTrigger: () => setSynth((s) => ({ ...s, filterKeyTrack: !s.filterKeyTrack })),
  });

  return (
    <div className="w-full h-full min-w-0 rounded-lg border border-black/80 shadow-lg overflow-hidden stage-slate-panel flex flex-col">
      <SectionHeaderBar
        title="SYNTH / LEAD"
        on={synth.on}
        onToggle={() => setSynth((s) => ({ ...s, on: !s.on }))}
        fxFocus={synth.fxFocus}
        onToggleFxFocus={() => setSynth((s) => ({ ...s, fxFocus: !s.fxFocus }))}
        solo={synth.solo}
        onToggleSolo={() => setSynth((s) => ({ ...s, solo: !s.solo }))}
        rightBadge={headerBadge}
      />

      <div className="flex-1 min-w-0 min-h-0 p-1.5 flex gap-1.5">
        {/* LEFT: 3 Channel Faders (A, B, C) + PULSE/HOLD/ARP + Octave/Zone */}
        <div className="flex flex-col justify-between items-center gap-1 shrink-0 border-r border-white/10 pr-1.5 w-[124px]">
          <div className="grid grid-cols-3 gap-0.5 w-full justify-items-center">
            {(
              [
                { key: 'channelA', label: 'A', sub: 'SUST', meter: 'synthA' },
                { key: 'channelB', label: 'B', sub: 'PSTK', meter: 'synthB' },
                { key: 'channelC', label: 'C', sub: 'PAN', meter: 'synthC' },
              ] as const
            ).map((ch) => {
              const st = synth[ch.key];
              return (
                <div key={ch.key} className="flex flex-col items-center gap-1 min-w-0">
                  <VerticalFader
                    midiId={`${ch.key}.level`}
                    label={ch.label}
                    value={st.level}
                    onChange={(v) =>
                      setSynth((s) => ({ ...s, [ch.key]: { ...s[ch.key], level: v } }))
                    }
                    meterKey={ch.meter}
                    isOn={synth.on && st.enabled}
                    heightClass="h-14"
                  />
                  <button
                    type="button"
                    onClick={() => onSelectLayer(ch.label)}
                    title={`Selecionar Camada ${ch.label}: o LED aceso indica onde o timbre será carregado`}
                    className={`text-[8px] font-bold flex items-center gap-0.5 leading-none px-1 py-0.5 rounded cursor-pointer transition-colors ${
                      activeLayer === ch.label
                        ? 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/70'
                        : 'text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    <span>{ch.label}</span>
                    <LedDot active={activeLayer === ch.label} color="amber" size="xs" />
                  </button>
                  <HardwareButton
                    midiId={`${ch.key}.onoff`}
                    label="ON"
                    variant="gray"
                    size="xs"
                    active={st.enabled}
                    ledColor="amber"
                    onClick={() =>
                      setSynth((s) => ({
                        ...s,
                        [ch.key]: { ...s[ch.key], enabled: !s[ch.key].enabled },
                      }))
                    }
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setSynth((s) => {
                        if (ch.key === 'channelA') {
                          return {
                            ...s,
                            channelA: { ...s.channelA, sustainPedal: !s.channelA.sustainPedal },
                          };
                        }
                        if (ch.key === 'channelB') {
                          return {
                            ...s,
                            channelB: { ...s.channelB, pitchStick: !s.channelB.pitchStick },
                          };
                        }
                        const nextPan =
                          s.channelC.pan === 0 ? -35 : s.channelC.pan < 0 ? 35 : 0;
                        return {
                          ...s,
                          channelC: { ...s.channelC, pan: nextPan },
                        };
                      })
                    }
                    title={
                      ch.key === 'channelA'
                        ? 'Habilitar Sustain Pedal no Canal A'
                        : ch.key === 'channelB'
                        ? 'Habilitar Pitch Stick no Canal B'
                        : `Pan do Canal C (${st.pan === 0 ? 'Centro' : st.pan < 0 ? 'Esquerda' : 'Direita'})`
                    }
                    className="flex items-center gap-0.5 text-[7px] font-semibold text-slate-300 cursor-pointer whitespace-nowrap"
                  >
                    <LedDot
                      active={
                        ch.key === 'channelA'
                          ? st.sustainPedal
                          : ch.key === 'channelB'
                          ? st.pitchStick
                          : st.pan !== 0
                      }
                      color="red"
                      size="xs"
                    />
                    <span>
                      {ch.key === 'channelC'
                        ? st.pan === 0
                          ? 'PAN'
                          : st.pan < 0
                          ? 'PAN:L'
                          : 'PAN:R'
                        : ch.sub}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>

          {/* PULSE + HOLD + ARP grouped cleanly */}
          <div className="flex flex-col items-center justify-center gap-1 w-full rounded bg-black/25 border border-white/10 px-1 py-1">
            <RotaryKnob
              midiId="synth.pulse"
              label="PULSE"
              subLabel="SYNTH"
              size="xs"
              value={synth.pulse ?? synth.channelB?.pulse ?? 0}
              min={0}
              max={10}
              step={0.1}
              defaultValue={0}
              onChange={(v) =>
                setSynth((s) => ({
                  ...s,
                  pulse: v,
                  channelB: { ...s.channelB, pulse: v },
                }))
              }
            />

            <div className="w-full pt-1 border-t border-white/10 flex items-center justify-evenly gap-1">
              <HardwareButton
                midiId="kb.hold"
                label="HOLD"
                size="xs"
                redFrame
                active={synth.kbHold}
                onClick={() => setSynth((s) => ({ ...s, kbHold: !s.kbHold }))}
              />
              <HardwareButton
                midiId="arp.run"
                label="ARP"
                variant="red"
                size="xs"
                active={synth.arpRun}
                onClick={() =>
                  setSynth((s) => ({
                    ...s,
                    arpRun: !s.arpRun,
                    arpMode: !s.arpRun ? 'ARP' : 'POLY',
                  }))
                }
              />
            </div>
          </div>

          <OctaveZoneStrip
            octave={activeInfo.octaveShift}
            onOctaveChange={(oct) => updateActiveLayer({ octaveShift: oct })}
            kbZone={activeInfo.kbZone}
            onZoneChange={(z) => updateActiveLayer({ kbZone: z })}
          />
        </div>

        {/* CENTER + RIGHT: Proportional rows filling the chassis cleanly */}
        <div className="flex-1 min-w-0 overflow-hidden flex flex-col gap-1">
          {/* Row 1: Wide OLED Display + MODE */}
          <div className="flex-[1.04] min-h-[78px] min-w-0 flex items-stretch gap-1.5">
            <div className="flex-1 min-w-0 stage-oled-screen rounded px-2 py-1 border border-black flex flex-col justify-between">
              <div className="h-[18px] flex items-center justify-center bg-sky-300/85 text-[#070b10] font-mono font-bold text-[9px] text-center rounded-[2px] tracking-wider px-1.5 min-w-0 overflow-hidden">
                <span className="truncate">
                  CAMADA {activeLayer} ·{' '}
                  {currentTimbre
                    ? currentTimbre.name.toUpperCase()
                    : activeInfo.mode === 'ANALOG' || activeInfo.waveform !== 'Sample'
                    ? activeInfo.waveform.toUpperCase()
                    : 'SEM TIMBRE CARREGADO'}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 my-auto py-0.5 min-w-0">
                <div className="min-w-0 flex-1 overflow-hidden">
                  <div className="font-mono text-sm font-bold text-white leading-tight truncate">
                    {currentTimbre || activeInfo.mode === 'ANALOG' || activeInfo.waveform !== 'Sample'
                      ? activeInfo.waveform
                      : 'AMOSTRAS EXTERNAS'}
                  </div>
                  <div className="font-mono text-[9.5px] text-sky-200/90 tabular-nums mt-0.5">
                    DETUNE: {synth.detune.toFixed(1)} · {activeInfo.mode} · {activeInfo.waveformCategory}
                  </div>
                </div>

                {/* Pixel-art Waveform Preview */}
                <svg width="74" height="28" viewBox="0 0 72 34" className="shrink-0">
                  {activeInfo.waveform === 'Square' || activeInfo.waveform === 'Pulse 25%' ? (
                    <polyline
                      points="4,26 4,8 22,8 22,26 40,26 40,8 58,8 58,26 68,26"
                      fill="none"
                      stroke="#93c5fd"
                      strokeWidth="2.4"
                    />
                  ) : activeInfo.waveform === 'Triangle' || activeInfo.waveform === 'Sine FM' ? (
                    <polyline
                      points="4,17 18,6 36,28 54,6 68,17"
                      fill="none"
                      stroke="#93c5fd"
                      strokeWidth="2.4"
                    />
                  ) : (
                    <>
                      <polyline
                        points="6,28 24,10 24,28 42,10 42,28 60,10 60,28"
                        fill="none"
                        stroke="#93c5fd"
                        strokeWidth="2.1"
                      />
                      <polyline
                        points="10,24 28,6 28,24 46,6 46,24 64,6 64,24"
                        fill="none"
                        stroke="#60a5fa"
                        strokeWidth="1.4"
                        opacity="0.7"
                      />
                    </>
                  )}
                </svg>
              </div>

              <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-1 text-center font-mono text-[7.5px]">
                {(
                  [
                    { lbl: 'A', key: 'channelA' },
                    { lbl: 'B', key: 'channelB' },
                    { lbl: 'C', key: 'channelC' },
                  ] as const
                ).map((item) => {
                  const info = getLayerInfo(item.key);
                  const isSel = activeLayer === item.lbl;
                  const shortLabel = info.timbre
                    ? info.timbre.name
                    : info.mode === 'ANALOG' || info.waveform !== 'Sample'
                    ? info.waveform
                    : '---';
                  return (
                    <button
                      key={item.lbl}
                      type="button"
                      onClick={() => onSelectLayer(item.lbl)}
                      title={`Camada ${item.lbl}: ${shortLabel}`}
                      className={`rounded py-0.5 px-1 flex items-center gap-1 min-w-0 cursor-pointer border transition-colors ${
                        isSel
                          ? 'border-amber-400 bg-sky-400/20 text-white font-bold'
                          : 'border-sky-300/30 text-sky-200/80 hover:border-sky-300/60'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          info.chSt.enabled ? 'bg-amber-400 shadow-[0_0_4px_#fbbf24]' : 'bg-slate-600'
                        }`}
                      />
                      <span className="truncate">
                        {item.lbl}:{shortLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* MODE directly beside the OLED */}
            <div className="w-[60px] shrink-0 rounded bg-[#9aa7b6] text-[#171d26] p-1.5 flex flex-col items-center justify-between border border-black/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)]">
              <span className="text-[7px] font-extrabold tracking-wider">MODE</span>
              <div className="w-full flex flex-col gap-1 my-auto">
                {(
                  [
                    { id: 'SAMPLES', short: 'SMPL' },
                    { id: 'ANALOG', short: 'ANLG' },
                    { id: 'EXTERN', short: 'EXTN' },
                  ] as const
                ).map((m) => (
                  <div key={m.id} className="flex items-center justify-between w-full px-0.5 text-[6.5px] font-bold">
                    <LedDot active={activeInfo.mode === m.id} color="red" size="xs" />
                    <span>{m.short}</span>
                  </div>
                ))}
              </div>
              <HardwareButton
                midiId="mode.cycle"
                title={`Synth Mode (Camada ${activeLayer})`}
                size="xs"
                onClick={() => {
                  const order: SynthModuleState['mode'][] = ['SAMPLES', 'ANALOG', 'EXTERN'];
                  const nextMode = order[(order.indexOf(activeInfo.mode) + 1) % 3];
                  updateActiveLayer({
                    mode: nextMode,
                    ...(nextMode === 'ANALOG' && activeInfo.waveform === 'Sample'
                      ? { waveform: 'Sawtooth', waveformCategory: 'ANALOG' }
                      : nextMode === 'SAMPLES'
                      ? { waveform: 'Sample', waveformCategory: 'SMPL' }
                      : {}),
                  });
                }}
              />
            </div>
          </div>

          {/* Row 2: Left (DETUNE/TIMBRE/WAVE/INIT/PASTA + VOICE/VIBRATO) | Right (ARP/GATE) */}
          <div className="flex-[1.12] min-w-0 min-h-0 grid grid-cols-[minmax(0,1.52fr)_minmax(0,1fr)] gap-1 items-stretch">
            <div className="min-w-0 flex flex-col gap-1 h-full">
              {/* Encoders + INIT + PASTA (aligned on baseline) */}
              <div className="flex-1 min-h-0 flex items-end justify-between gap-1 border border-white/15 rounded px-1.5 py-1 bg-black/20">
                <RotaryKnob
                  midiId="osc.detune"
                  label="DETUNE"
                  size="xxs"
                  value={synth.detune}
                  min={0}
                  max={10}
                  step={0.1}
                  onChange={(v) => setSynth((s) => ({ ...s, detune: v }))}
                />
                <RotaryKnob
                  midiId="osc.timbre"
                  label="TIMBRE"
                  size="xxs"
                  value={Math.max(0, synthTimbres.findIndex((t) => t.id === activeInfo.timbreId))}
                  min={0}
                  max={Math.max(1, synthTimbres.length - 1)}
                  step={1}
                  onChange={(v) => {
                    const item = synthTimbres[Math.round(v)];
                    if (item) {
                      updateActiveLayer({
                        timbreId: item.id,
                        enabled: true,
                        mode: 'SAMPLES',
                        waveform: 'Sample',
                        waveformCategory: 'SMPL',
                      });
                    }
                  }}
                />
                <RotaryKnob
                  midiId="osc.wave"
                  label="WAVE"
                  size="xxs"
                  value={WAVEFORMS.indexOf(activeInfo.waveform)}
                  min={0}
                  max={WAVEFORMS.length - 1}
                  step={1}
                  onChange={(v) => {
                    const next = WAVEFORMS[Math.round(v)];
                    if (next) {
                      updateActiveLayer({
                        waveform: next,
                        waveformCategory: WAVEFORM_CAT_MAP[next],
                        mode:
                          next === 'Sample'
                            ? 'SAMPLES'
                            : activeInfo.mode === 'SAMPLES'
                            ? 'ANALOG'
                            : activeInfo.mode,
                      });
                    }
                  }}
                />
                <HardwareButton midiId="sound.init" label="INIT" size="xs" redFrame onClick={resetSoundInit} />
                <HardwareButton
                  midiId="pasta.synth"
                  label="PASTA"
                  size="xs"
                  onClick={() => onOpenFolderBrowser('synth')}
                />
              </div>

              {/* VOICE + VIBRATO */}
              <div className="flex-1 min-h-0 grid grid-cols-2 gap-1.5">
                <div className="border border-white/15 rounded px-2 py-1 bg-black/20 flex items-center justify-around gap-1 min-w-0">
                  <div className="flex flex-col items-center justify-center gap-1 w-[38px] shrink-0">
                    <span className="text-[7px] font-bold text-slate-200 leading-none tracking-wide w-full text-center">
                      {synth.voiceMode}
                    </span>
                    <HardwareButton
                      midiId="voice.mode"
                      title="Voice Mode"
                      size="xs"
                      onClick={() =>
                        setSynth((s) => ({
                          ...s,
                          voiceMode:
                            s.voiceMode === 'POLY' ? 'MONO' : s.voiceMode === 'MONO' ? 'LEGATO' : 'POLY',
                        }))
                      }
                    />
                  </div>
                  <RotaryKnob
                    midiId="voice.glide"
                    label="GLIDE"
                    size="xxs"
                    value={synth.glide}
                    min={0}
                    max={10}
                    step={0.2}
                    onChange={(v) => setSynth((s) => ({ ...s, glide: v }))}
                  />
                </div>

                <div className="border border-white/15 rounded px-1.5 py-1 bg-black/20 flex flex-col items-center justify-between min-w-0">
                  <span className="text-[7px] font-bold text-slate-200 leading-none tracking-wider">VIBRATO</span>
                  <div className="w-full flex items-center justify-around text-[6.5px] font-semibold text-slate-300">
                    {(['WHL', 'DLY', 'ON'] as const).map((v) => (
                      <span key={v} className="flex items-center gap-0.5">
                        <LedDot active={synth.vibratoMode === v} color="red" size="xs" />
                        {v}
                      </span>
                    ))}
                  </div>
                  <HardwareButton
                    midiId="vibrato.cycle"
                    title="Vibrato Mode"
                    size="xs"
                    onClick={() => {
                      const opts: SynthModuleState['vibratoMode'][] = ['OFF', 'WHL', 'DLY', 'ON'];
                      setSynth((s) => ({
                        ...s,
                        vibratoMode: opts[(opts.indexOf(s.vibratoMode) + 1) % opts.length],
                      }));
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Right: ARPEGGIATOR / GATE */}
            <div className="min-w-0 h-full border border-white/15 rounded px-2 py-1.5 bg-black/20 flex flex-col justify-between">
              <div className="text-[7.5px] font-bold text-slate-200 text-center tracking-wider leading-none">
                ARP / GATE
              </div>
              <div className="flex-1 flex items-center justify-around gap-1">
                <RotaryKnob
                  midiId="arp.rate"
                  label="RATE"
                  size="xxs"
                  value={synth.arpRate}
                  min={0}
                  max={10}
                  step={0.2}
                  onChange={(v) => setSynth((s) => ({ ...s, arpRate: v }))}
                />
                <div className="flex flex-col items-center gap-1 min-w-0">
                  <div className="flex flex-col items-center gap-0.5 text-[6.5px] font-bold text-slate-300 leading-none">
                    <span className="flex items-center gap-1">
                      <span>PLY</span>
                      <LedDot active={!synth.arpRun} color="red" size="xs" />
                    </span>
                    <span className="flex items-center gap-1">
                      <span>ARP</span>
                      <LedDot active={synth.arpRun} color="red" size="xs" />
                    </span>
                  </div>
                  <HardwareButton
                    midiId="arp.pattern"
                    label={synth.arpPattern}
                    size="xs"
                    className="w-[44px]"
                    onClick={() => {
                      const pats: SynthModuleState['arpPattern'][] = ['UP', 'DOWN', 'UP/DN', 'RANDOM'];
                      setSynth((s) => ({
                        ...s,
                        arpMode: 'ARP',
                        arpPattern: pats[(pats.indexOf(s.arpPattern) + 1) % pats.length],
                      }));
                    }}
                  />
                </div>
                <RotaryKnob
                  midiId="arp.range"
                  label="RNG"
                  size="xxs"
                  redRing
                  value={synth.arpRange}
                  min={1}
                  max={4}
                  step={1}
                  onChange={(v) => setSynth((s) => ({ ...s, arpRange: Math.round(v) as 1 | 2 | 3 | 4 }))}
                />
              </div>
            </div>
          </div>

          {/* Row 3: Bottom Steel-Blue Sub-Panels: LFO | OSCILLATORS | FILTER | AMP + UNISON */}
          <div className="flex-[0.86] min-w-0 min-h-[62px] grid grid-cols-[minmax(0,1.22fr)_minmax(0,0.86fr)_minmax(0,1.34fr)_minmax(0,0.64fr)] gap-1 items-stretch">
            {/* LFO */}
            <div className="min-w-0 overflow-hidden rounded bg-[#9aa7b6] text-[#171d26] p-1 border border-black/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)] flex flex-col justify-between">
              <div className="flex items-center justify-between px-0.5">
                <span className="text-[7px] font-extrabold tracking-wider">LFO</span>
                <span className="text-[6.5px] font-mono font-bold">{synth.lfoWaveform}</span>
              </div>
              <div className="flex-1 flex items-center justify-evenly gap-0.5 min-w-0">
                <HardwareButton
                  midiId="lfo.wf"
                  label="WF"
                  size="xs"
                  redFrame
                  darkLabel
                  onClick={() => {
                    const wf: SynthModuleState['lfoWaveform'][] = ['TRI', 'SAW', 'SQR', 'S&H'];
                    setSynth((s) => ({ ...s, lfoWaveform: wf[(wf.indexOf(s.lfoWaveform) + 1) % wf.length] }));
                  }}
                />
                <RotaryKnob
                  midiId="lfo.rate"
                  label="RATE"
                  size="xxs"
                  darkLabel
                  value={synth.lfoRate}
                  min={0}
                  max={10}
                  step={0.2}
                  onChange={(v) => setSynth((s) => ({ ...s, lfoRate: v }))}
                />
                <RotaryKnob
                  midiId="lfo.mod"
                  label="MOD"
                  size="xxs"
                  darkLabel
                  value={synth.lfoModAmt}
                  min={0}
                  max={10}
                  step={0.2}
                  onChange={(v) => setSynth((s) => ({ ...s, lfoModAmt: v }))}
                />
              </div>
            </div>

            {/* OSCILLATORS */}
            <div className="min-w-0 overflow-hidden rounded bg-[#9aa7b6] text-[#171d26] p-1 border border-black/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)] flex flex-col justify-between">
              <div className="flex items-center justify-between px-0.5">
                <span className="text-[7px] font-extrabold tracking-wider">OSC</span>
                <button
                  type="button"
                  onClick={() => cycleWaveform(1)}
                  className="text-[6.5px] font-mono font-bold underline cursor-pointer"
                >
                  NEXT
                </button>
              </div>
              <div className="flex-1 flex items-center justify-evenly gap-0.5 min-w-0">
                <RotaryKnob
                  midiId="osc.ctrl"
                  label="CTRL"
                  size="xxs"
                  darkLabel
                  value={synth.oscCtrl}
                  min={0}
                  max={10}
                  step={0.2}
                  onChange={(v) => setSynth((s) => ({ ...s, oscCtrl: v }))}
                />
                <RotaryKnob
                  midiId="osc.env"
                  label="ENV"
                  size="xxs"
                  darkLabel
                  bipolar
                  value={synth.oscEnvAmt}
                  min={-10}
                  max={10}
                  step={0.5}
                  onChange={(v) => setSynth((s) => ({ ...s, oscEnvAmt: v }))}
                />
              </div>
              <div className="flex items-center justify-between gap-1 px-0.5 pt-0.5 border-t border-black/15">
                <div className="relative" onContextMenu={subMidi.handleContextMenu}>
                  <MidiLearnTag
                    mapping={subMidi.mapping}
                    isArmed={subMidi.isArmed}
                    isLearnMode={subMidi.isLearnMode}
                  />
                  <button
                    type="button"
                    title="Sub-Oscilador -1 Oitava (clique alterna 0/4/7/10 · duplo clique zera)"
                    onClick={(e) => {
                      if (subMidi.handleLearnClick(e)) return;
                      setSynth((s) => {
                        const steps = [0, 4, 7, 10];
                        const cur = s.subLevel ?? 0;
                        const next = steps.find((v) => v > cur) ?? 0;
                        return { ...s, subLevel: next };
                      });
                    }}
                    onDoubleClick={() => setSynth((s) => ({ ...s, subLevel: 0 }))}
                    className={`px-1 py-0 rounded text-[6.5px] font-mono font-bold border cursor-pointer ${
                      (synth.subLevel ?? 0) > 0
                        ? 'bg-[#1e293b] border-amber-500 text-amber-300'
                        : 'bg-black/15 border-black/25 text-[#171d26]/80 hover:bg-black/25'
                    } ${subMidi.isArmed ? 'ring-1 ring-amber-400 animate-pulse' : ''}`}
                  >
                    SUB {(synth.subLevel ?? 0) > 0 ? Math.round(synth.subLevel ?? 0) : ''}
                  </button>
                </div>
                <div className="relative" onContextMenu={noiseMidi.handleContextMenu}>
                  <MidiLearnTag
                    mapping={noiseMidi.mapping}
                    isArmed={noiseMidi.isArmed}
                    isLearnMode={noiseMidi.isLearnMode}
                  />
                  <button
                    type="button"
                    title="Gerador de Ruído (OFF -> WHITE -> PINK)"
                    onClick={(e) => {
                      if (noiseMidi.handleLearnClick(e)) return;
                      setSynth((s) => {
                        const order: Array<'OFF' | 'WHT' | 'PNK'> = ['OFF', 'WHT', 'PNK'];
                        const cur = s.noiseMode ?? 'OFF';
                        return { ...s, noiseMode: order[(order.indexOf(cur) + 1) % order.length] };
                      });
                    }}
                    className={`px-1 py-0 rounded text-[6.5px] font-mono font-bold border cursor-pointer ${
                      (synth.noiseMode ?? 'OFF') !== 'OFF'
                        ? 'bg-[#1e293b] border-sky-400 text-sky-300'
                        : 'bg-black/15 border-black/25 text-[#171d26]/80 hover:bg-black/25'
                    } ${noiseMidi.isArmed ? 'ring-1 ring-amber-400 animate-pulse' : ''}`}
                  >
                    {synth.noiseMode && synth.noiseMode !== 'OFF' ? synth.noiseMode : 'NSE'}
                  </button>
                </div>
              </div>
            </div>

            {/* FILTER */}
            <div className="min-w-0 overflow-hidden rounded bg-[#9aa7b6] text-[#171d26] p-1 border border-black/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)] flex flex-col justify-between">
              <div className="flex items-center justify-between gap-1 px-0.5">
                <span className="text-[7px] font-extrabold tracking-wider shrink-0">FLT</span>
                <div className="flex items-center gap-1 shrink-0">
                  <div className="relative" onContextMenu={filterKbdMidi.handleContextMenu}>
                    <MidiLearnTag
                      mapping={filterKbdMidi.mapping}
                      isArmed={filterKbdMidi.isArmed}
                      isLearnMode={filterKbdMidi.isLearnMode}
                    />
                    <button
                      type="button"
                      onClick={(e) => {
                        if (filterKbdMidi.handleLearnClick(e)) return;
                        setSynth((s) => ({ ...s, filterKeyTrack: !s.filterKeyTrack }));
                      }}
                      title="Keyboard Tracking no Corte do Filtro (abre o filtro nas notas agudas)"
                      className={`px-1 py-0 rounded text-[6px] font-mono font-bold border cursor-pointer shrink-0 ${
                        synth.filterKeyTrack
                          ? 'bg-[#1e293b] border-amber-400 text-amber-300'
                          : 'bg-black/15 border-black/25 text-[#171d26]/70 hover:bg-black/25'
                      } ${filterKbdMidi.isArmed ? 'ring-1 ring-amber-400 animate-pulse' : ''}`}
                    >
                      KBD
                    </button>
                  </div>
                  <FilterOnToggle
                    active={synth.filterOn}
                    onToggle={() => setSynth((s) => ({ ...s, filterOn: !s.filterOn }))}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const ft: SynthModuleState['filterType'][] = ['LP24', 'LP12', 'HP24', 'BP12'];
                      setSynth((s) => ({ ...s, filterType: ft[(ft.indexOf(s.filterType) + 1) % ft.length] }));
                    }}
                    title="Tipo de Filtro (clique para alternar)"
                    className="text-[6.5px] font-mono font-bold underline cursor-pointer shrink-0"
                  >
                    {synth.filterType}
                  </button>
                </div>
              </div>
              <div className="flex-1 flex items-center justify-evenly gap-0.5 min-w-0">
                <RotaryKnob
                  midiId="filter.freq"
                  label="FREQ"
                  size="xxs"
                  darkLabel
                  value={synth.filterFreq}
                  min={0}
                  max={10}
                  step={0.1}
                  onChange={(v) => setSynth((s) => ({ ...s, filterFreq: v }))}
                />
                <RotaryKnob
                  midiId="filter.res"
                  label="RES"
                  size="xxs"
                  darkLabel
                  value={synth.filterRes}
                  min={0}
                  max={10}
                  step={0.1}
                  onChange={(v) => setSynth((s) => ({ ...s, filterRes: v }))}
                />
                <RotaryKnob
                  midiId="filter.env"
                  label="ENV"
                  size="xxs"
                  darkLabel
                  value={synth.filterEnvAmt}
                  min={0}
                  max={10}
                  step={0.2}
                  onChange={(v) => setSynth((s) => ({ ...s, filterEnvAmt: v }))}
                />
              </div>
            </div>

            {/* AMP + UNISON */}
            <div className="min-w-0 overflow-hidden rounded bg-[#9aa7b6] text-[#171d26] p-1 border border-black/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)] flex flex-col justify-evenly">
              <div className="flex flex-col items-center gap-0.5 min-w-0">
                <span className="text-[6.5px] font-extrabold tracking-tight leading-none whitespace-nowrap w-full text-center truncate">
                  AMP:{synth.ampEnvelope}
                </span>
                <HardwareButton
                  midiId="amp.env"
                  title="Amp Envelope"
                  size="xs"
                  redFrame
                  onClick={() => {
                    const envs: SynthModuleState['ampEnvelope'][] = ['FAST', 'PAD', 'PLUCK'];
                    setSynth((s) => ({
                      ...s,
                      ampEnvelope: envs[(envs.indexOf(s.ampEnvelope) + 1) % envs.length],
                    }));
                  }}
                />
              </div>
              <div className="flex flex-col items-center gap-0.5 border-t border-black/15 pt-1 min-w-0">
                <span className="text-[6.5px] font-extrabold leading-none whitespace-nowrap w-full text-center truncate">
                  UNI:{synth.unison || 'OFF'}
                </span>
                <HardwareButton
                  midiId="unison.cycle"
                  title="Synth Unison"
                  size="xs"
                  onClick={() =>
                    setSynth((s) => ({ ...s, unison: ((s.unison + 1) % 4) as 0 | 1 | 2 | 3 }))
                  }
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const FilterOnToggle: React.FC<{ active: boolean; onToggle: () => void }> = ({
  active,
  onToggle,
}) => {
  const midi = useMidiControllable({
    explicitId: 'filter.on',
    label: 'Filtro ON',
    kind: 'toggle',
    onTrigger: onToggle,
  });

  return (
    <div className="relative" onContextMenu={midi.handleContextMenu}>
      <MidiLearnTag mapping={midi.mapping} isArmed={midi.isArmed} isLearnMode={midi.isLearnMode} />
      <button
        type="button"
        onClick={(e) => {
          if (midi.handleLearnClick(e)) return;
          onToggle();
        }}
        title="Ligar / Desligar Filtro (Botão direito p/ MIDI)"
        className={`flex items-center gap-0.5 px-1 py-0.5 rounded-[2px] border border-black/80 stage-button-bevel text-[6.5px] font-mono font-bold text-slate-100 leading-none cursor-pointer ${
          midi.isArmed
            ? 'ring-2 ring-amber-400 animate-pulse'
            : midi.isLearnMode && midi.mapping
            ? 'ring-2 ring-sky-400'
            : ''
        }`}
      >
        <LedDot active={active} color="red" size="xs" />
        <span>ON</span>
      </button>
    </div>
  );
};

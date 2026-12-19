import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, FolderOpen, Play, Repeat, Save, Square, Upload } from 'lucide-react';
import { audioEngine } from '../../audio/WorkstationAudioEngine';
import { MidiLearnTag, useMidiControllable } from '../../context/MidiMappingContext';
import { DEFAULT_DRUM_PRESETS } from '../../data/defaultLibrary';
import {
  DrumPadPreset,
  DrumPadSlot,
  DrumPadsModuleState,
  TimbreFolderId,
  TimbreItem,
} from '../../types/workstation';
import {
  HardwareButton,
  LedDot,
  RotaryKnob,
  SectionHeaderBar,
  VerticalFader,
} from '../hardware/HardwareControls';

interface DrumPadsModuleProps {
  drums: DrumPadsModuleState;
  setDrums: React.Dispatch<React.SetStateAction<DrumPadsModuleState>>;
  timbres: TimbreItem[];
  onOpenFolderBrowser: (folderId: TimbreFolderId, assignToPadId?: number) => void;
  onNotify?: (msg: string) => void;
}

const getPadDisplayName = (pad: DrumPadSlot): string => {
  if (pad.customFileName) {
    const cleaned = pad.customFileName.replace(/\.[^/.]+$/, '').trim();
    if (cleaned) return cleaned;
  }
  return pad.name;
};

const DrumPadButton: React.FC<{
  pad: DrumPadSlot;
  isSelected: boolean;
  isFlashing: boolean;
  onHit: () => void;
}> = React.memo(({ pad, isSelected, isFlashing, onHit }) => {
  const displayName = getPadDisplayName(pad);
  const midi = useMidiControllable({
    explicitId: `pad.${pad.id}`,
    label: `Drum Pad ${pad.id + 1} (${displayName})`,
    kind: 'trigger',
    onTrigger: onHit,
  });

  return (
    <div className="relative min-w-0 min-h-0" onContextMenu={midi.handleContextMenu}>
      <MidiLearnTag mapping={midi.mapping} isArmed={midi.isArmed} isLearnMode={midi.isLearnMode} />
      <button
        type="button"
        onPointerDown={(e) => {
          if (e.button === 2) return;
          if (midi.handleLearnClick(e)) return;
          onHit();
        }}
        style={{
          background: isFlashing
            ? pad.colorHex
            : `linear-gradient(165deg, ${pad.colorHex}dd 0%, ${pad.colorHex}88 100%)`,
          boxShadow: isFlashing
            ? `0 0 16px ${pad.colorHex}, inset 0 0 12px rgba(255,255,255,0.5)`
            : isSelected
            ? 'inset 0 0 0 1.5px #ffffff, 0 0 0 1px #ffffff, 0 4px 10px rgba(0,0,0,0.6)'
            : '0 3px 6px rgba(0,0,0,0.65), inset 0 1px 0 rgba(255,255,255,0.35)',
        }}
        title={`${displayName} · Pad ${pad.id + 1} (Botão direito p/ mapear MIDI)`}
        className={`w-full relative h-full min-h-[32px] rounded-md border ${
          isSelected ? 'border-white' : 'border-black/70'
        } px-1.5 py-1 flex flex-col justify-between text-left cursor-pointer select-none overflow-hidden ${
          midi.isArmed
            ? 'ring-2 ring-amber-300 animate-pulse'
            : midi.isLearnMode && midi.mapping
            ? 'ring-2 ring-sky-400'
            : ''
        }`}
      >
        <div className="flex items-center justify-between w-full">
          <span className="font-mono text-[8.5px] font-bold text-white/95 bg-black/35 px-1 rounded leading-tight tabular-nums">
            {pad.id + 1}
          </span>
          <div className="flex items-center gap-1">
            {pad.loop && <Repeat className="w-2.5 h-2.5 text-white" />}
            <LedDot active={isSelected || isFlashing} color="amber" size="xs" />
          </div>
        </div>

        <div className="font-display font-bold text-[10px] text-white leading-tight truncate">
          {displayName}
        </div>
      </button>
    </div>
  );
});

export const DrumPadsModule: React.FC<DrumPadsModuleProps> = ({
  drums,
  setDrums,
  timbres,
  onOpenFolderBrowser,
  onNotify,
}) => {
  const [flashingPads, setFlashingPads] = useState<Record<number, boolean>>({});
  const [saveArmed, setSaveArmed] = useState(false);
  const [justSavedPresetId, setJustSavedPresetId] = useState<number | null>(null);
  const [isPresetPlaying, setIsPresetPlaying] = useState(() => audioEngine.isAnyDrumLoopPlaying());
  const savedFlashTimerRef = useRef<number | null>(null);

  const selectedPad = drums.pads.find((p) => p.id === drums.selectedPadId) || drums.pads[0];
  const selectedPadDisplayName = getPadDisplayName(selectedPad);
  const loopBpm = Math.round(selectedPad.loopTempo ?? 120);
  const drumTimbres = timbres.filter((t) => t.folderId === 'drums');
  const presets: DrumPadPreset[] =
    drums.presets && drums.presets.length > 0 ? drums.presets : DEFAULT_DRUM_PRESETS;
  const activePresetId = drums.activePresetId ?? null;
  const activeSavedPreset =
    activePresetId !== null
      ? presets.find((pr) => pr.id === activePresetId && pr.isSaved)
      : undefined;
  const hasAnySavedPreset = presets.some((pr) => pr.isSaved);

  useEffect(() => {
    const padTimers = new Map<number, number>();
    const unsub = audioEngine.onPadActivity((padId) => {
      setFlashingPads((prev) => ({ ...prev, [padId]: true }));
      const prevTimer = padTimers.get(padId);
      if (prevTimer !== undefined) window.clearTimeout(prevTimer);
      const t = window.setTimeout(() => {
        padTimers.delete(padId);
        setFlashingPads((prev) => ({ ...prev, [padId]: false }));
      }, 65);
      padTimers.set(padId, t);
    });
    const unsubLoopState = audioEngine.onDrumLoopStateChange((playing) => {
      requestAnimationFrame(() => setIsPresetPlaying(playing));
    });
    return () => {
      unsub();
      unsubLoopState();
      for (const t of padTimers.values()) window.clearTimeout(t);
      if (savedFlashTimerRef.current !== null) window.clearTimeout(savedFlashTimerRef.current);
    };
  }, []);

  const updateSelectedPad = (patch: Partial<DrumPadSlot>) => {
    setDrums((prev) => ({
      ...prev,
      pads: prev.pads.map((p) => (p.id === prev.selectedPadId ? { ...p, ...patch } : p)),
    }));
  };

  const handlePadHit = (pad: DrumPadSlot) => {
    setDrums((prev) => ({ ...prev, selectedPadId: pad.id }));
    void audioEngine.triggerDrumPad(pad.id, 0.92);
  };

  const handleToggleSaveArm = () => {
    setSaveArmed((prev) => {
      const next = !prev;
      if (next) {
        onNotify?.('SAVE armado — clique no número do Preset desejado para salvar');
      }
      return next;
    });
  };

  const handlePresetClick = (presetId: number) => {
    if (saveArmed) {
      setDrums((prev) => {
        const currentPresets =
          prev.presets && prev.presets.length > 0 ? prev.presets : DEFAULT_DRUM_PRESETS;
        const snapshotPads = prev.pads.map((p) => ({ ...p }));
        const updatedPresets = currentPresets.map((pr) =>
          pr.id === presetId
            ? {
                ...pr,
                isSaved: true,
                masterLevel: prev.masterLevel,
                pads: snapshotPads,
              }
            : pr
        );
        return {
          ...prev,
          activePresetId: presetId,
          presets: updatedPresets,
        };
      });
      setSaveArmed(false);
      setJustSavedPresetId(presetId);
      if (savedFlashTimerRef.current !== null) {
        window.clearTimeout(savedFlashTimerRef.current);
      }
      savedFlashTimerRef.current = window.setTimeout(() => {
        savedFlashTimerRef.current = null;
        setJustSavedPresetId(null);
      }, 1350);
      onNotify?.(`Preset ${presetId + 1} salvo com os 16 pads, tempos e áudios!`);
      return;
    }

    const targetPreset = presets.find((pr) => pr.id === presetId);
    if (!targetPreset || !targetPreset.isSaved) {
      onNotify?.(`Preset ${presetId + 1} vazio — clique em SAVE e depois em ${presetId + 1}`);
      return;
    }

    audioEngine.stopAllDrumLoops();
    setDrums((prev) => ({
      ...prev,
      activePresetId: presetId,
      masterLevel: targetPreset.masterLevel ?? prev.masterLevel,
      pads: targetPreset.pads.map((p) => ({
        ...p,
        loopTempo: p.loopTempo ?? 120,
      })),
    }));
    onNotify?.(`Preset ${presetId + 1} carregado`);
  };

  const handleTogglePresetPlay = () => {
    if (isPresetPlaying) {
      audioEngine.stopAllDrumLoops();
      return;
    }
    if (!activeSavedPreset) {
      onNotify?.(
        hasAnySavedPreset
          ? 'Selecione um Preset salvo (1–8) antes de apertar PLAY'
          : 'Nenhum preset salvo — clique em SAVE e escolha um número (1–8)'
      );
      return;
    }
    const presetPads = activeSavedPreset.pads;
    if (!drums.on) {
      setDrums((d) => ({ ...d, on: true }));
      window.setTimeout(() => {
        void audioEngine.startDrumPresetPlayback(presetPads);
      }, 30);
    } else {
      void audioEngine.startDrumPresetPlayback(presetPads);
    }
  };

  return (
    <div className="w-full h-full min-w-0 rounded-lg border border-black/80 shadow-lg overflow-hidden stage-slate-panel flex flex-col">
      <SectionHeaderBar
        title="DRUM PADS"
        on={drums.on}
        onToggle={() => setDrums((d) => ({ ...d, on: !d.on }))}
        fxFocus={drums.fxFocus}
        onToggleFxFocus={() => setDrums((d) => ({ ...d, fxFocus: !d.fxFocus }))}
        rightBadge={`${selectedPadDisplayName} · ${selectedPad.colorName}`}
      />

      <div className="flex-1 min-w-0 min-h-0 p-1.5 flex gap-1.5">
        <div className="flex flex-col justify-between gap-0.5 w-[192px] shrink-0 min-w-0 border-r border-white/10 pr-1.5">
          <div className="flex items-start gap-1.5">
            <VerticalFader
              midiId="master.level"
              value={drums.masterLevel}
              onChange={(v) => setDrums((d) => ({ ...d, masterLevel: v }))}
              meterKey="drums"
              isOn={drums.on}
              heightClass="h-12"
              label="VOL"
            />

            <div
              title={selectedPadDisplayName}
              className="flex-1 min-w-0 overflow-hidden stage-oled-screen rounded p-1 border border-black flex flex-col justify-between h-[54px]"
            >
              <div className="flex items-center justify-between text-[8.5px] font-mono text-sky-300 border-b border-sky-300/20 pb-0.5 leading-none">
                <span>PAD #{selectedPad.id + 1}</span>
                <span>M{selectedPad.midiNote}</span>
              </div>
              <div className="font-mono text-[11px] leading-tight font-bold text-white uppercase line-clamp-2 [overflow-wrap:anywhere]">
                {selectedPadDisplayName}
              </div>
              <div className="flex items-center justify-between text-[8.5px] font-mono text-sky-300/90 leading-none">
                <span>[{selectedPad.id + 1}]</span>
                <span
                  className="w-2.5 h-2.5 rounded-sm border border-white/40"
                  style={{ backgroundColor: selectedPad.colorHex }}
                />
              </div>
            </div>
          </div>

          {/* Presets Card (above LVL / PTCH / PAN card) */}
          <div className="rounded bg-[#1a212b] border border-black/65 px-1.5 py-0.5 flex flex-col gap-0.5 shadow-inner">
            <div className="flex items-center justify-between gap-1">
              <span className="font-mono text-[7.5px] font-bold tracking-wider text-slate-300 uppercase">
                PRESETS
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleTogglePresetPlay}
                  title={
                    isPresetPlaying
                      ? 'Parar execução do preset'
                      : activeSavedPreset
                      ? `Tocar Preset ${activeSavedPreset.id + 1}`
                      : 'Salve e selecione um preset (1–8) para tocar'
                  }
                  className={`flex items-center gap-0.5 px-1.5 py-0.5 rounded-[3px] border text-[7.5px] font-mono font-bold uppercase cursor-pointer transition-colors ${
                    isPresetPlaying
                      ? 'bg-emerald-500/25 border-emerald-400 text-emerald-200 shadow-[0_0_6px_rgba(16,185,129,0.5)]'
                      : activeSavedPreset
                      ? 'bg-[#26303d] hover:bg-[#324052] border-black/70 text-sky-200'
                      : 'bg-[#1b222c] border-black/70 text-slate-400 opacity-70'
                  }`}
                >
                  {isPresetPlaying ? (
                    <Square className="w-2.5 h-2.5 fill-current" />
                  ) : (
                    <Play className="w-2.5 h-2.5 fill-current" />
                  )}
                  <span>{isPresetPlaying ? 'STOP' : 'PLAY'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleToggleSaveArm}
                  title={
                    saveArmed
                      ? 'Aguardando: clique em um número de preset para salvar (clique aqui para cancelar)'
                      : 'Salvar configuração atual dos 16 pads em um preset'
                  }
                  className={`flex items-center gap-0.5 px-1.5 py-0.5 rounded-[3px] border text-[7.5px] font-mono font-bold uppercase cursor-pointer transition-colors ${
                    saveArmed
                      ? 'drum-save-blink'
                      : 'bg-[#26303d] hover:bg-[#324052] border-black/70 text-amber-200'
                  }`}
                >
                  <Save className="w-2.5 h-2.5" />
                  <span>SAVE</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-8 gap-0.5">
              {presets.map((preset) => {
                const isJustSaved = justSavedPresetId === preset.id;
                const isActive = activePresetId === preset.id && preset.isSaved;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handlePresetClick(preset.id)}
                    title={
                      saveArmed
                        ? `Salvar configuração atual no Preset ${preset.id + 1}`
                        : preset.isSaved
                        ? `Carregar Preset ${preset.id + 1}`
                        : `Preset ${preset.id + 1} vazio (use SAVE para gravar)`
                    }
                    className={`relative h-[18px] rounded-[2px] border text-[9px] font-mono font-bold tabular-nums flex items-center justify-center cursor-pointer transition-all ${
                      isJustSaved
                        ? 'drum-preset-saved-blink'
                        : saveArmed
                        ? 'bg-[#232c38] hover:bg-emerald-500/30 border-amber-400/70 hover:border-emerald-300 text-white'
                        : isActive
                        ? 'bg-sky-500/30 border-sky-400 text-white shadow-[inset_0_0_6px_rgba(56,189,248,0.45)]'
                        : preset.isSaved
                        ? 'bg-[#26303d] hover:bg-[#324052] border-slate-600/80 text-slate-200'
                        : 'bg-[#11161d] hover:bg-[#1a222d] border-slate-800 text-slate-500'
                    }`}
                  >
                    <span>{preset.id + 1}</span>
                    {preset.isSaved && !isJustSaved && (
                      <span
                        className={`absolute top-[1.5px] right-[1.5px] w-1 h-1 rounded-full ${
                          isActive ? 'bg-sky-300' : 'bg-emerald-400/70'
                        }`}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="relative flex flex-col gap-1">
            <div className="rounded bg-[#9aa7b6] text-[#171d26] px-1 py-1 border border-black/40 flex flex-col gap-1">
              <div className="flex items-center justify-around">
                <RotaryKnob
                  midiId="pad.level"
                  label="LVL"
                  size="xs"
                  darkLabel
                  value={selectedPad.level}
                  min={0}
                  max={100}
                  step={1}
                  onChange={(v) => updateSelectedPad({ level: v })}
                />
                <RotaryKnob
                  midiId="pad.pitch"
                  label="PTCH"
                  size="xs"
                  darkLabel
                  bipolar
                  value={selectedPad.pitch}
                  min={-12}
                  max={12}
                  step={1}
                  onChange={(v) => updateSelectedPad({ pitch: v })}
                />
                <RotaryKnob
                  midiId="pad.pan"
                  label="PAN"
                  size="xs"
                  darkLabel
                  bipolar
                  value={selectedPad.pan}
                  min={-50}
                  max={50}
                  step={2}
                  onChange={(v) => updateSelectedPad({ pan: v })}
                />
              </div>

              <div className="relative border-t border-black/20 pt-1 pl-[40px] pr-1 flex items-center justify-start gap-2">
                {/* Guide line connecting TEMPO BPM knob to LOOP button */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute left-[6px] top-[19px] bottom-[-6px] w-[35px] z-10"
                >
                  <div
                    className={`absolute top-0 left-0 right-0 h-[2px] transition-opacity ${
                      selectedPad.loop
                        ? 'bg-[#B91C1C] opacity-[0.88]'
                        : 'bg-[#B91C1C] opacity-35'
                    }`}
                  />
                  <span
                    className={`absolute -right-0.5 -top-[2px] w-1.5 h-1.5 rounded-full border border-black/55 transition-opacity ${
                      selectedPad.loop ? 'bg-[#B91C1C] opacity-[0.92]' : 'bg-[#B91C1C] opacity-40'
                    }`}
                  />
                  <div
                    className={`absolute top-0 left-0 bottom-0 w-[2px] transition-opacity ${
                      selectedPad.loop
                        ? 'bg-[#B91C1C] opacity-[0.88]'
                        : 'bg-[#B91C1C] opacity-35'
                    }`}
                  />
                </div>

                <RotaryKnob
                  midiId="pad.tempo"
                  label="TEMPO"
                  size="xs"
                  darkLabel
                  redRing={selectedPad.loop}
                  disabled={!selectedPad.loop}
                  value={loopBpm}
                  min={30}
                  max={500}
                  step={1}
                  defaultValue={120}
                  unit=" BPM"
                  subLabel={`${loopBpm} BPM`}
                  onChange={(v) => {
                    if (selectedPad.loop) updateSelectedPad({ loopTempo: v });
                  }}
                />

                <div className="flex items-center gap-1 shrink-0">
                  <div
                    title={
                      selectedPad.loop
                        ? `Andamento do loop: ${loopBpm} BPM`
                        : `${loopBpm} BPM (ative o botão LOOP para editar)`
                    }
                    className={`stage-oled-screen rounded-sm border border-black w-[42px] shrink-0 py-1 flex flex-col items-center justify-center leading-none transition-opacity ${
                      selectedPad.loop ? 'opacity-100' : 'opacity-45'
                    }`}
                  >
                    <span className="font-mono text-[11px] font-bold text-white tabular-nums">
                      {loopBpm}
                    </span>
                    <span className="font-mono text-[7px] text-sky-300 tracking-wider mt-0.5">
                      BPM
                    </span>
                  </div>

                  <div className="flex flex-col gap-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={!selectedPad.loop || loopBpm >= 500}
                      onClick={() => {
                        if (selectedPad.loop) {
                          updateSelectedPad({ loopTempo: Math.min(500, loopBpm + 1) });
                        }
                      }}
                      title={
                        selectedPad.loop
                          ? 'Aumentar +1 BPM'
                          : 'Ative o botão LOOP para ajustar BPM'
                      }
                      className={`w-[18px] h-[14px] rounded-[2px] border border-black/70 flex items-center justify-center transition-colors ${
                        selectedPad.loop && loopBpm < 500
                          ? 'bg-[#26303d] hover:bg-[#354354] active:bg-sky-600 text-sky-200 cursor-pointer'
                          : 'bg-[#1b222c] text-slate-500 opacity-45 cursor-not-allowed'
                      }`}
                    >
                      <ChevronUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={!selectedPad.loop || loopBpm <= 30}
                      onClick={() => {
                        if (selectedPad.loop) {
                          updateSelectedPad({ loopTempo: Math.max(30, loopBpm - 1) });
                        }
                      }}
                      title={
                        selectedPad.loop
                          ? 'Diminuir -1 BPM'
                          : 'Ative o botão LOOP para ajustar BPM'
                      }
                      className={`w-[18px] h-[14px] rounded-[2px] border border-black/70 flex items-center justify-center transition-colors ${
                        selectedPad.loop && loopBpm > 30
                          ? 'bg-[#26303d] hover:bg-[#354354] active:bg-sky-600 text-sky-200 cursor-pointer'
                          : 'bg-[#1b222c] text-slate-500 opacity-45 cursor-not-allowed'
                      }`}
                    >
                      <ChevronDown className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="relative flex items-center justify-between gap-1.5">
              {/* Guide line arrival stem + arrow pointing directly into LOOP button */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute left-[9px] -top-[9px] w-[6px] flex flex-col items-center z-10"
              >
                <span
                  className={`w-[2px] h-[5px] transition-opacity ${
                    selectedPad.loop
                      ? 'bg-[#B91C1C] opacity-[0.88]'
                      : 'bg-[#B91C1C] opacity-35'
                  }`}
                />
                <span
                  className={`w-0 h-0 border-l-[3px] border-r-[3px] border-t-[4px] border-l-transparent border-r-transparent border-t-[#B91C1C] transition-opacity ${
                    selectedPad.loop
                      ? 'opacity-[0.88]'
                      : 'opacity-40'
                  }`}
                />
              </div>

              <HardwareButton
                midiId="pad.loop"
                label="LOOP"
                size="xs"
                active={selectedPad.loop}
                ledColor="green"
                onClick={() => updateSelectedPad({ loop: !selectedPad.loop })}
              />
              <button
                type="button"
                onClick={() => onOpenFolderBrowser('drums', selectedPad.id)}
                title={
                  selectedPad.customFileName
                    ? `Arquivo carregado: ${selectedPad.customFileName} (clique para trocar .WAV)`
                    : `Carregar arquivo .WAV no Pad ${selectedPad.id + 1}`
                }
                className="flex-1 min-w-0 overflow-hidden flex items-center justify-center gap-1 px-2 py-1 rounded bg-[#1d2530] hover:bg-[#293444] border border-sky-400/40 text-[9px] font-mono font-semibold text-sky-200 cursor-pointer transition-colors"
              >
                <Upload className="w-3 h-3 shrink-0" />
                <span className="truncate">
                  {selectedPad.customFileName ? selectedPadDisplayName : `.WAV P${selectedPad.id + 1}`}
                </span>
              </button>
            </div>
          </div>
        </div>

        <div className="flex-1 min-w-0 overflow-hidden flex flex-col justify-between gap-1">
          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={() => onOpenFolderBrowser('drums', selectedPad.id)}
              className="flex items-center gap-1 text-[8.5px] font-mono text-sky-300 hover:text-white cursor-pointer shrink-0"
            >
              <FolderOpen className="w-3 h-3" />
              <span>PASTA ({drumTimbres.length})</span>
            </button>
          </div>

          <div className="flex-1 p-[3px] grid grid-cols-[repeat(4,minmax(0,1fr))] grid-rows-[repeat(4,minmax(0,1fr))] gap-1 min-w-0 min-h-0">
            {drums.pads.map((pad) => (
              <DrumPadButton
                key={pad.id}
                pad={pad}
                isSelected={pad.id === drums.selectedPadId}
                isFlashing={Boolean(flashingPads[pad.id])}
                onHit={() => handlePadHit(pad)}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

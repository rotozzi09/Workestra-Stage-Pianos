import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { audioEngine } from '../../audio/WorkstationAudioEngine';
import { MidiLearnTag, useMidiControllable } from '../../context/MidiMappingContext';

interface StageKeybedProps {
  visible?: boolean;
  splitEnabled: boolean;
  splitNote: number;
  splitStartNote: number;
  splitEndNote: number;
  splitCaptureTarget?: 'start' | 'end' | null;
  onToggleSustain: () => void;
}

const WHITE_NOTES_IN_OCT = [0, 2, 4, 5, 7, 9, 11];
const BLACK_KEY_OFFSETS: Record<number, number> = {
  1: 0.62,
  3: 1.76,
  6: 3.60,
  8: 4.70,
  10: 5.80,
};

const WhiteKey = React.memo<{
  midi: number;
  outOfSplit: boolean;
  isSplitStart: boolean;
  isSplitEnd: boolean;
  registerKeyEl: (midi: number, el: HTMLButtonElement | null) => void;
}>(({ midi, outOfSplit, isSplitStart, isSplitEnd, registerKeyEl }) => (
  <button
    ref={(el) => registerKeyEl(midi, el)}
    type="button"
    data-midi={midi}
    className={`stage-key-white relative flex-1 h-full border-r border-[#555c68] last:border-r-0 rounded-b-[2px] cursor-pointer touch-none ${
      outOfSplit
        ? 'bg-gradient-to-b from-[#64748b] to-[#3c4858] opacity-70'
        : 'bg-gradient-to-b from-[#e6e9ee] to-[#f4f7fb] hover:from-[#eef1f5] hover:to-[#ffffff]'
    }`}
  >
    {midi % 12 === 0 && (
      <span className="absolute bottom-[3px] left-[2px] text-[8.5px] font-sans font-semibold text-[#1e242d] leading-none tracking-tight pointer-events-none">
        C{Math.floor(midi / 12) - 1}
      </span>
    )}
    {isSplitStart && (
      <span
        title="Tecla Inicial (DE)"
        className="absolute inset-y-0 left-0 w-1.5 bg-emerald-500 z-20 pointer-events-none"
      />
    )}
    {isSplitEnd && (
      <span
        title="Tecla Final (ATÉ)"
        className="absolute inset-y-0 right-0 w-1.5 bg-sky-500 z-20 pointer-events-none"
      />
    )}
  </button>
));

const BlackKey = React.memo<{
  midi: number;
  leftRatio: number;
  widthPercent: number;
  outOfSplit: boolean;
  isSplitStart: boolean;
  isSplitEnd: boolean;
  registerKeyEl: (midi: number, el: HTMLButtonElement | null) => void;
}>(({ midi, leftRatio, widthPercent, outOfSplit, isSplitStart, isSplitEnd, registerKeyEl }) => (
  <button
    ref={(el) => registerKeyEl(midi, el)}
    type="button"
    data-midi={midi}
    style={{ left: `${leftRatio}%`, width: `${widthPercent}%` }}
    className={`stage-key-black absolute top-0 h-[62%] z-10 rounded-b-[2px] border-x border-b border-[#0d0f13] cursor-pointer touch-none flex flex-col justify-end overflow-hidden ${
      outOfSplit
        ? 'bg-[#2a3648] opacity-70'
        : 'bg-gradient-to-b from-[#45474b] to-[#52555a] shadow-[0_2px_3px_rgba(0,0,0,0.55)]'
    } ${
      isSplitStart
        ? 'ring-2 ring-emerald-400'
        : isSplitEnd
        ? 'ring-2 ring-sky-400'
        : ''
    }`}
  >
    <span className="w-full h-[13%] min-h-[4px] max-h-[10px] bg-[#101216] border-t border-white/10 pointer-events-none shrink-0" />
  </button>
));

const KeybedKeysStrip = React.memo<{
  whiteKeys: number[];
  blackKeys: Array<{ midi: number; leftRatio: number }>;
  blackKeyWidthPercent: number;
  splitEnabled: boolean;
  lowSplit: number;
  highSplit: number;
  registerKeyEl: (midi: number, el: HTMLButtonElement | null) => void;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerLeave: () => void;
}>(({
  whiteKeys,
  blackKeys,
  blackKeyWidthPercent,
  splitEnabled,
  lowSplit,
  highSplit,
  registerKeyEl,
  onPointerDown,
  onPointerMove,
  onPointerLeave,
}) => (
  <div
    style={{ height: 'clamp(78px, 11.8vh, 132px)', contain: 'layout style' }}
    className="relative flex-1 bg-[#080a0e] rounded-[5px] border-[2px] border-[#080a0e] select-none overflow-hidden flex flex-col"
  >
    <div
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      className="relative flex-1 flex touch-none select-none bg-[#101318]"
    >
      {whiteKeys.map((midi) => (
        <WhiteKey
          key={midi}
          midi={midi}
          outOfSplit={splitEnabled && (midi < lowSplit || midi > highSplit)}
          isSplitStart={splitEnabled && midi === lowSplit}
          isSplitEnd={splitEnabled && midi === highSplit}
          registerKeyEl={registerKeyEl}
        />
      ))}

      {blackKeys.map((bk) => (
        <BlackKey
          key={bk.midi}
          midi={bk.midi}
          leftRatio={bk.leftRatio}
          widthPercent={blackKeyWidthPercent}
          outOfSplit={splitEnabled && (bk.midi < lowSplit || bk.midi > highSplit)}
          isSplitStart={splitEnabled && bk.midi === lowSplit}
          isSplitEnd={splitEnabled && bk.midi === highSplit}
          registerKeyEl={registerKeyEl}
        />
      ))}
    </div>
  </div>
));

export const StageKeybed: React.FC<StageKeybedProps> = ({
  visible = true,
  splitEnabled,
  splitStartNote,
  splitEndNote,
  splitCaptureTarget = null,
  onToggleSustain,
}) => {
  const lowSplit = Math.min(splitStartNote, splitEndNote);
  const highSplit = Math.max(splitStartNote, splitEndNote);
  // C1 (MIDI 24) through C8 (MIDI 108) -> 7 full octaves + C8
  const baseOctave = 1;
  const activeNotesRef = useRef<Set<number>>(new Set());
  const keyElMapRef = useRef<Map<number, HTMLButtonElement>>(new Map());
  const [pitchBend, setPitchBend] = useState(0);
  const [modWheel, setModWheel] = useState(0);
  const lastPitchRef = useRef(0);
  const lastModRef = useRef(0);

  const registerKeyEl = useCallback((midi: number, el: HTMLButtonElement | null) => {
    if (el) {
      keyElMapRef.current.set(midi, el);
      if (activeNotesRef.current.has(midi)) {
        el.dataset.active = 'true';
      } else {
        delete el.dataset.active;
      }
    } else {
      keyElMapRef.current.delete(midi);
    }
  }, []);

  useMidiControllable({
    explicitId: 'sustain',
    label: 'Keybed Sustain Pedal',
    kind: 'toggle',
    onTrigger: onToggleSustain,
  });

  const pitchMidi = useMidiControllable({
    explicitId: 'pitch',
    label: 'Keybed Pitch Stick',
    kind: 'continuous',
    min: -1,
    max: 1,
    step: 0.05,
    onContinuous: (v) => {
      if (v === lastPitchRef.current) return;
      lastPitchRef.current = v;
      setPitchBend(v);
      audioEngine.setPitchBend(v * 2);
    },
  });

  const modMidi = useMidiControllable({
    explicitId: 'mod',
    label: 'Keybed Mod Wheel',
    kind: 'continuous',
    min: 0,
    max: 1,
    step: 0.02,
    onContinuous: (v) => {
      if (v === lastModRef.current) return;
      lastModRef.current = v;
      setModWheel(v);
      audioEngine.setModWheel(v);
    },
  });

  useEffect(() => {
    const unsub = audioEngine.onNoteActivity((midi, on) => {
      if (on) {
        activeNotesRef.current.add(midi);
      } else {
        activeNotesRef.current.delete(midi);
      }
      const el = keyElMapRef.current.get(midi);
      if (el) {
        if (on) el.dataset.active = 'true';
        else delete el.dataset.active;
      }
    });
    return () => {
      unsub();
    };
  }, []);

  const { whiteKeys, blackKeys } = useMemo(() => {
    const octaves = [0, 1, 2, 3, 4, 5, 6];
    const whites: number[] = [];
    const blacks: Array<{ midi: number; leftRatio: number }> = [];
    const totalWhites = octaves.length * 7 + 1;

    octaves.forEach((octIdx) => {
      const startMidi = (baseOctave + 1 + octIdx) * 12; // C1 = 24
      WHITE_NOTES_IN_OCT.forEach((semi) => {
        whites.push(startMidi + semi);
      });
      Object.entries(BLACK_KEY_OFFSETS).forEach(([semiStr, pos]) => {
        const midi = startMidi + Number(semiStr);
        blacks.push({
          midi,
          leftRatio: ((octIdx * 7 + pos) / totalWhites) * 100,
        });
      });
    });
    whites.push((baseOctave + 1 + octaves.length) * 12); // C8 = 108
    return { whiteKeys: whites, blackKeys: blacks };
  }, [baseOctave]);

  const blackKeyWidthPercent = useMemo(() => (100 / whiteKeys.length) * 0.6, [whiteKeys.length]);

  const isDraggingKeysRef = useRef(false);
  const dragMidiRef = useRef<number | null>(null);

  const stopKeyDrag = useCallback(() => {
    isDraggingKeysRef.current = false;
    if (dragMidiRef.current !== null) {
      audioEngine.noteOff(dragMidiRef.current);
      dragMidiRef.current = null;
    }
  }, []);

  useEffect(() => {
    window.addEventListener('pointerup', stopKeyDrag);
    window.addEventListener('pointercancel', stopKeyDrag);
    window.addEventListener('blur', stopKeyDrag);
    return () => {
      window.removeEventListener('pointerup', stopKeyDrag);
      window.removeEventListener('pointercancel', stopKeyDrag);
      window.removeEventListener('blur', stopKeyDrag);
      stopKeyDrag();
    };
  }, [stopKeyDrag]);

  const getMidiFromPoint = (clientX: number, clientY: number): number | null => {
    const hit = document.elementFromPoint(clientX, clientY);
    const keyEl = hit instanceof Element ? (hit.closest('[data-midi]') as HTMLElement | null) : null;
    if (!keyEl?.dataset.midi) return null;
    const midi = Number(keyEl.dataset.midi);
    return Number.isNaN(midi) ? null : midi;
  };

  const handleKeybedPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    isDraggingKeysRef.current = true;
    const targetEl =
      e.target instanceof Element ? (e.target.closest('[data-midi]') as HTMLElement | null) : null;
    const midi = targetEl?.dataset.midi ? Number(targetEl.dataset.midi) : getMidiFromPoint(e.clientX, e.clientY);
    if (midi !== null && !Number.isNaN(midi)) {
      if (dragMidiRef.current !== null && dragMidiRef.current !== midi) {
        audioEngine.noteOff(dragMidiRef.current);
      }
      dragMidiRef.current = midi;
      void audioEngine.noteOn(midi, 0.85);
    }
  }, []);

  const handleKeybedPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isDraggingKeysRef.current) return;
      if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
        stopKeyDrag();
        return;
      }
      const nextMidi = getMidiFromPoint(e.clientX, e.clientY);
      if (nextMidi !== dragMidiRef.current) {
        if (dragMidiRef.current !== null) {
          audioEngine.noteOff(dragMidiRef.current);
        }
        if (nextMidi !== null) {
          void audioEngine.noteOn(nextMidi, 0.85);
        }
        dragMidiRef.current = nextMidi;
      }
    },
    [stopKeyDrag]
  );

  const handleKeybedPointerLeave = useCallback(() => {
    if (dragMidiRef.current !== null) {
      audioEngine.noteOff(dragMidiRef.current);
      dragMidiRef.current = null;
    }
  }, []);

  return (
    <div
      className={
        visible
          ? 'shrink-0 z-30 border-t border-black bg-[#11151b]'
          : 'hidden'
      }
    >
      <div className="relative px-2 py-1 flex items-stretch gap-2">
        {splitCaptureTarget && (
          <div className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 z-40 px-3 py-0.5 rounded-full bg-amber-400 text-slate-950 font-mono font-bold text-[10px] shadow-lg animate-pulse">
            APERTE A TECLA {splitCaptureTarget === 'start' ? 'INICIAL (DE)' : 'FINAL (ATÉ)'} NO CONTROLADOR OU TECLADO
          </div>
        )}

        {/* Pitch Bend & Modulation Cylindrical Wheels (Graphite Studio Housing) */}
        <div className="hidden sm:flex items-center justify-center gap-2.5 bg-[#12161e] px-2 py-1 rounded-md border border-black/90 shrink-0">
          {/* Pitch Bend Wheel (center = 0, spring-return) */}
          <div
            onContextMenu={pitchMidi.handleContextMenu}
            className="relative flex flex-col items-center gap-1 select-none group"
          >
            <MidiLearnTag
              mapping={pitchMidi.mapping}
              isArmed={pitchMidi.isArmed}
              isLearnMode={pitchMidi.isLearnMode}
            />
            <span className="px-2 py-0.5 rounded-[4px] bg-[#242933] border border-white/10 text-[8.5px] font-sans font-semibold text-slate-200 shadow-sm tracking-wide whitespace-nowrap">
              Pitch Bend
            </span>
            <div
              onPointerDown={(e) => {
                if (e.button === 2) return;
                if (pitchMidi.handleLearnClick(e)) return;
                e.preventDefault();
                const target = e.currentTarget;
                target.setPointerCapture(e.pointerId);
                const startY = e.clientY;
                const startVal = lastPitchRef.current;

                const onPointerMove = (mv: PointerEvent) => {
                  const dy = startY - mv.clientY;
                  const newVal = Math.max(-1, Math.min(1, startVal + dy / 52));
                  const snapped = Math.round(newVal / 0.02) * 0.02;
                  if (snapped === lastPitchRef.current) return;
                  lastPitchRef.current = snapped;
                  setPitchBend(snapped);
                  audioEngine.setPitchBend(snapped * 2);
                };

                const onPointerUp = (up: PointerEvent) => {
                  try {
                    target.releasePointerCapture(up.pointerId);
                  } catch {}
                  window.removeEventListener('pointermove', onPointerMove);
                  window.removeEventListener('pointerup', onPointerUp);
                  window.removeEventListener('pointercancel', onPointerUp);
                  lastPitchRef.current = 0;
                  setPitchBend(0);
                  audioEngine.setPitchBend(0);
                };

                window.addEventListener('pointermove', onPointerMove);
                window.addEventListener('pointerup', onPointerUp);
                window.addEventListener('pointercancel', onPointerUp);
              }}
              title="Pitch Bend (Retorna ao centro ao soltar · Botão direito p/ MIDI)"
              className="relative w-7 h-[56px] lg:h-[68px] xl:h-[78px] p-[2px] rounded-[5px] bg-[#040507] border border-black cursor-ns-resize touch-none"
            >
              {/* Fixed white center bezel ticks */}
              <span className="pointer-events-none absolute -left-[3px] top-1/2 -translate-y-1/2 w-[3px] h-[1.5px] bg-white/85 rounded-full" />
              <span className="pointer-events-none absolute -right-[3px] top-1/2 -translate-y-1/2 w-[3px] h-[1.5px] bg-white/85 rounded-full" />
              {/* Cylindrical rotating wheel body */}
              <div className="relative w-full h-full rounded-[3px] overflow-hidden bg-gradient-to-r from-[#1a1c20] via-[#4c5058] to-[#14161a] pointer-events-none">
                {/* Rotating ribbed texture */}
                <div
                  style={{
                    transform: `translateY(${(-pitchBend) * 24}px)`,
                  }}
                  className="absolute inset-x-0 -top-10 -bottom-10"
                >
                  <div
                    style={{
                      backgroundImage:
                        'repeating-linear-gradient(180deg, rgba(0,0,0,0.62) 0px, rgba(0,0,0,0.62) 1.5px, rgba(255,255,255,0.12) 1.5px, rgba(255,255,255,0.12) 3px)',
                    }}
                    className="w-full h-full"
                  />
                  {/* Concave thumb dimple rotating with the wheel + white center line */}
                  <div
                    style={{
                      transform: `translateY(-50%) scaleY(${1 - Math.abs(pitchBend) * 0.25})`,
                    }}
                    className="absolute left-[1px] right-[1px] top-1/2 h-[15px] rounded-[3px] border border-white/15 bg-gradient-to-b from-[#17191c] via-[#6b7078] to-[#23262b] shadow-[inset_0_2px_4px_rgba(0,0,0,0.75),0_1px_2px_rgba(0,0,0,0.85)] flex items-center justify-center"
                  >
                    <span className="w-[82%] h-[1.5px] bg-white rounded-full shadow-[0_0_2px_rgba(255,255,255,0.8)]" />
                  </div>
                </div>
                {/* Fixed 3D cylindrical curvature lighting & edge shadows */}
                <div
                  style={{
                    background:
                      'linear-gradient(180deg, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0.38) 18%, rgba(255,255,255,0.10) 44%, rgba(0,0,0,0.28) 78%, rgba(0,0,0,0.94) 100%)',
                  }}
                  className="absolute inset-0 shadow-[inset_2px_0_3px_rgba(0,0,0,0.65),inset_-2px_0_3px_rgba(0,0,0,0.75)]"
                />
              </div>
            </div>
          </div>

          {/* Modulation Wheel (0 at bottom to 1 at top) */}
          <div
            onContextMenu={modMidi.handleContextMenu}
            className="relative flex flex-col items-center gap-1 select-none group"
          >
            <MidiLearnTag
              mapping={modMidi.mapping}
              isArmed={modMidi.isArmed}
              isLearnMode={modMidi.isLearnMode}
            />
            <span className="px-2 py-0.5 rounded-[4px] bg-[#242933] border border-white/10 text-[8.5px] font-sans font-semibold text-slate-200 shadow-sm tracking-wide whitespace-nowrap">
              Modulation
            </span>
            <div
              onPointerDown={(e) => {
                if (e.button === 2) return;
                if (modMidi.handleLearnClick(e)) return;
                e.preventDefault();
                const target = e.currentTarget;
                target.setPointerCapture(e.pointerId);
                const startY = e.clientY;
                const startVal = lastModRef.current;

                const onPointerMove = (mv: PointerEvent) => {
                  const dy = startY - mv.clientY;
                  const newVal = Math.max(0, Math.min(1, startVal + dy / 52));
                  const snapped = Math.round(newVal / 0.02) * 0.02;
                  if (snapped === lastModRef.current) return;
                  lastModRef.current = snapped;
                  setModWheel(snapped);
                  audioEngine.setModWheel(snapped);
                };

                const onPointerUp = (up: PointerEvent) => {
                  try {
                    target.releasePointerCapture(up.pointerId);
                  } catch {}
                  window.removeEventListener('pointermove', onPointerMove);
                  window.removeEventListener('pointerup', onPointerUp);
                  window.removeEventListener('pointercancel', onPointerUp);
                };

                window.addEventListener('pointermove', onPointerMove);
                window.addEventListener('pointerup', onPointerUp);
                window.addEventListener('pointercancel', onPointerUp);
              }}
              onDoubleClick={() => {
                if (modMidi.isLearnMode) return;
                lastModRef.current = 0;
                setModWheel(0);
                audioEngine.setModWheel(0);
              }}
              title="Modulation Wheel (Duplo clique para zerar · Botão direito p/ MIDI)"
              className="relative w-7 h-[56px] lg:h-[68px] xl:h-[78px] p-[2px] rounded-[5px] bg-[#040507] border border-black cursor-ns-resize touch-none"
            >
              {/* Fixed white center bezel ticks */}
              <span className="pointer-events-none absolute -left-[3px] top-1/2 -translate-y-1/2 w-[3px] h-[1.5px] bg-white/85 rounded-full" />
              <span className="pointer-events-none absolute -right-[3px] top-1/2 -translate-y-1/2 w-[3px] h-[1.5px] bg-white/85 rounded-full" />
              {/* Cylindrical rotating wheel body */}
              <div className="relative w-full h-full rounded-[3px] overflow-hidden bg-gradient-to-r from-[#1a1c20] via-[#4c5058] to-[#14161a] pointer-events-none">
                {/* Rotating ribbed texture */}
                <div
                  style={{
                    transform: `translateY(${(0.5 - modWheel) * 44}px)`,
                  }}
                  className="absolute inset-x-0 -top-10 -bottom-10"
                >
                  <div
                    style={{
                      backgroundImage:
                        'repeating-linear-gradient(180deg, rgba(0,0,0,0.62) 0px, rgba(0,0,0,0.62) 1.5px, rgba(255,255,255,0.12) 1.5px, rgba(255,255,255,0.12) 3px)',
                    }}
                    className="w-full h-full"
                  />
                  {/* Concave thumb dimple rotating with the wheel + white center line */}
                  <div
                    style={{
                      transform: `translateY(-50%) scaleY(${1 - Math.abs(modWheel - 0.5) * 0.45})`,
                    }}
                    className="absolute left-[1px] right-[1px] top-1/2 h-[15px] rounded-[3px] border border-white/15 bg-gradient-to-b from-[#17191c] via-[#6b7078] to-[#23262b] shadow-[inset_0_2px_4px_rgba(0,0,0,0.75),0_1px_2px_rgba(0,0,0,0.85)] flex items-center justify-center"
                  >
                    <span className="w-[82%] h-[1.5px] bg-white rounded-full shadow-[0_0_2px_rgba(255,255,255,0.8)]" />
                  </div>
                </div>
                {/* Fixed 3D cylindrical curvature lighting & edge shadows */}
                <div
                  style={{
                    background:
                      'linear-gradient(180deg, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0.38) 18%, rgba(255,255,255,0.10) 44%, rgba(0,0,0,0.28) 78%, rgba(0,0,0,0.94) 100%)',
                  }}
                  className="absolute inset-0 shadow-[inset_2px_0_3px_rgba(0,0,0,0.65),inset_-2px_0_3px_rgba(0,0,0,0.75)]"
                />
              </div>
            </div>
          </div>
        </div>

        <KeybedKeysStrip
          whiteKeys={whiteKeys}
          blackKeys={blackKeys}
          blackKeyWidthPercent={blackKeyWidthPercent}
          splitEnabled={splitEnabled}
          lowSplit={lowSplit}
          highSplit={highSplit}
          registerKeyEl={registerKeyEl}
          onPointerDown={handleKeybedPointerDown}
          onPointerMove={handleKeybedPointerMove}
          onPointerLeave={handleKeybedPointerLeave}
        />
      </div>
    </div>
  );
};

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MeterKey, audioEngine } from '../../audio/WorkstationAudioEngine';
import { MidiLearnTag, useMidiControllable } from '../../context/MidiMappingContext';
import { KbZoneMask } from '../../types/workstation';

export { MidiLearnTag };

// Single shared VU meter scheduler across all faders (throttles to low-cost idle when silent)
type MeterListener = () => boolean;
const meterListeners = new Set<MeterListener>();
let meterRafId = 0;
let meterLastTick = 0;

function runMeterLoop(now: number) {
  if (meterListeners.size === 0) {
    meterRafId = 0;
    return;
  }
  const idle = audioEngine.isMeterIdle();
  const minInterval = idle ? 180 : 42;
  if (now - meterLastTick >= minInterval) {
    meterLastTick = now;
    meterListeners.forEach((cb) => cb());
  }
  meterRafId = requestAnimationFrame(runMeterLoop);
}

function subscribeMeter(listener: MeterListener): () => void {
  meterListeners.add(listener);
  if (!meterRafId) {
    meterLastTick = 0;
    meterRafId = requestAnimationFrame(runMeterLoop);
  }
  return () => {
    meterListeners.delete(listener);
    if (meterListeners.size === 0 && meterRafId) {
      cancelAnimationFrame(meterRafId);
      meterRafId = 0;
    }
  };
}

export const LedDot: React.FC<{
  active: boolean;
  color?: 'red' | 'amber' | 'green' | 'blue';
  size?: 'xs' | 'sm' | 'md';
}> = React.memo(({ active, color = 'red', size = 'sm' }) => {
  const dim = size === 'xs' ? 'w-2 h-2' : size === 'sm' ? 'w-3.5 h-3.5' : 'w-4.5 h-4.5';
  const colorStyles = {
    red: active ? 'bg-red-500 border-red-200 shadow-[0_0_6px_#ef4444]' : 'bg-[#381618] border-black/60',
    amber: active ? 'bg-amber-400 border-amber-200 shadow-[0_0_6px_#fbbf24]' : 'bg-[#382b12] border-black/60',
    green: active ? 'bg-lime-400 border-lime-200 shadow-[0_0_6px_#84cc16]' : 'bg-[#1a3314] border-black/60',
    blue: active ? 'bg-sky-400 border-sky-200 shadow-[0_0_6px_#38bdf8]' : 'bg-[#122638] border-black/60',
  };

  return (
    <span
      className={`inline-block rounded-full border-2 shrink-0 ${dim} ${colorStyles[color]}`}
    />
  );
});

interface RotaryKnobProps {
  label: string;
  midiId?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number;
  onChange: (val: number) => void;
  size?: 'xxs' | 'xs' | 'sm' | 'md' | 'lg';
  redRing?: boolean;
  bipolar?: boolean;
  unit?: string;
  subLabel?: string;
  darkLabel?: boolean;
  disabled?: boolean;
}

const KNOB_TICK_ANGLES = [-135, -90, -45, 0, 45, 90, 135];

export const RotaryKnob: React.FC<RotaryKnobProps> = React.memo(({
  label,
  midiId,
  value,
  min = 0,
  max = 10,
  step = 0.1,
  defaultValue,
  onChange,
  size = 'md',
  redRing = false,
  bipolar = false,
  unit = '',
  subLabel,
  darkLabel = false,
  disabled = false,
}) => {
  const [dragging, setDragging] = useState(false);
  const startYRef = useRef(0);
  const startValRef = useRef(value);
  const lastEmittedRef = useRef(value);
  const pendingValRef = useRef<number | null>(null);
  const rafIdRef = useRef(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  if (!dragging) {
    lastEmittedRef.current = value;
  }

  useEffect(() => {
    return () => {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  const midi = useMidiControllable({
    explicitId: midiId,
    label: `Knob ${label}`,
    kind: 'continuous',
    min,
    max,
    step,
    onContinuous: (val) => {
      if (!disabledRef.current) {
        onChangeRef.current(val);
      }
    },
  });

  const range = max - min;
  const norm = range <= 0 ? 0 : Math.max(0, Math.min(1, (value - min) / range));
  const angle = -135 + norm * 270;

  const pxSize =
    size === 'xxs' ? 17 : size === 'xs' ? 20 : size === 'sm' ? 30 : size === 'lg' ? 44 : 36;
  const padSize = size === 'xxs' ? 7 : size === 'xs' ? 10 : 14;

  const flushPending = () => {
    if (rafIdRef.current) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = 0;
    }
    if (pendingValRef.current !== null && pendingValRef.current !== lastEmittedRef.current) {
      const next = pendingValRef.current;
      pendingValRef.current = null;
      lastEmittedRef.current = next;
      onChangeRef.current(next);
    } else {
      pendingValRef.current = null;
    }
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    if (midi.handleLearnClick(e)) return;
    if (disabled) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(true);
    startYRef.current = e.clientY;
    startValRef.current = value;
    lastEmittedRef.current = value;
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const dy = startYRef.current - e.clientY;
    const raw = startValRef.current + (dy / 110) * range;
    const snapped = Math.round(raw / step) * step;
    const clamped = Math.max(min, Math.min(max, Number(snapped.toFixed(2))));
    const latest = pendingValRef.current ?? lastEmittedRef.current;
    if (clamped === latest) return;
    pendingValRef.current = clamped;
    if (!rafIdRef.current) {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = 0;
        const next = pendingValRef.current;
        pendingValRef.current = null;
        if (next !== null && next !== lastEmittedRef.current) {
          lastEmittedRef.current = next;
          onChangeRef.current(next);
        }
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (dragging) {
      flushPending();
      setDragging(false);
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (disabled) return;
    const wheelStep = step >= 1 ? step : step * 2;
    const delta = e.deltaY < 0 ? wheelStep : -wheelStep;
    const raw = value + delta;
    const snapped = Math.round(raw / step) * step;
    const clamped = Math.max(min, Math.min(max, Number(snapped.toFixed(2))));
    if (clamped !== lastEmittedRef.current) {
      lastEmittedRef.current = clamped;
      onChangeRef.current(clamped);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled || midi.isLearnMode) return;
    const resetVal = defaultValue !== undefined ? defaultValue : bipolar ? 0 : (min + max) / 2;
    lastEmittedRef.current = resetVal;
    onChangeRef.current(resetVal);
  };

  const learnRing = midi.isArmed
    ? 'ring-2 ring-amber-400 animate-pulse rounded-full'
    : midi.isLearnMode
    ? midi.mapping
      ? 'ring-2 ring-sky-400/80 rounded-full'
      : 'ring-1 ring-amber-400/40 rounded-full hover:ring-amber-300'
    : '';

  return (
    <div
      data-knob="true"
      onContextMenu={midi.handleContextMenu}
      className={`flex flex-col items-center select-none group relative ${disabled ? 'opacity-50' : ''}`}
    >
      <MidiLearnTag mapping={midi.mapping} isArmed={midi.isArmed} isLearnMode={midi.isLearnMode} />
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        onDoubleClick={handleDoubleClick}
        title={`${label}: ${value}${unit}${
          disabled ? ' (Bloqueado — ative LOOP para editar)' : ''
        }${
          midi.mapping
            ? ` · MIDI ${midi.mapping.msgType.toUpperCase()} ${midi.mapping.number} (CH ${midi.mapping.channel})`
            : ''
        } · Botão direito p/ mapear MIDI`}
        style={{ width: pxSize + padSize, height: pxSize + padSize }}
        className={`relative flex items-center justify-center touch-none ${
          disabled ? 'cursor-not-allowed' : 'cursor-ns-resize'
        } ${learnRing}`}
      >
        <svg
          width={pxSize + padSize}
          height={pxSize + padSize}
          viewBox="0 0 56 56"
          className="absolute inset-0 pointer-events-none"
        >
          {redRing && (
            <circle
              cx="28"
              cy="28"
              r="24"
              fill="none"
              stroke="#B91C1C"
              strokeWidth="4.5"
              strokeDasharray="113 150"
              strokeDashoffset="-19"
              transform="rotate(135 28 28)"
              opacity="0.88"
            />
          )}
          {KNOB_TICK_ANGLES.map((deg, idx) => (
            <line
              key={idx}
              x1="28"
              y1="3.5"
              x2="28"
              y2="6.5"
              stroke={deg === 0 && bipolar ? '#f87171' : '#94a3b8'}
              strokeWidth="1.2"
              transform={`rotate(${deg} 28 28)`}
              opacity="0.7"
            />
          ))}
        </svg>

        <div
          style={{
            width: pxSize,
            height: pxSize,
            transform: `rotate(${angle}deg)`,
          }}
          className="relative rounded-full bg-gradient-to-b from-[#3c4047] via-[#1f2329] to-[#111317] border border-black/80 shadow-[0_3px_6px_rgba(0,0,0,0.85),inset_0_1px_1px_rgba(255,255,255,0.25)] flex items-start justify-center"
        >
          <span className="w-[2.5px] h-[42%] mt-[2px] rounded-full bg-white" />
        </div>

        {dragging && (
          <div className="absolute -top-6 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-black/95 border border-sky-400/50 text-[10px] font-mono text-sky-200 tabular-nums whitespace-nowrap z-30 pointer-events-none">
            {value.toFixed(step >= 1 ? 0 : 1)}
            {unit}
          </div>
        )}
      </div>

      <span
        className={`font-semibold tracking-wider uppercase whitespace-nowrap leading-none mt-0.5 ${
          size === 'xxs' ? 'text-[6.5px]' : size === 'xs' ? 'text-[7.5px]' : 'text-[9px]'
        } ${darkLabel ? 'text-[#171d26]' : 'text-slate-200'}`}
      >
        {label}
      </span>
      {subLabel && (
        <span
          className={`font-mono uppercase leading-none mt-0.5 whitespace-nowrap ${
            size === 'xxs' ? 'text-[6px]' : size === 'xs' ? 'text-[7px]' : 'text-[8px]'
          } ${darkLabel ? 'text-slate-700' : 'text-slate-400'}`}
        >
          {subLabel}
        </span>
      )}
    </div>
  );
});

interface VerticalFaderProps {
  value: number; // 0..100
  onChange: (val: number) => void;
  meterKey?: MeterKey;
  isOn?: boolean;
  heightClass?: string;
  label?: string;
  midiId?: string;
}

export const VerticalFader: React.FC<VerticalFaderProps> = React.memo(({
  value,
  onChange,
  meterKey,
  isOn = true,
  heightClass = 'h-32',
  label,
  midiId,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const segmentRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const meterLevelRef = useRef(0);
  const lastLitCountRef = useRef(-1);
  const lastEmittedRef = useRef(value);
  const pendingValRef = useRef<number | null>(null);
  const rafIdRef = useRef(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  if (!dragging) {
    lastEmittedRef.current = value;
  }

  useEffect(() => {
    return () => {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  const midi = useMidiControllable({
    explicitId: midiId || (meterKey ? `fader.${meterKey}` : undefined),
    label: `Fader ${label || meterKey || 'Nível'}`,
    kind: 'continuous',
    min: 0,
    max: 100,
    step: 1,
    onContinuous: onChange,
  });

  useEffect(() => {
    const applyLitCount = (count: number) => {
      if (count === lastLitCountRef.current) return;
      lastLitCountRef.current = count;
      for (let i = 0; i < 14; i++) {
        const el = segmentRefs.current[i];
        if (!el) continue;
        if (i < count) {
          el.style.backgroundColor = i >= 12 ? '#ef4444' : i >= 9 ? '#fbbf24' : '#a3e635';
        } else {
          el.style.backgroundColor = '#1d242e';
        }
      }
    };

    if (!meterKey || !isOn) {
      meterLevelRef.current = 0;
      applyLitCount(0);
      return;
    }

    return subscribeMeter(() => {
      if (audioEngine.isMeterIdle() && meterLevelRef.current === 0 && lastLitCountRef.current === 0) {
        return false;
      }
      const lvl = audioEngine.getMeterLevel(meterKey);
      const decayed = meterLevelRef.current * 0.78;
      const next = lvl > decayed ? lvl : decayed < 0.015 ? 0 : decayed;
      if (next === 0 && meterLevelRef.current === 0 && lastLitCountRef.current === 0) return false;
      meterLevelRef.current = next;
      applyLitCount(Math.round(next * 14));
      return next > 0;
    });
  }, [meterKey, isOn]);

  const scheduleFromClientY = useCallback((clientY: number, immediate = false) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const rel = 1 - (clientY - rect.top) / rect.height;
    const clamped = Math.max(0, Math.min(100, Math.round(rel * 100)));
    if (immediate) {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      pendingValRef.current = null;
      if (clamped !== lastEmittedRef.current) {
        lastEmittedRef.current = clamped;
        onChangeRef.current(clamped);
      }
      return;
    }
    const latest = pendingValRef.current ?? lastEmittedRef.current;
    if (clamped === latest) return;
    pendingValRef.current = clamped;
    if (!rafIdRef.current) {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = 0;
        const next = pendingValRef.current;
        pendingValRef.current = null;
        if (next !== null && next !== lastEmittedRef.current) {
          lastEmittedRef.current = next;
          onChangeRef.current(next);
        }
      });
    }
  }, []);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    if (midi.handleLearnClick(e)) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(true);
    lastEmittedRef.current = value;
    scheduleFromClientY(e.clientY, true);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    scheduleFromClientY(e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (dragging) {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      if (pendingValRef.current !== null && pendingValRef.current !== lastEmittedRef.current) {
        const next = pendingValRef.current;
        pendingValRef.current = null;
        lastEmittedRef.current = next;
        onChangeRef.current(next);
      } else {
        pendingValRef.current = null;
      }
      setDragging(false);
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const segments = 14;

  const learnRing = midi.isArmed
    ? 'ring-2 ring-amber-400 animate-pulse rounded'
    : midi.isLearnMode
    ? midi.mapping
      ? 'ring-2 ring-sky-400/80 rounded'
      : 'ring-1 ring-amber-400/40 rounded hover:ring-amber-300'
    : '';

  return (
    <div
      onContextMenu={midi.handleContextMenu}
      className="relative flex flex-col items-center gap-1 select-none"
    >
      <MidiLearnTag mapping={midi.mapping} isArmed={midi.isArmed} isLearnMode={midi.isLearnMode} />
      <div className={`flex items-center gap-1.5 ${heightClass}`}>
        <div
          ref={trackRef}
          data-fader="true"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          title={`${label || 'Nível'}: ${value}%${
            midi.mapping
              ? ` · MIDI ${midi.mapping.msgType.toUpperCase()} ${midi.mapping.number} (CH ${midi.mapping.channel})`
              : ''
          } · Botão direito p/ mapear MIDI`}
          className={`relative w-6 h-full flex items-center justify-center cursor-ns-resize touch-none ${learnRing}`}
        >
          <div className="w-1.5 h-[90%] rounded-full bg-[#0c0e12] border border-black shadow-[inset_0_1px_3px_rgba(0,0,0,0.95)]" />
          <div className="absolute inset-y-2 left-0 w-1 flex flex-col justify-between pointer-events-none opacity-40">
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} className="w-1.5 h-[1px] bg-slate-300" />
            ))}
          </div>
          <div
            style={{
              bottom: `calc(${value}% * 0.82 + 2px)`,
            }}
            className="absolute left-1/2 -translate-x-1/2 w-7 h-5 rounded-[2px] border border-black/80 shadow-[0_3px_5px_rgba(0,0,0,0.85),0_1px_2px_rgba(0,0,0,0.9)] flex flex-col overflow-hidden pointer-events-none"
          >
            <div className="h-[52%] w-full bg-gradient-to-b from-[#e2e8f0] via-[#cbd5e1] to-[#94a3b8]" />
            <div className="h-[48%] w-full bg-gradient-to-b from-[#94a3b8] via-[#64748b] to-[#475569] border-t border-black/40 flex items-center justify-center">
              <span className="w-full h-[1.5px] bg-red-600 shadow-[0_0_4px_#ef4444]" />
            </div>
          </div>
        </div>

        <div style={{ contain: 'layout style' }} className="flex flex-col-reverse justify-between h-[92%] w-2.5 bg-[#0e1116] p-[2px] rounded-[2px] border border-black/70">
          {Array.from({ length: segments }).map((_, idx) => (
            <span
              key={idx}
              ref={(el) => {
                segmentRefs.current[idx] = el;
              }}
              style={{ backgroundColor: '#1d242e' }}
              className="w-full h-[3px] rounded-[1px]"
            />
          ))}
        </div>
      </div>
      {label && (
        <span className="text-[9px] font-mono text-slate-300 tabular-nums">{label}</span>
      )}
    </div>
  );
});

interface HardwareButtonProps {
  label?: string;
  midiId?: string;
  onClick: () => void;
  active?: boolean;
  ledColor?: 'red' | 'amber' | 'green' | 'blue';
  variant?: 'black' | 'gray' | 'red';
  size?: 'xs' | 'sm' | 'md';
  redFrame?: boolean;
  darkLabel?: boolean;
  className?: string;
  title?: string;
}

export const HardwareButton: React.FC<HardwareButtonProps> = React.memo(({
  label,
  midiId,
  onClick,
  active,
  ledColor = 'red',
  variant = 'black',
  size = 'sm',
  redFrame = false,
  darkLabel = false,
  className = '',
  title,
}) => {
  const midi = useMidiControllable({
    explicitId: midiId,
    label: `Botão ${label || title || 'Switch'}`,
    kind: 'toggle',
    onTrigger: onClick,
  });

  const btnStyle =
    variant === 'gray'
      ? 'stage-button-gray'
      : variant === 'red'
      ? 'stage-button-red'
      : 'stage-button-bevel';

  const dim =
    size === 'xs'
      ? 'w-6 h-3.5'
      : size === 'md'
      ? 'w-11 h-6'
      : 'w-9 h-5';

  const learnRing = midi.isArmed
    ? 'ring-2 ring-amber-400 animate-pulse'
    : midi.isLearnMode
    ? midi.mapping
      ? 'ring-2 ring-sky-400'
      : 'ring-1 ring-amber-400/50 hover:ring-amber-300'
    : redFrame
    ? 'ring-2 ring-[#8c1826] ring-offset-1 ring-offset-[#242d39]'
    : '';

  return (
    <div
      onContextMenu={midi.handleContextMenu}
      className={`relative inline-flex flex-col items-center gap-0.5 ${className}`}
    >
      <MidiLearnTag mapping={midi.mapping} isArmed={midi.isArmed} isLearnMode={midi.isLearnMode} />
      <button
        type="button"
        onClick={(e) => {
          if (midi.handleLearnClick(e)) return;
          onClick();
        }}
        title={`${title || label || 'Botão'}${
          midi.mapping
            ? ` · MIDI ${midi.mapping.msgType.toUpperCase()} ${midi.mapping.number} (CH ${midi.mapping.channel})`
            : ''
        } · Botão direito p/ mapear MIDI`}
        className={`relative flex items-center justify-center rounded-[3px] border border-black/80 cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-400 ${btnStyle} ${dim} ${learnRing}`}
      >
        {active !== undefined && (
          <LedDot active={active} color={ledColor} size="xs" />
        )}
      </button>
      {label && (
        <span
          className={`font-semibold tracking-wider uppercase whitespace-nowrap leading-none ${
            size === 'xs' ? 'text-[7.5px]' : 'text-[8.5px]'
          } ${darkLabel ? 'text-[#171d26]' : 'text-slate-200'}`}
        >
          {label}
        </span>
      )}
    </div>
  );
});

export const OctaveZoneStrip: React.FC<{
  octave: number;
  onOctaveChange: (oct: number) => void;
  kbZone: KbZoneMask;
  onZoneChange: (zone: KbZoneMask) => void;
}> = React.memo(({ octave, onOctaveChange, kbZone, onZoneChange }) => {
  const octDownMidi = useMidiControllable({
    explicitId: 'octave.down',
    label: 'Octave Down',
    kind: 'trigger',
    onTrigger: () => onOctaveChange(Math.max(-2, octave - 1)),
  });
  const octUpMidi = useMidiControllable({
    explicitId: 'octave.up',
    label: 'Octave Up',
    kind: 'trigger',
    onTrigger: () => onOctaveChange(Math.min(2, octave + 1)),
  });

  return (
    <div className="flex flex-col items-center gap-1.5 pt-1 border-t border-white/10 w-full">
      <div className="flex flex-col items-center gap-0.5">
        <div className="flex items-center justify-center gap-1 text-[8px] font-bold tracking-wider text-slate-300 uppercase whitespace-nowrap">
          <span>◄ OCTAVE ►</span>
          <span className="w-3 text-center font-mono text-sky-300 tabular-nums">
            {octave > 0 ? `+${octave}` : octave}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <div className="relative" onContextMenu={octDownMidi.handleContextMenu}>
            <MidiLearnTag
              mapping={octDownMidi.mapping}
              isArmed={octDownMidi.isArmed}
              isLearnMode={octDownMidi.isLearnMode}
            />
            <button
              type="button"
              onClick={(e) => {
                if (octDownMidi.handleLearnClick(e)) return;
                onOctaveChange(Math.max(-2, octave - 1));
              }}
              title="Diminuir 1 oitava (Botão direito p/ MIDI)"
              className={`w-7 h-4 rounded-[3px] border border-black/80 stage-button-bevel cursor-pointer ${
                octDownMidi.isArmed
                  ? 'ring-2 ring-amber-400 animate-pulse'
                  : octDownMidi.isLearnMode && octDownMidi.mapping
                  ? 'ring-2 ring-sky-400'
                  : ''
              }`}
            />
          </div>
          <div className="relative" onContextMenu={octUpMidi.handleContextMenu}>
            <MidiLearnTag
              mapping={octUpMidi.mapping}
              isArmed={octUpMidi.isArmed}
              isLearnMode={octUpMidi.isLearnMode}
            />
            <button
              type="button"
              onClick={(e) => {
                if (octUpMidi.handleLearnClick(e)) return;
                onOctaveChange(Math.min(2, octave + 1));
              }}
              title="Aumentar 1 oitava (Botão direito p/ MIDI)"
              className={`w-7 h-4 rounded-[3px] border border-black/80 stage-button-bevel cursor-pointer ${
                octUpMidi.isArmed
                  ? 'ring-2 ring-amber-400 animate-pulse'
                  : octUpMidi.isLearnMode && octUpMidi.mapping
                  ? 'ring-2 ring-sky-400'
                  : ''
              }`}
            />
          </div>
        </div>
      </div>

      <HardwareButton
        midiId="kb.zone.split"
        label={
          kbZone === 4
            ? 'SPLIT'
            : kbZone === 1
            ? 'SPLIT:LO'
            : kbZone === 3
            ? 'SPLIT:HI'
            : 'SPLIT:MID'
        }
        size="xs"
        className="w-[54px]"
        active={kbZone !== 4}
        ledColor="red"
        onClick={() => {
          const nextZone = kbZone === 4 ? 1 : kbZone === 1 ? 3 : 4;
          onZoneChange(nextZone as KbZoneMask);
        }}
        title={`Split da seção: ${
          kbZone === 1
            ? 'LO (Grave - antes do Split)'
            : kbZone === 3
            ? 'HI (Agudo - após o Split)'
            : 'FULL / ALL (Teclado Inteiro)'
        } · Clique para alternar`}
      />
    </div>
  );
});

export const SectionHeaderBar: React.FC<{
  title: string;
  subtitle?: string;
  on: boolean;
  onToggle: () => void;
  fxFocus: boolean;
  onToggleFxFocus: () => void;
  solo?: boolean;
  onToggleSolo?: () => void;
  rightBadge?: string;
}> = React.memo(({
  title,
  subtitle = '',
  on,
  onToggle,
  fxFocus,
  onToggleFxFocus,
  solo,
  onToggleSolo,
  rightBadge,
}) => {
  const onMidi = useMidiControllable({
    explicitId: 'section.on',
    label: `${title} ON/OFF`,
    kind: 'toggle',
    onTrigger: onToggle,
  });
  const fxMidi = useMidiControllable({
    explicitId: 'section.fxfocus',
    label: `${title} FX FOCUS`,
    kind: 'toggle',
    onTrigger: onToggleFxFocus,
  });
  const soloMidi = useMidiControllable({
    explicitId: 'section.solo',
    label: `${title} SOLO`,
    kind: 'toggle',
    onTrigger: () => onToggleSolo?.(),
  });

  return (
    <div className="flex items-stretch h-7 rounded-t-md overflow-hidden border-b border-black/60 shrink-0">
      <div className="stage-steel-header px-2.5 py-0.5 flex items-center gap-3 text-[#1e242d] shrink-0">
        <div className="flex flex-col leading-none">
          <span className="font-display font-extrabold text-xs tracking-wide uppercase whitespace-nowrap">
            {title}
          </span>
          {subtitle && (
            <span className="text-[7.5px] font-bold tracking-[0.14em] text-[#454f5e] uppercase">
              {subtitle}
            </span>
          )}
        </div>

        <button
          type="button"
          onContextMenu={fxMidi.handleContextMenu}
          onClick={(e) => {
            if (fxMidi.handleLearnClick(e)) return;
            onToggleFxFocus();
          }}
          title="FX Focus (Botão direito p/ MIDI)"
          className={`relative flex items-center gap-1 cursor-pointer group px-1 rounded ${
            fxMidi.isArmed
              ? 'ring-2 ring-amber-500 animate-pulse'
              : fxMidi.isLearnMode && fxMidi.mapping
              ? 'ring-2 ring-sky-500'
              : ''
          }`}
        >
          <LedDot active={fxFocus} color="amber" size="xs" />
          <span className="text-[7.5px] font-bold tracking-wider text-[#2f3744] whitespace-nowrap">
            FX
          </span>
        </button>

        <div className="flex items-center gap-2">
          <div className="flex items-center justify-center gap-1.5 bg-black/10 px-1.5 py-0.5 rounded border border-black/30 w-[68px] shrink-0">
            <LedDot active={true} color={on ? 'green' : 'red'} size="sm" />
            <span className="text-[8.5px] font-mono font-bold tracking-wider text-slate-950 w-[34px] text-center">
              {on ? 'ACTIVE' : 'BYPASS'}
            </span>
          </div>
          <button
            type="button"
            onContextMenu={onMidi.handleContextMenu}
            onClick={(e) => {
              if (onMidi.handleLearnClick(e)) return;
              onToggle();
            }}
            title={`Ligar / Desligar ${title} (Botão direito p/ MIDI)`}
            className={`relative w-8 h-4 rounded-[3px] border border-black/80 stage-button-bevel cursor-pointer ${
              onMidi.isArmed
                ? 'ring-2 ring-amber-400 animate-pulse'
                : onMidi.isLearnMode && onMidi.mapping
                ? 'ring-2 ring-sky-400'
                : ''
            }`}
          />
          {onToggleSolo && (
            <button
              type="button"
              onContextMenu={soloMidi.handleContextMenu}
              onClick={(e) => {
                if (soloMidi.handleLearnClick(e)) return;
                onToggleSolo();
              }}
              title="Solo neste módulo (Botão direito p/ MIDI)"
              className={`text-[8px] font-bold px-1.5 py-0.5 rounded cursor-pointer whitespace-nowrap ${
                solo ? 'bg-[#8c1826] border border-[#c23b48]/50 text-white' : 'text-[#2f3744] hover:bg-black/10'
              } ${
                soloMidi.isArmed
                  ? 'ring-2 ring-amber-400 animate-pulse'
                  : soloMidi.isLearnMode && soloMidi.mapping
                  ? 'ring-2 ring-sky-500'
                  : ''
              }`}
            >
              SOLO
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 stage-red-chassis px-2.5 flex items-center justify-end min-w-0 overflow-hidden">
        {rightBadge && (
          <span className="w-full text-right text-xs font-mono font-bold text-amber-300 tracking-wider uppercase truncate tabular-nums drop-shadow">
            {rightBadge}
          </span>
        )}
      </div>
    </div>
  );
});

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { audioEngine } from '../audio/WorkstationAudioEngine';

export type MidiControlKind = 'continuous' | 'toggle' | 'trigger';

export interface MidiMappingEntry {
  controlId: string;
  label: string;
  kind: MidiControlKind;
  msgType: 'cc' | 'note';
  channel: number; // 0 = Any, 1..16
  number: number; // CC# or Note# 0..127
  min: number;
  max: number;
  step: number;
}

export interface ArmedMidiControl {
  controlId: string;
  label: string;
  kind: MidiControlKind;
  min: number;
  max: number;
  step: number;
}

interface RegisteredControl {
  kind: MidiControlKind;
  min: number;
  max: number;
  step: number;
  onContinuous?: (value: number) => void;
  onTrigger?: () => void;
}

interface MidiMappingContextValue {
  midiLearnActive: boolean;
  setMidiLearnActive: (active: boolean) => void;
  armedControl: ArmedMidiControl | null;
  armControl: (ctrl: ArmedMidiControl) => void;
  cancelArm: () => void;
  mappings: Record<string, MidiMappingEntry>;
  removeMapping: (controlId: string) => void;
  clearAllMappings: () => void;
  updateMappingManual: (controlId: string, patch: Partial<MidiMappingEntry>) => void;
  importMappings: (entries: Record<string, MidiMappingEntry>) => void;
  registerControl: (controlId: string, config: RegisteredControl) => () => void;
  simulateIncomingMidi: (msgType: 'cc' | 'note', channel: number, number: number, value: number) => void;
}

const STORAGE_KEY = 'workestra_midi_mappings_v1';

const MidiMappingContext = createContext<MidiMappingContextValue | null>(null);
const MidiBannerContext = createContext<string | null>(null);
const MidiSectionContext = createContext<string>('global');

export const MidiSectionProvider: React.FC<{ prefix: string; children: React.ReactNode }> = React.memo(({
  prefix,
  children,
}) => {
  return <MidiSectionContext.Provider value={prefix}>{children}</MidiSectionContext.Provider>;
});

export function useMidiSectionPrefix() {
  return useContext(MidiSectionContext);
}

const MidiBannerIsolatedHost: React.FC<{
  subscribe: (cb: (msg: string | null) => void) => () => void;
  children: React.ReactNode;
}> = ({ subscribe, children }) => {
  const [banner, setBanner] = useState<string | null>(null);
  useEffect(() => subscribe(setBanner), [subscribe]);
  return <MidiBannerContext.Provider value={banner}>{children}</MidiBannerContext.Provider>;
};

export function useMidiLearnBanner(): string | null {
  return useContext(MidiBannerContext);
}

export const MidiMappingProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [midiLearnActive, setMidiLearnActive] = useState(false);
  const [armedControl, setArmedControl] = useState<ArmedMidiControl | null>(null);
  const [mappings, setMappings] = useState<Record<string, MidiMappingEntry>>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw) as Record<string, MidiMappingEntry>;
    } catch {
      // ignore
    }
    return {};
  });

  const registryRef = useRef<Map<string, RegisteredControl>>(new Map());
  const prevToggleCcRef = useRef<Map<string, number>>(new Map());
  const mappingIndexRef = useRef<Map<string, MidiMappingEntry[]>>(new Map());
  const armedRef = useRef(armedControl);
  const bannerListenersRef = useRef<Set<(msg: string | null) => void>>(new Set());
  const bannerTimerRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  armedRef.current = armedControl;

  useEffect(() => {
    const idxMap = new Map<string, MidiMappingEntry[]>();
    for (const key in mappings) {
      if (!Object.prototype.hasOwnProperty.call(mappings, key)) continue;
      const entry = mappings[key];
      const bucketKey = `${entry.msgType}:${entry.number}`;
      const list = idxMap.get(bucketKey);
      if (list) list.push(entry);
      else idxMap.set(bucketKey, [entry]);
    }
    mappingIndexRef.current = idxMap;

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(mappings));
      } catch {
        // ignore
      }
    }, 400);
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [mappings]);

  const subscribeBanner = useCallback((cb: (msg: string | null) => void) => {
    bannerListenersRef.current.add(cb);
    return () => {
      bannerListenersRef.current.delete(cb);
    };
  }, []);

  const showBanner = useCallback((msg: string) => {
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
    }
    for (const cb of bannerListenersRef.current) cb(msg);
    bannerTimerRef.current = window.setTimeout(() => {
      bannerTimerRef.current = null;
      for (const cb of bannerListenersRef.current) cb(null);
    }, 2600);
  }, []);

  const registerControl = useCallback((controlId: string, config: RegisteredControl) => {
    registryRef.current.set(controlId, config);
    return () => {
      registryRef.current.delete(controlId);
    };
  }, []);

  const armControl = useCallback((ctrl: ArmedMidiControl) => {
    setArmedControl(ctrl);
  }, []);

  const cancelArm = useCallback(() => {
    setArmedControl(null);
  }, []);

  const removeMapping = useCallback((controlId: string) => {
    setMappings((prev) => {
      const next = { ...prev };
      delete next[controlId];
      return next;
    });
  }, []);

  const clearAllMappings = useCallback(() => {
    setMappings({});
    showBanner('Todos os mapeamentos MIDI foram limpos.');
  }, [showBanner]);

  const updateMappingManual = useCallback((controlId: string, patch: Partial<MidiMappingEntry>) => {
    setMappings((prev) => {
      const existing = prev[controlId];
      if (!existing) return prev;
      return { ...prev, [controlId]: { ...existing, ...patch } };
    });
  }, []);

  const importMappings = useCallback((entries: Record<string, MidiMappingEntry>) => {
    setMappings(entries);
    showBanner('Mapeamento MIDI importado com sucesso.');
  }, [showBanner]);

  const handleIncomingMidi = useCallback(
    (ev: { msgType: 'cc' | 'note'; channel: number; number: number; value: number }): boolean => {
      // 1. Capture mode if a control is armed
      const armed = armedRef.current;
      if (armed) {
        const entry: MidiMappingEntry = {
          controlId: armed.controlId,
          label: armed.label,
          kind: armed.kind,
          msgType: ev.msgType,
          channel: ev.channel,
          number: ev.number,
          min: armed.min,
          max: armed.max,
          step: armed.step,
        };
        setMappings((prev) => ({ ...prev, [armed.controlId]: entry }));
        setArmedControl(null);
        showBanner(
          `Mapeado: ${armed.label} → ${ev.msgType === 'cc' ? `CC ${ev.number}` : `Nota ${ev.number}`} (CH ${ev.channel})`
        );
        return true; // consume event so it doesn't play notes while learning
      }

      // 2. O(1) lookup to any mapped controls matching (msgType, number, channel)
      const candidates = mappingIndexRef.current.get(`${ev.msgType}:${ev.number}`);
      if (!candidates) return false;

      let consumed = false;
      for (let i = 0; i < candidates.length; i++) {
        const mapping = candidates[i];
        if (mapping.channel !== 0 && mapping.channel !== ev.channel) continue;

        const handler = registryRef.current.get(mapping.controlId);
        if (!handler) continue;

        if (handler.kind === 'continuous' && handler.onContinuous) {
          const norm = Math.max(0, Math.min(1, ev.value / 127));
          const raw = handler.min + norm * (handler.max - handler.min);
          const snapped = Math.round(raw / handler.step) * handler.step;
          const clamped = Math.max(handler.min, Math.min(handler.max, Number(snapped.toFixed(2))));
          handler.onContinuous(clamped);
        } else if (handler.onTrigger) {
          if (ev.msgType === 'note') {
            if (ev.value > 0) {
              handler.onTrigger();
              consumed = true;
            }
          } else {
            // CC toggle/trigger: fire on rising edge >= 64
            const ccKey = `${mapping.controlId}:${ev.channel}:${ev.number}`;
            const prevVal = prevToggleCcRef.current.get(ccKey) ?? 0;
            prevToggleCcRef.current.set(ccKey, ev.value);
            if (prevVal < 64 && ev.value >= 64) {
              handler.onTrigger();
            }
          }
        }
      }

      return consumed;
    },
    [showBanner]
  );

  useEffect(() => {
    audioEngine.setRawMidiIntercept(handleIncomingMidi);
    return () => audioEngine.setRawMidiIntercept(null);
  }, [handleIncomingMidi]);

  const simulateIncomingMidi = useCallback(
    (msgType: 'cc' | 'note', channel: number, number: number, value: number) => {
      handleIncomingMidi({ msgType, channel, number, value });
    },
    [handleIncomingMidi]
  );

  const handleSetMidiLearnActive = useCallback((active: boolean) => {
    setMidiLearnActive(active);
    if (!active) setArmedControl(null);
  }, []);

  const contextValue = useMemo<MidiMappingContextValue>(
    () => ({
      midiLearnActive,
      setMidiLearnActive: handleSetMidiLearnActive,
      armedControl,
      armControl,
      cancelArm,
      mappings,
      removeMapping,
      clearAllMappings,
      updateMappingManual,
      importMappings,
      registerControl,
      simulateIncomingMidi,
    }),
    [
      midiLearnActive,
      handleSetMidiLearnActive,
      armedControl,
      armControl,
      cancelArm,
      mappings,
      removeMapping,
      clearAllMappings,
      updateMappingManual,
      importMappings,
      registerControl,
      simulateIncomingMidi,
    ]
  );

  return (
    <MidiMappingContext.Provider value={contextValue}>
      <MidiBannerIsolatedHost subscribe={subscribeBanner}>{children}</MidiBannerIsolatedHost>
    </MidiMappingContext.Provider>
  );
};

export function useMidiMapping() {
  const ctx = useContext(MidiMappingContext);
  if (!ctx) throw new Error('useMidiMapping must be used inside MidiMappingProvider');
  return ctx;
}

/**
 * Hook for any UI control (knob, fader, button, slider, pad) to automatically register for MIDI control & MIDI Learn.
 */
export function useMidiControllable(opts: {
  explicitId?: string;
  label: string;
  kind: MidiControlKind;
  min?: number;
  max?: number;
  step?: number;
  passive?: boolean;
  onContinuous?: (val: number) => void;
  onTrigger?: () => void;
}) {
  const ctx = useMidiMapping();
  const prefix = useMidiSectionPrefix();
  const controlId = opts.explicitId
    ? `${prefix}:${opts.explicitId}`
    : `${prefix}:${opts.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const fullLabel = `${prefix.toUpperCase()} · ${opts.label}`;

  const onContinuousRef = useRef(opts.onContinuous);
  const onTriggerRef = useRef(opts.onTrigger);
  onContinuousRef.current = opts.onContinuous;
  onTriggerRef.current = opts.onTrigger;

  const min = opts.min ?? 0;
  const max = opts.max ?? 100;
  const step = opts.step ?? 1;

  useEffect(() => {
    if (opts.passive) return;
    return ctx.registerControl(controlId, {
      kind: opts.kind,
      min,
      max,
      step,
      onContinuous: (v) => onContinuousRef.current?.(v),
      onTrigger: () => onTriggerRef.current?.(),
    });
  }, [controlId, opts.kind, opts.passive, min, max, step, ctx.registerControl]);

  const mapping = ctx.mappings[controlId];
  const isArmed = ctx.armedControl?.controlId === controlId;
  const isLearnMode = ctx.midiLearnActive;

  const handleLearnClick = (e: React.SyntheticEvent): boolean => {
    if (!ctx.midiLearnActive) return false;
    e.preventDefault();
    e.stopPropagation();
    ctx.armControl({
      controlId,
      label: fullLabel,
      kind: opts.kind,
      min,
      max,
      step,
    });
    return true;
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    ctx.setMidiLearnActive(true);
    ctx.armControl({
      controlId,
      label: fullLabel,
      kind: opts.kind,
      min,
      max,
      step,
    });
  };

  return {
    controlId,
    fullLabel,
    mapping,
    isArmed,
    isLearnMode,
    handleLearnClick,
    handleContextMenu,
  };
}

export const MidiLearnTag: React.FC<{
  mapping?: MidiMappingEntry;
  isArmed: boolean;
  isLearnMode: boolean;
}> = React.memo(({ mapping, isArmed, isLearnMode }) => {
  if (!isLearnMode && !isArmed) return null;
  if (isArmed) {
    return (
      <span className="pointer-events-none absolute -top-2.5 left-1/2 -translate-x-1/2 px-1 py-0 rounded bg-amber-400 text-black font-mono font-bold text-[7.5px] leading-tight whitespace-nowrap z-30 shadow">
        MIDI?
      </span>
    );
  }
  if (mapping) {
    return (
      <span className="pointer-events-none absolute -top-2 left-1/2 -translate-x-1/2 px-1 py-0 rounded bg-sky-500 text-slate-950 font-mono font-bold text-[7.5px] leading-tight whitespace-nowrap z-30 shadow">
        {mapping.msgType === 'cc' ? `CC${mapping.number}` : `N${mapping.number}`}
      </span>
    );
  }
  return null;
});

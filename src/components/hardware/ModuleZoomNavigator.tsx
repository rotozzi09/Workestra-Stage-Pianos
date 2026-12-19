import React, { useEffect, useMemo } from 'react';
import { ChevronLeft, ChevronRight, Radio, X } from 'lucide-react';
import { MidiLearnTag, useMidiControllable } from '../../context/MidiMappingContext';

export type ZoomModuleId = 'organ' | 'piano' | 'synth' | 'strings' | 'pads' | 'drums';

export interface ZoomModuleMeta {
  id: ZoomModuleId;
  label: string;
  short: string;
}

export const ZOOM_MODULES: ZoomModuleMeta[] = [
  { id: 'organ', label: 'ORGAN', short: 'Organ' },
  { id: 'piano', label: "PIANOS / EP'S", short: 'Piano' },
  { id: 'synth', label: 'SYNTH / LEAD', short: 'Synth' },
  { id: 'strings', label: 'STRINGS', short: 'Strings' },
  { id: 'pads', label: 'PADS CONTÍNUOS', short: 'Pads' },
  { id: 'drums', label: 'DRUM PADS', short: 'Drums' },
];

export const ZOOM_MODULE_ORDER: ZoomModuleId[] = ZOOM_MODULES.map((m) => m.id);

interface ModuleZoomNavigatorProps {
  maximizedModule: ZoomModuleId | null;
  onPrev: () => void;
  onNext: () => void;
  onSelectModule: (id: ZoomModuleId) => void;
  onClose: () => void;
}

export const ModuleZoomNavigator: React.FC<ModuleZoomNavigatorProps> = React.memo(({
  maximizedModule,
  onPrev,
  onNext,
  onSelectModule,
  onClose,
}) => {
  const prevMidi = useMidiControllable({
    explicitId: 'nav.prev',
    label: 'Módulo Anterior (Zoom)',
    kind: 'trigger',
    onTrigger: onPrev,
  });

  const nextMidi = useMidiControllable({
    explicitId: 'nav.next',
    label: 'Próximo Módulo (Zoom)',
    kind: 'trigger',
    onTrigger: onNext,
  });

  // Keyboard navigation when zoomed
  useEffect(() => {
    if (!maximizedModule) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onNext();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [maximizedModule, onPrev, onNext, onClose]);

  const currentIndex = useMemo(() => {
    if (!maximizedModule) return -1;
    return ZOOM_MODULES.findIndex((m) => m.id === maximizedModule);
  }, [maximizedModule]);

  const currentModule = currentIndex >= 0 ? ZOOM_MODULES[currentIndex] : null;
  const prevModule =
    currentIndex >= 0
      ? ZOOM_MODULES[(currentIndex - 1 + ZOOM_MODULES.length) % ZOOM_MODULES.length]
      : ZOOM_MODULES[0];
  const nextModule =
    currentIndex >= 0
      ? ZOOM_MODULES[(currentIndex + 1) % ZOOM_MODULES.length]
      : ZOOM_MODULES[0];

  // If not zoomed, but MIDI learn is active, show quick mapping helper chips
  if (!maximizedModule) {
    if (!prevMidi.isLearnMode && !prevMidi.isArmed && !nextMidi.isArmed) {
      return null;
    }
    return (
      <div className="fixed bottom-24 right-4 z-50 flex items-center gap-2 p-2 rounded-lg bg-slate-900 border border-amber-400/60 shadow-2xl select-none">
        <span className="text-[10px] font-bold text-amber-300 uppercase tracking-wider flex items-center gap-1 font-mono">
          <Radio className="w-3 h-3 text-amber-400 animate-pulse" />
          Zoom Nav MIDI:
        </span>
        <button
          type="button"
          onClick={(e) => {
            if (prevMidi.handleLearnClick(e)) return;
            onPrev();
          }}
          onContextMenu={prevMidi.handleContextMenu}
          className={`relative px-2.5 py-1 rounded text-[11px] font-mono font-bold border transition-colors cursor-pointer ${
            prevMidi.isArmed
              ? 'bg-amber-400 text-slate-950 border-amber-200 animate-pulse'
              : prevMidi.mapping
              ? 'bg-sky-950 text-sky-200 border-sky-400'
              : 'bg-slate-800 text-slate-200 border-slate-700 hover:border-amber-400'
          }`}
          title="Clique para mapear Módulo Anterior (Zoom)"
        >
          <MidiLearnTag
            mapping={prevMidi.mapping}
            isArmed={prevMidi.isArmed}
            isLearnMode={prevMidi.isLearnMode}
          />
          ◄ Anterior
        </button>
        <button
          type="button"
          onClick={(e) => {
            if (nextMidi.handleLearnClick(e)) return;
            onNext();
          }}
          onContextMenu={nextMidi.handleContextMenu}
          className={`relative px-2.5 py-1 rounded text-[11px] font-mono font-bold border transition-colors cursor-pointer ${
            nextMidi.isArmed
              ? 'bg-amber-400 text-slate-950 border-amber-200 animate-pulse'
              : nextMidi.mapping
              ? 'bg-sky-950 text-sky-200 border-sky-400'
              : 'bg-slate-800 text-slate-200 border-slate-700 hover:border-amber-400'
          }`}
          title="Clique para mapear Próximo Módulo (Zoom)"
        >
          <MidiLearnTag
            mapping={nextMidi.mapping}
            isArmed={nextMidi.isArmed}
            isLearnMode={nextMidi.isLearnMode}
          />
          Próximo ►
        </button>
      </div>
    );
  }

  const prevLearnRing = prevMidi.isArmed
    ? 'ring-4 ring-amber-400 animate-pulse'
    : prevMidi.isLearnMode
    ? prevMidi.mapping
      ? 'ring-2 ring-sky-400'
      : 'ring-2 ring-amber-400/70 hover:ring-amber-300'
    : '';

  const nextLearnRing = nextMidi.isArmed
    ? 'ring-4 ring-amber-400 animate-pulse'
    : nextMidi.isLearnMode
    ? nextMidi.mapping
      ? 'ring-2 ring-sky-400'
      : 'ring-2 ring-amber-400/70 hover:ring-amber-300'
    : '';

  return (
    <>
      {/* Backdrop: click on blank area to dismiss zoom */}
      <div
        onClick={onClose}
        className="fixed inset-0 z-40 bg-black/85 select-none"
        title="Clique fora para restaurar (ESC)"
      />

      {/* Top HUD bar with module dots & navigation */}
      <div className="fixed top-3 left-1/2 -translate-x-1/2 z-[48] flex items-center gap-2 sm:gap-3 px-3.5 py-1.5 rounded-full bg-[#0d1117] border border-white/20 shadow-[0_12px_40px_rgba(0,0,0,0.85)] select-none">
        {/* Module Position and Name */}
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-red-500 shadow-[0_0_8px_#ef4444]" />
          <span className="text-xs font-black tracking-widest text-white uppercase font-display">
            {currentModule?.label}
          </span>
          <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-[#4a0b13]/85 border border-[#96232b]/70 text-[#f3aeb5]">
            {currentIndex + 1} / {ZOOM_MODULES.length}
          </span>
        </div>

        <span className="w-px h-3.5 bg-white/20" />

        {/* Quick pills to jump directly to any module */}
        <div className="hidden md:flex items-center gap-1">
          {ZOOM_MODULES.map((m) => {
            const active = m.id === maximizedModule;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onSelectModule(m.id)}
                title={`Mudar zoom para ${m.label}`}
                className={`px-2 py-0.5 rounded text-[10px] font-mono transition-all cursor-pointer ${
                  active
                    ? 'bg-[#96232b] text-white font-bold shadow-[0_0_10px_rgba(150,35,43,0.55)]'
                    : 'text-slate-400 hover:text-white hover:bg-white/10'
                }`}
              >
                {m.short}
              </button>
            );
          })}
        </div>

        <span className="hidden sm:inline-block w-px h-3.5 bg-white/20" />

        {/* Keyboard shortcut hint */}
        <div className="hidden sm:flex items-center gap-1 text-[10px] font-mono text-slate-400">
          <kbd className="px-1 py-0.5 rounded bg-white/10 text-slate-300 font-mono text-[9px]">←</kbd>
          <kbd className="px-1 py-0.5 rounded bg-white/10 text-slate-300 font-mono text-[9px]">→</kbd>
          <span className="text-slate-400">Navegar</span>
        </div>

        <span className="w-px h-3.5 bg-white/20" />

        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          title="Minimizar módulo (ESC)"
          className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/10 hover:bg-[#96232b]/85 text-slate-200 hover:text-white text-xs font-mono transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
          <span className="hidden xs:inline">ESC</span>
        </button>
      </div>

      {/* Left Navigation Arrow */}
      <div className="fixed left-2 sm:left-4 md:left-6 lg:left-8 top-1/2 -translate-y-1/2 z-[48] flex flex-col items-center select-none">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (prevMidi.handleLearnClick(e)) return;
            onPrev();
          }}
          onContextMenu={prevMidi.handleContextMenu}
          title={`Módulo anterior: ${prevModule.label} (Tecla ← ou clique com botão direito para vincular MIDI)`}
          className={`group relative flex flex-col items-center justify-center w-12 sm:w-16 h-28 sm:h-36 rounded-xl sm:rounded-2xl bg-gradient-to-b from-[#1c222c]/95 via-[#131822]/95 to-[#0b0e14]/95 border border-white/20 hover:border-[#b8323e]/85 shadow-[0_16px_40px_rgba(0,0,0,0.88),inset_0_1px_0_rgba(255,255,255,0.2)] active:scale-95 active:bg-[#200e12] transition-all duration-150 cursor-pointer ${prevLearnRing}`}
        >
          <MidiLearnTag
            mapping={prevMidi.mapping}
            isArmed={prevMidi.isArmed}
            isLearnMode={prevMidi.isLearnMode}
          />

          {/* Accent side strip */}
          <div className="absolute left-0 top-3 bottom-3 w-1 sm:w-1.5 rounded-r bg-[#8c1826]/70 group-hover:bg-[#b8323e] group-hover:shadow-[0_0_8px_#b8323e] transition-all" />

          {/* Glowing LED dot */}
          <span className="w-1.5 h-1.5 rounded-full bg-red-500 shadow-[0_0_6px_#ef4444] mb-1 sm:mb-2" />

          {/* Chevron icon */}
          <ChevronLeft className="w-7 h-7 sm:w-9 sm:h-9 text-slate-200 group-hover:text-white group-hover:-translate-x-1 transition-transform" />

          {/* Target module short name */}
          <span className="mt-1 sm:mt-1.5 text-[9px] sm:text-[10px] font-mono font-bold tracking-wider text-slate-300 group-hover:text-red-300 uppercase truncate max-w-[90%] text-center">
            {prevModule.short}
          </span>

          {/* Key shortcut label */}
          <span className="mt-0.5 text-[8px] font-mono text-slate-500 group-hover:text-slate-400">
            [ ← ]
          </span>
        </button>

        <span className="mt-2 text-[9px] font-mono tracking-widest text-slate-400 uppercase opacity-75 font-semibold">
          ANTERIOR
        </span>
      </div>

      {/* Right Navigation Arrow */}
      <div className="fixed right-2 sm:right-4 md:right-6 lg:right-8 top-1/2 -translate-y-1/2 z-[48] flex flex-col items-center select-none">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (nextMidi.handleLearnClick(e)) return;
            onNext();
          }}
          onContextMenu={nextMidi.handleContextMenu}
          title={`Próximo módulo: ${nextModule.label} (Tecla → ou clique com botão direito para vincular MIDI)`}
          className={`group relative flex flex-col items-center justify-center w-12 sm:w-16 h-28 sm:h-36 rounded-xl sm:rounded-2xl bg-gradient-to-b from-[#1c222c]/95 via-[#131822]/95 to-[#0b0e14]/95 border border-white/20 hover:border-[#b8323e]/85 shadow-[0_16px_40px_rgba(0,0,0,0.88),inset_0_1px_0_rgba(255,255,255,0.2)] active:scale-95 active:bg-[#200e12] transition-all duration-150 cursor-pointer ${nextLearnRing}`}
        >
          <MidiLearnTag
            mapping={nextMidi.mapping}
            isArmed={nextMidi.isArmed}
            isLearnMode={nextMidi.isLearnMode}
          />

          {/* Accent side strip */}
          <div className="absolute right-0 top-3 bottom-3 w-1 sm:w-1.5 rounded-l bg-[#8c1826]/70 group-hover:bg-[#b8323e] group-hover:shadow-[0_0_8px_#b8323e] transition-all" />

          {/* Glowing LED dot */}
          <span className="w-1.5 h-1.5 rounded-full bg-red-500 shadow-[0_0_6px_#ef4444] mb-1 sm:mb-2" />

          {/* Chevron icon */}
          <ChevronRight className="w-7 h-7 sm:w-9 sm:h-9 text-slate-200 group-hover:text-white group-hover:translate-x-1 transition-transform" />

          {/* Target module short name */}
          <span className="mt-1 sm:mt-1.5 text-[9px] sm:text-[10px] font-mono font-bold tracking-wider text-slate-300 group-hover:text-red-300 uppercase truncate max-w-[90%] text-center">
            {nextModule.short}
          </span>

          {/* Key shortcut label */}
          <span className="mt-0.5 text-[8px] font-mono text-slate-500 group-hover:text-slate-400">
            [ → ]
          </span>
        </button>

        <span className="mt-2 text-[9px] font-mono tracking-widest text-slate-400 uppercase opacity-75 font-semibold">
          PRÓXIMO
        </span>
      </div>
    </>
  );
});

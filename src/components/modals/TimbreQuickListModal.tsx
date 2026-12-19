import React, { useEffect, useMemo, useState } from 'react';
import { FolderOpen, Music2, Search, Upload, Volume2, X } from 'lucide-react';
import { audioEngine } from '../../audio/WorkstationAudioEngine';
import { TIMBRE_FOLDERS } from '../../data/defaultLibrary';
import { TimbreFolderId, TimbreItem } from '../../types/workstation';

interface TimbreQuickListModalProps {
  isOpen: boolean;
  folderId: TimbreFolderId;
  timbres: TimbreItem[];
  activeTimbreId: string;
  synthActiveLayer?: 'A' | 'B' | 'C';
  onSelectSynthLayer?: (layer: 'A' | 'B' | 'C') => void;
  organActiveChannel?: 'A' | 'B';
  onSelectOrganChannel?: (ch: 'A' | 'B') => void;
  onSelectTimbre: (folderId: TimbreFolderId, timbre: TimbreItem) => void;
  onSelectSf2Preset: (timbreId: string, presetIndex: number) => void;
  onGoToImport: (folderId: TimbreFolderId) => void;
  onClose: () => void;
}

export const TimbreQuickListModal: React.FC<TimbreQuickListModalProps> = ({
  isOpen,
  folderId,
  timbres,
  activeTimbreId,
  synthActiveLayer = 'A',
  onSelectSynthLayer,
  organActiveChannel = 'A',
  onSelectOrganChannel,
  onSelectTimbre,
  onSelectSf2Preset,
  onGoToImport,
  onClose,
}) => {
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (isOpen) {
      setSearch('');
    }
  }, [isOpen, folderId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  const folderMeta = useMemo(
    () => TIMBRE_FOLDERS.find((f) => f.id === folderId) || TIMBRE_FOLDERS[0],
    [folderId]
  );

  const folderItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    return timbres
      .filter((t) => t.folderId === folderId)
      .filter((t) =>
        query === ''
          ? true
          : t.name.toLowerCase().includes(query) ||
            t.format.toLowerCase().includes(query) ||
            (t.sf2Presets?.some((p) => p.toLowerCase().includes(query)) ?? false)
      )
      .sort((a, b) => {
        if (a.isUserImported !== b.isUserImported) {
          return a.isUserImported ? -1 : 1;
        }
        return (b.addedAt || 0) - (a.addedAt || 0);
      });
  }, [timbres, folderId, search]);

  if (!isOpen) return null;

  const handleAudition = async (item: TimbreItem) => {
    if (!audioEngine.isWebEngineDisabled()) {
      await audioEngine.ensureContext();
    }
    onSelectTimbre(folderId, item);
    await audioEngine.preloadTimbreBinary(item);
    void audioEngine.noteOn(60, 0.85);
    window.setTimeout(() => audioEngine.noteOff(60), 650);
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[82vh] rounded-xl border border-slate-700 bg-[#181d25] shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Top Modal Header */}
        <div className="stage-red-chassis px-4 py-3 flex items-center justify-between gap-3 border-b border-black">
          <div className="flex items-center gap-3 min-w-0">
            {folderMeta.lineCode ? (
              <span className="font-mono font-extrabold text-sm w-7 h-7 flex items-center justify-center rounded bg-sky-300 text-[#070b10] shadow shrink-0">
                {folderMeta.lineCode}
              </span>
            ) : (
              <FolderOpen className="w-5 h-5 text-white shrink-0" />
            )}
            <div className="min-w-0">
              <h2 className="font-display font-bold text-base text-white leading-none truncate">
                Lista de Timbres · {folderMeta.shortLabel}
              </h2>
              <p className="text-xs text-white/80 mt-0.5 truncate">
                {folderMeta.label} ({folderItems.length})
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onGoToImport(folderId)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 border border-sky-300/40 text-white text-xs font-semibold cursor-pointer transition-colors shadow"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Ir para Importação</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar"
              className="p-1.5 rounded-lg bg-black/30 hover:bg-black/50 text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 flex flex-col min-h-0 p-4 gap-3">
          {folderId === 'organ' && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#10141a] border border-slate-700/80">
              <span className="text-[11px] font-semibold text-slate-300">
                Carregando no Canal do Organ:
              </span>
              <div className="flex items-center gap-1.5">
                {(['A', 'B'] as const).map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    onClick={() => onSelectOrganChannel?.(ch)}
                    className={`px-2.5 py-1 rounded text-xs font-mono font-bold border cursor-pointer transition-colors flex items-center gap-1.5 ${
                      organActiveChannel === ch
                        ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                        : 'bg-black/30 border-slate-700 text-slate-400 hover:text-white'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        organActiveChannel === ch ? 'bg-amber-400 shadow-[0_0_5px_#fbbf24]' : 'bg-slate-600'
                      }`}
                    />
                    Canal {ch}
                  </button>
                ))}
              </div>
            </div>
          )}
          {folderId === 'synth' && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#10141a] border border-slate-700/80">
              <span className="text-[11px] font-semibold text-slate-300">
                Carregando na Camada do Synth:
              </span>
              <div className="flex items-center gap-1.5">
                {(['A', 'B', 'C'] as const).map((layer) => (
                  <button
                    key={layer}
                    type="button"
                    onClick={() => onSelectSynthLayer?.(layer)}
                    className={`px-2.5 py-1 rounded text-xs font-mono font-bold border cursor-pointer transition-colors flex items-center gap-1.5 ${
                      synthActiveLayer === layer
                        ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                        : 'bg-black/30 border-slate-700 text-slate-400 hover:text-white'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        synthActiveLayer === layer ? 'bg-amber-400 shadow-[0_0_5px_#fbbf24]' : 'bg-slate-600'
                      }`}
                    />
                    Camada {layer}
                  </button>
                ))}
              </div>
            </div>
          )}
          {/* Search Bar */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Buscar timbre em ${folderMeta.shortLabel}...`}
              className="w-full pl-8 pr-3 py-2 rounded-lg bg-[#10141a] border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-400"
            />
          </div>

          {/* List of Timbres */}
          <div className="flex-1 overflow-y-auto rounded-lg border border-slate-800 bg-[#11151c] p-2 space-y-1.5">
            {folderItems.length === 0 ? (
              <div className="h-52 flex flex-col items-center justify-center text-center gap-3 px-4 text-slate-400">
                <Music2 className="w-9 h-9 opacity-40" />
                <div className="text-xs max-w-sm">
                  {search.trim()
                    ? 'Nenhum timbre encontrado com esse filtro.'
                    : `Nenhum timbre importado para ${folderMeta.shortLabel} ainda.`}
                </div>
                <button
                  type="button"
                  onClick={() => onGoToImport(folderId)}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold cursor-pointer transition-colors"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Ir para Tela de Importação</span>
                </button>
              </div>
            ) : (
              folderItems.map((item) => {
                const isSelected = activeTimbreId === item.id;
                const hasPresets = (item.sf2Presets?.length ?? 0) > 0;
                const isNordFormat =
                  item.format === 'npno' ||
                  item.format === 'nsmp' ||
                  item.format === 'nsmp3' ||
                  item.format === 'nsmp4';
                const isNordMetadataOnly = item.audioStatus === 'metadata-only';
                const isError = item.audioStatus === 'error';

                return (
                  <div
                    key={item.id}
                    onClick={() => {
                      onSelectTimbre(folderId, item);
                      onClose();
                    }}
                    className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg border cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-sky-500/20 border-sky-400/60 text-white'
                        : 'bg-[#171c25] border-slate-800 hover:border-slate-600 text-slate-200'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs font-bold truncate">{item.name}</span>
                        {item.format === 'builtin' ? (
                          <span className="font-mono text-[9px] uppercase text-amber-300 border border-amber-400/40 bg-amber-500/10 px-1.5 py-0.5 rounded">
                            NATIVO NORD
                          </span>
                        ) : (
                          <span className="font-mono text-[10px] uppercase text-sky-300">
                            .{item.format}
                          </span>
                        )}
                        {isNordFormat && !isNordMetadataOnly && !isError && (
                          <span className="font-mono text-[9px] uppercase text-cyan-300 border border-cyan-400/40 bg-cyan-500/10 px-1.5 py-0.5 rounded">
                            NORD DECODIFICADO
                          </span>
                        )}
                        {isNordMetadataOnly && (
                          <span className="font-mono text-[9px] uppercase text-amber-300 border border-amber-400/40 bg-amber-500/10 px-1.5 py-0.5 rounded">
                            PROPRIETÁRIO NORD
                          </span>
                        )}
                        {isError && (
                          <span className="font-mono text-[9px] uppercase text-red-300 border border-red-400/40 bg-red-500/10 px-1.5 py-0.5 rounded">
                            ERRO DE LEITURA
                          </span>
                        )}
                        {(item.format === 'sf2' || item.format === 'sf3') && (
                          <span className="font-mono text-[9px] uppercase text-emerald-300 border border-emerald-400/40 bg-emerald-500/10 px-1.5 py-0.5 rounded">
                            SPESSASYNTH
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate mt-0.5">
                        {item.metadataNote || item.subLabel || item.fileName || 'Timbre importado'}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {hasPresets && (
                        <select
                          value={item.selectedSf2PresetIndex ?? 0}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            e.stopPropagation();
                            const idx = Number(e.target.value);
                            onSelectSf2Preset(item.id, idx);
                          }}
                          title="Selecionar preset dentro do SoundFont"
                          className="max-w-[175px] px-2 py-1 rounded bg-[#0f131a] border border-slate-700 text-[11px] font-mono text-sky-200 focus:outline-none focus:border-sky-400"
                        >
                          {item.sf2Presets!.map((pName, idx) => (
                            <option key={`${pName}-${idx}`} value={idx}>
                              {String(idx + 1).padStart(2, '0')} · {pName}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleAudition(item);
                        }}
                        title="Ouvir timbre"
                        className="p-1.5 rounded-md bg-slate-800 hover:bg-sky-600 text-slate-200 hover:text-white cursor-pointer transition-colors"
                      >
                        <Volume2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

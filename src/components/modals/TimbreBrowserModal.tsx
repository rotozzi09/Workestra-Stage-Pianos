import React, { useRef, useState } from 'react';
import { Archive, FolderInput, FolderOpen, Music2, Trash2, Upload, Volume2, X } from 'lucide-react';
import { audioEngine } from '../../audio/WorkstationAudioEngine';
import { TIMBRE_FOLDERS } from '../../data/defaultLibrary';
import { TimbreFolderId, TimbreItem } from '../../types/workstation';
import {
  extractNordRestoreArchive,
  isNordRestoreArchive,
  RestoreProgressUpdate,
} from '../../utils/nordRestoreExtractor';
import {
  detectTimbreFormat,
  inferFolderFromPath,
  parseTimbreFile,
  saveUserTimbresBatchToDB,
  stripTimbreExtension,
} from '../../utils/timbreParser';
import { packSfzBundle } from '../../utils/sfzParser';

interface TimbreBrowserModalProps {
  isOpen: boolean;
  initialFolder: TimbreFolderId;
  assignToDrumPadId?: number;
  timbres: TimbreItem[];
  activeTimbreIds: Record<TimbreFolderId, string>;
  synthActiveLayer?: 'A' | 'B' | 'C';
  onSelectSynthLayer?: (layer: 'A' | 'B' | 'C') => void;
  organActiveChannel?: 'A' | 'B';
  onSelectOrganChannel?: (ch: 'A' | 'B') => void;
  onSelectTimbre: (folderId: TimbreFolderId, timbre: TimbreItem, drumPadId?: number) => void;
  onSelectSf2Preset: (timbreId: string, presetIndex: number) => void;
  onAddTimbres: (items: TimbreItem[]) => void;
  onDeleteTimbre: (id: string) => void;
  onClose: () => void;
}

export const TimbreBrowserModal: React.FC<TimbreBrowserModalProps> = ({
  isOpen,
  initialFolder,
  assignToDrumPadId,
  timbres,
  activeTimbreIds,
  synthActiveLayer = 'A',
  onSelectSynthLayer,
  organActiveChannel = 'A',
  onSelectOrganChannel,
  onSelectTimbre,
  onSelectSf2Preset,
  onAddTimbres,
  onDeleteTimbre,
  onClose,
}) => {
  const [selectedFolder, setSelectedFolder] = useState<TimbreFolderId>(initialFolder);
  const [search, setSearch] = useState('');
  const [importing, setImporting] = useState(false);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);
  const [restoreProgress, setRestoreProgress] = useState<RestoreProgressUpdate | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const restoreAbortRef = useRef<AbortController | null>(null);

  React.useEffect(() => {
    setSelectedFolder(initialFolder);
    setImportFeedback(null);
  }, [initialFolder, isOpen]);

  if (!isOpen) return null;

  const folderMeta = TIMBRE_FOLDERS.find((f) => f.id === selectedFolder)!;
  const folderItems = timbres
    .filter((t) => t.folderId === selectedFolder)
    .filter((t) =>
      search.trim() === ''
        ? true
        : t.name.toLowerCase().includes(search.toLowerCase()) ||
          t.format.toLowerCase().includes(search.toLowerCase())
    );

  const processFiles = async (fileList: FileList | File[], usePathInference: boolean) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setImporting(true);
    setImportFeedback(null);
    setRestoreProgress(null);
    const abortCtrl = new AbortController();
    restoreAbortRef.current = abortCtrl;

    const addedDirectEntries: Array<{ item: TimbreItem; binary: ArrayBuffer }> = [];
    const knownDuplicates = new Set<string>(
      timbres.map((t) => `${t.fileName || ''}|${t.fileSize ?? 0}`)
    );
    let restoreExtractedTotal = 0;
    let restoreProgramsTotal = 0;
    let restoreErrorsTotal = 0;
    let restoreDiagnostic: string | undefined;
    let skipped = 0;
    let skippedDuplicates = 0;

    try {
      const hasSfzFiles = files.some((f) => detectTimbreFormat(f.name) === 'sfz');
      const companionAudioBuffers = new Map<string, ArrayBuffer>();
      const consumedAudioKeys = new Set<string>();

      if (hasSfzFiles) {
        for (const f of files) {
          if (/\.(wav|flac|ogg)$/i.test(f.name)) {
            const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
            companionAudioBuffers.set(rel, await f.arrayBuffer());
          }
        }
      }

      // 1) Process .sfz files first so companion .wav/.flac files get packed cleanly into single WSFZ timbres
      if (hasSfzFiles) {
        for (const file of files) {
          if (abortCtrl.signal.aborted) break;
          if (detectTimbreFormat(file.name) !== 'sfz') continue;

          const relPath =
            (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
          const targetFolder =
            usePathInference && relPath
              ? inferFolderFromPath(relPath, selectedFolder)
              : selectedFolder;

          if (targetFolder === 'drums') {
            skipped++;
            continue;
          }

          const sfzText = await file.text();
          const packed = packSfzBundle(sfzText, relPath, companionAudioBuffers);
          for (const k of packed.consumedFileKeys) consumedAudioKeys.add(k);

          let finalBuffer: ArrayBuffer;
          let metadataNote: string;
          let audioStatus: TimbreItem['audioStatus'];

          if (packed.regionCount > 0) {
            finalBuffer = packed.bundleBuffer;
            audioStatus = 'ready';
            metadataNote =
              packed.missingSamples.length > 0
                ? `SFZ · ${packed.regionCount} zona(s) (${packed.packedFileCount} samples, ${packed.missingSamples.length} ausente(s))`
                : `SFZ · ${packed.regionCount} zona(s) · ${packed.packedFileCount} sample(s)`;
          } else {
            finalBuffer = await file.arrayBuffer();
            const parsedRaw = await parseTimbreFile(finalBuffer, 'sfz', undefined, true);
            metadataNote = parsedRaw.metadataNote;
            audioStatus = parsedRaw.audioStatus;
          }

          const newItem: TimbreItem = {
            id: `usr-${targetFolder}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            folderId: targetFolder,
            name: stripTimbreExtension(file.name),
            subLabel: metadataNote,
            format: 'sfz',
            fileName: file.name,
            fileSize: finalBuffer.byteLength,
            isUserImported: true,
            hasBinaryData: true,
            metadataNote,
            selectedSf2PresetIndex: 0,
            audioStatus,
            addedAt: Date.now(),
          };
          addedDirectEntries.push({ item: newItem, binary: finalBuffer });
        }
      }

      for (const file of files) {
        if (abortCtrl.signal.aborted) break;

        if (isNordRestoreArchive(file.name)) {
          const pendingBatch: Array<{ item: TimbreItem; binary: ArrayBuffer }> = [];
          let pendingBytes = 0;

          const flushBatch = async () => {
            if (pendingBatch.length === 0) return;
            const batch = pendingBatch.splice(0, pendingBatch.length);
            pendingBytes = 0;
            await saveUserTimbresBatchToDB(batch);
            onAddTimbres(batch.map((b) => b.item));
            restoreExtractedTotal += batch.length;
          };

          const summary = await extractNordRestoreArchive(
            file,
            file.name,
            selectedFolder,
            async (asset) => {
              const dupKey = `${asset.fileName}|${asset.fileSize}`;
              if (knownDuplicates.has(dupKey)) {
                skippedDuplicates++;
                return;
              }
              knownDuplicates.add(dupKey);

              const parsed = await parseTimbreFile(asset.buffer, asset.format, undefined, true);
              const newItem: TimbreItem = {
                id: `usr-${asset.targetFolder}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                folderId: asset.targetFolder,
                name: stripTimbreExtension(asset.fileName),
                subLabel: parsed.metadataNote,
                format: asset.format,
                fileName: asset.fileName,
                fileSize: asset.fileSize,
                isUserImported: true,
                hasBinaryData: true,
                metadataNote: parsed.metadataNote,
                sf2Presets: parsed.sf2Presets,
                sf2PresetInfos: parsed.sf2PresetInfos,
                selectedSf2PresetIndex: 0,
                audioStatus: parsed.audioStatus,
                addedAt: Date.now(),
              };

              pendingBatch.push({ item: newItem, binary: asset.buffer });
              pendingBytes += asset.fileSize;
              if (pendingBatch.length >= 8 || pendingBytes >= 48 * 1024 * 1024) {
                await flushBatch();
              }
            },
            (progress) => setRestoreProgress(progress),
            abortCtrl.signal
          );

          try {
            await flushBatch();
          } catch (err) {
            if (err instanceof DOMException && err.name === 'QuotaExceededError') {
              restoreDiagnostic =
                'Armazenamento local do navegador cheio (QuotaExceededError) ao salvar os timbres extraídos. Libere espaço removendo bancos grandes ou use a versão Desktop nativa.';
              restoreErrorsTotal++;
            } else {
              throw err;
            }
          }

          restoreProgramsTotal += summary.programFilesCount;
          restoreErrorsTotal += summary.errorCount;
          if (summary.diagnosticMessage) {
            restoreDiagnostic = summary.diagnosticMessage;
          }
          continue;
        }

        const format = detectTimbreFormat(file.name);
        if (!format) {
          skipped++;
          continue;
        }

        if (format === 'sfz') {
          // Already processed above
          continue;
        }

        const relPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
        const lookupKey = relPath || file.name;
        if (consumedAudioKeys.has(lookupKey)) {
          // Sample already packed into its parent .sfz instrument
          continue;
        }

        const targetFolder =
          usePathInference && relPath
            ? inferFolderFromPath(relPath, selectedFolder)
            : selectedFolder;

        // Enforce Drum Pads .wav / .flac only rule
        if (targetFolder === 'drums' && format !== 'wav' && format !== 'flac') {
          skipped++;
          continue;
        }

        const buffer = companionAudioBuffers.get(lookupKey) ?? (await file.arrayBuffer());
        const parsed = await parseTimbreFile(buffer, format, undefined, true);

        const newItem: TimbreItem = {
          id: `usr-${targetFolder}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          folderId: targetFolder,
          name: stripTimbreExtension(file.name),
          subLabel: parsed.metadataNote,
          format,
          fileName: file.name,
          fileSize: file.size,
          isUserImported: true,
          hasBinaryData: true,
          metadataNote: parsed.metadataNote,
          sf2Presets: parsed.sf2Presets,
          sf2PresetInfos: parsed.sf2PresetInfos,
          selectedSf2PresetIndex: 0,
          audioStatus: parsed.audioStatus,
          addedAt: Date.now(),
        };

        addedDirectEntries.push({ item: newItem, binary: buffer });
      }

      if (addedDirectEntries.length > 0) {
        for (let i = 0; i < addedDirectEntries.length; i += 8) {
          await saveUserTimbresBatchToDB(addedDirectEntries.slice(i, i + 8));
        }
        const addedDirect = addedDirectEntries.map((e) => e.item);
        onAddTimbres(addedDirect);
        if (addedDirect.length <= 4) {
          for (const item of addedDirect) {
            void audioEngine.preloadTimbreBinary(item);
          }
        }
        if (selectedFolder === 'drums' && assignToDrumPadId !== undefined) {
          const padItem =
            addedDirect.find((a) => a.format === 'wav' || a.format === 'flac') || addedDirect[0];
          if (padItem) {
            onSelectTimbre('drums', padItem, assignToDrumPadId);
            if (addedDirect.length === 1 && restoreExtractedTotal === 0) {
              onClose();
              return;
            }
          }
        }
      }

      const totalAdded = addedDirectEntries.length + restoreExtractedTotal;
      if (restoreDiagnostic && totalAdded === 0) {
        setImportFeedback(restoreDiagnostic);
      } else if (totalAdded > 0) {
        const parts: string[] = [];
        if (restoreExtractedTotal > 0) {
          parts.push(
            `Restore Nord: ${restoreExtractedTotal} timbre(s) extraído(s) e organizado(s) nas pastas`
          );
          if (restoreProgramsTotal > 0) {
            parts.push(`${restoreProgramsTotal} programa(s) .ns4p/.ns4y detectado(s)`);
          }
        }
        if (addedDirectEntries.length > 0) {
          parts.push(
            `${addedDirectEntries.length} timbre(s) importado(s) para ${
              usePathInference ? 'as pastas correspondentes' : folderMeta.shortLabel
            }`
          );
        }
        if (skippedDuplicates > 0) {
          parts.push(`${skippedDuplicates} já existente(s) ignorado(s)`);
        }
        if (restoreErrorsTotal > 0) {
          parts.push(`${restoreErrorsTotal} erro(s) na extração`);
        }
        if (skipped > 0) {
          parts.push(`${skipped} ignorado(s) por formato incompatível`);
        }
        if (abortCtrl.signal.aborted) {
          parts.push('importação interrompida pelo usuário');
        }
        setImportFeedback(parts.join(' · ') + '.');
      } else if (skippedDuplicates > 0) {
        setImportFeedback(
          `${skippedDuplicates} timbre(s) deste pacote já estavam importados na biblioteca.`
        );
      } else if (restoreProgramsTotal > 0) {
        setImportFeedback(
          `Pacote contém apenas ${restoreProgramsTotal} arquivo(s) de programa/preset (.ns4p/.ns4y) sem amostras .npno/.nsmp4 embutidas.`
        );
      } else {
        setImportFeedback(
          'Nenhum arquivo compatível encontrado (.sf2, .sf3, .sfz, .npno, .nsmp, .nsmp3, .nsmp4, .wav, .flac, .ns4, .ns4b, .zip).'
        );
      }
    } catch (err) {
      setImportFeedback(
        `Erro ao importar: ${err instanceof Error ? err.message : 'arquivo inválido'}`
      );
    } finally {
      restoreAbortRef.current = null;
      setRestoreProgress(null);
      setImporting(false);
    }
  };

  const handleAudition = async (item: TimbreItem) => {
    if (!audioEngine.isWebEngineDisabled()) {
      await audioEngine.ensureContext();
    }
    onSelectTimbre(selectedFolder, item, assignToDrumPadId);
    await audioEngine.preloadTimbreBinary(item);
    if (selectedFolder === 'drums' && assignToDrumPadId !== undefined) {
      window.setTimeout(() => void audioEngine.triggerDrumPad(assignToDrumPadId, 0.9), 80);
    } else if (selectedFolder === 'pads') {
      void audioEngine.toggleContinuousPadKey('C', true);
      window.setTimeout(() => audioEngine.stopContinuousPad(), 1100);
    } else {
      void audioEngine.noteOn(60, 0.85);
      window.setTimeout(() => audioEngine.noteOff(60), 650);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl max-h-[88vh] rounded-xl border border-slate-700 bg-[#181d25] shadow-2xl flex flex-col overflow-hidden">
        {/* Top Modal Bar */}
        <div className="stage-red-chassis px-4 py-3 flex items-center justify-between border-b border-black">
          <div className="flex items-center gap-3">
            <FolderOpen className="w-5 h-5 text-white" />
            <div>
              <h2 className="font-display font-bold text-base text-white leading-none">
                Gerenciador de Pastas & Timbres
              </h2>
              <p className="text-xs text-white/80 mt-0.5">
                Pastas isoladas · .sf2, .sf3, .sfz, .npno, .nsmp, .nsmp3, .nsmp4, .wav, .flac e Restore Nord (.ns4 / .ns4b / .zip)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-black/30 hover:bg-black/50 text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {selectedFolder === 'organ' && (
          <div className="px-4 py-2 bg-[#12161e] border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-semibold text-slate-300">
              Destino do timbre no módulo Organ:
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

        {selectedFolder === 'synth' && (
          <div className="px-4 py-2 bg-[#12161e] border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-semibold text-slate-300">
              Destino do timbre no módulo Synth:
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

        {/* Body: Left Folder Tree + Right Timbre List */}
        <div className="flex-1 flex flex-col md:flex-row min-h-0">
          {/* Left: Strictly Isolated Folders */}
          <aside className="w-full md:w-64 bg-[#13171e] border-b md:border-b-0 md:border-r border-slate-800 p-2.5 flex md:flex-col gap-1 overflow-x-auto shrink-0">
            {TIMBRE_FOLDERS.map((f) => {
              const count = timbres.filter((t) => t.folderId === f.id).length;
              const isActive = f.id === selectedFolder;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    setSelectedFolder(f.id);
                    setImportFeedback(null);
                  }}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-left transition-colors cursor-pointer shrink-0 ${
                    isActive
                      ? 'bg-sky-500/20 border border-sky-400/40 text-white'
                      : 'text-slate-300 hover:bg-white/5 border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {f.lineCode ? (
                      <span
                        className={`font-mono font-bold text-xs w-5 h-5 flex items-center justify-center rounded ${
                          isActive ? 'bg-sky-400 text-slate-950' : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {f.lineCode}
                      </span>
                    ) : (
                      <FolderOpen className="w-4 h-4 text-amber-400 shrink-0" />
                    )}
                    <span className="text-xs font-semibold truncate">{f.shortLabel}</span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">{count}</span>
                </button>
              );
            })}
          </aside>

          {/* Right: Folder Content & Importer */}
          <div className="flex-1 flex flex-col min-h-0 p-4 gap-3">
            {/* Folder Header + Import Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800">
              <div>
                <h3 className="font-display font-bold text-sm text-white">{folderMeta.label}</h3>
                <p className="text-xs text-slate-400 mt-0.5">{folderMeta.description}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  onChange={(e) => {
                    if (e.target.files) void processFiles(e.target.files, false);
                    e.currentTarget.value = '';
                  }}
                  className="hidden"
                />
                <input
                  ref={dirInputRef}
                  type="file"
                  multiple
                  webkitdirectory=""
                  onChange={(e) => {
                    if (e.target.files) void processFiles(e.target.files, true);
                    e.currentTarget.value = '';
                  }}
                  className="hidden"
                />
                <input
                  ref={restoreInputRef}
                  type="file"
                  onChange={(e) => {
                    if (e.target.files) void processFiles(e.target.files, false);
                    e.currentTarget.value = '';
                  }}
                  className="hidden"
                />

                <button
                  type="button"
                  disabled={importing}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer transition-colors"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Importar Arquivos</span>
                </button>
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => dirInputRef.current?.click()}
                  title="Selecione uma pasta do seu computador; subpastas como Piano A, Strings, Synth etc. são organizadas automaticamente"
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-600 text-slate-100 text-xs font-semibold cursor-pointer transition-colors"
                >
                  <FolderInput className="w-3.5 h-3.5" />
                  <span>Importar Pasta</span>
                </button>
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => restoreInputRef.current?.click()}
                  title="Extrai timbres .npno, .nsmp3, .nsmp4 e .wav de arquivos Restore/Backup Nord (.ns4, .ns4b, .zip)"
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-red-700/80 hover:bg-red-600 disabled:opacity-50 border border-red-500/50 text-white text-xs font-semibold cursor-pointer transition-colors"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>Restore Nord (.ns4/.ns4b)</span>
                </button>
              </div>
            </div>

            {/* Search + Drag/Drop Zone */}
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Buscar timbre em ${folderMeta.shortLabel}...`}
                className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-[#10141a] border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-400"
              />
              {assignToDrumPadId !== undefined && selectedFolder === 'drums' && (
                <span className="text-xs font-mono text-amber-300 bg-amber-500/10 border border-amber-400/30 px-2.5 py-1.5 rounded-lg">
                  Atribuindo ao Drum Pad #{assignToDrumPadId + 1}
                </span>
              )}
            </div>

            {restoreProgress && (
              <div className="px-3 py-2.5 rounded-lg bg-amber-500/10 border border-amber-400/35 text-xs text-amber-100 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono truncate">
                    {restoreProgress.phase === 'scanning'
                      ? `Analisando pacote: ${restoreProgress.currentName}...`
                      : `Extraindo (${restoreProgress.currentIndex}/${restoreProgress.totalCount}): ${restoreProgress.currentName}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => restoreAbortRef.current?.abort()}
                    className="px-2 py-0.5 rounded bg-red-700/80 hover:bg-red-600 text-[11px] font-semibold text-white cursor-pointer shrink-0"
                  >
                    Cancelar
                  </button>
                </div>
                {restoreProgress.totalCount > 0 && (
                  <div className="w-full h-1.5 rounded-full bg-black/50 overflow-hidden">
                    <div
                      className="h-full bg-amber-400 transition-all duration-150"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round((restoreProgress.currentIndex / restoreProgress.totalCount) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {importFeedback && (
              <div className="px-3 py-2 rounded-lg bg-sky-500/15 border border-sky-400/30 text-xs text-sky-200">
                {importFeedback}
              </div>
            )}

            {/* Timbre List / Drop Area */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                if (e.dataTransfer.files?.length) {
                  void processFiles(e.dataTransfer.files, false);
                }
              }}
              className={`flex-1 overflow-y-auto rounded-lg border p-2 space-y-1.5 transition-colors ${
                dragActive
                  ? 'border-sky-400 bg-sky-500/10'
                  : 'border-slate-800 bg-[#11151c]'
              }`}
            >
              {folderItems.length === 0 ? (
                <div className="h-44 flex flex-col items-center justify-center text-center gap-2 text-slate-400">
                  <Music2 className="w-8 h-8 opacity-40" />
                  <div className="text-xs">
                    Nenhum timbre encontrado nesta pasta. Arraste arquivos ({folderMeta.acceptedExtensions.join(', ')}) aqui.
                  </div>
                </div>
              ) : (
                folderItems.map((item) => {
                  const isSelected = activeTimbreIds[selectedFolder] === item.id;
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
                        onSelectTimbre(selectedFolder, item, assignToDrumPadId);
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
                        {item.isUserImported && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteTimbre(item.id);
                            }}
                            title="Remover timbre importado"
                            className="p-1.5 rounded-md bg-slate-800 hover:bg-red-700 text-slate-300 hover:text-white cursor-pointer transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

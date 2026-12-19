import { TimbreFileFormat, TimbreFolderId } from '../types/workstation';
import { detectTimbreFormat, inferFolderFromPath } from './timbreParser';

export interface ExtractedRestoreAsset {
  entryPath: string;
  fileName: string;
  format: TimbreFileFormat;
  targetFolder: TimbreFolderId;
  buffer: ArrayBuffer;
  fileSize: number;
}

export interface RestoreExtractionSummary {
  containerType: 'zip' | 'zip64' | 'cbin' | 'unknown';
  totalArchiveEntries: number;
  programFilesCount: number; // .ns4p / .ns4y / .ns4l / .ns3f etc.
  extractedCount: number;
  skippedCount: number;
  errorCount: number;
  diagnosticMessage?: string;
}

export interface RestoreProgressUpdate {
  phase: 'scanning' | 'extracting';
  currentIndex: number;
  totalCount: number;
  currentName: string;
}

interface ZipCentralEntry {
  fileName: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const RESTORE_EXTENSIONS = ['.ns4', '.ns4b', '.ns4y', '.ns3b', '.ns3y', '.ns2b', '.ne6b', '.zip'];

export function isNordRestoreArchive(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return RESTORE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

export function inferNordRestoreFolder(
  entryPath: string,
  format: TimbreFileFormat,
  fallbackFolder: TimbreFolderId
): TimbreFolderId {
  const lower = entryPath.toLowerCase().replace(/\\/g, '/');

  if (format === 'npno') {
    if (
      /(\bep\b|electric|rhodes|wurli|clav|sparkle|nefertiti|tine|reed|dx|digital|harpsi|marimba|celesta|bell)/.test(
        lower
      )
    ) {
      return 'piano-b';
    }
    return 'piano-a';
  }

  if (format === 'nsmp' || format === 'nsmp3' || format === 'nsmp4') {
    if (/(organ|b3|vox|farf|pipe|church|drawbar|harmonium|accordion|melodica)/.test(lower)) {
      return 'organ';
    }
    if (/(string|violin|viola|cello|contrabass|orchestr|symphon|chamber|pizz|stacc|legato|harp)/.test(lower)) {
      return 'strings';
    }
    if (/(pad|atmos|shimmer|ambient|choir|vocal|voice|angel|warm|swell|sweep|texture)/.test(lower)) {
      return 'pads';
    }
    if (/(\bep\b|electric piano|rhodes|wurli|clavinet)/.test(lower)) {
      return 'piano-b';
    }
    if (/(grand piano|upright piano|acoustic piano|piano a)/.test(lower)) {
      return 'piano-a';
    }
    return 'synth';
  }

  if (format === 'wav') {
    return inferFolderFromPath(entryPath, fallbackFolder);
  }

  // .sf2 / .sf3
  return inferFolderFromPath(entryPath, fallbackFolder === 'drums' ? 'synth' : fallbackFolder);
}

function u16(dv: DataView, off: number): number {
  return dv.getUint16(off, true);
}

function u32(dv: DataView, off: number): number {
  return dv.getUint32(off, true);
}

function u64Safe(dv: DataView, off: number): number {
  const lo = dv.getUint32(off, true);
  const hi = dv.getUint32(off + 4, true);
  return hi * 4294967296 + lo;
}

function decodeEntryName(bytes: Uint8Array, utf8Flag: boolean): string {
  try {
    return new TextDecoder(utf8Flag ? 'utf-8' : 'latin1').decode(bytes);
  } catch {
    return Array.from(bytes)
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '_'))
      .join('');
  }
}

async function parseZipCentralDirectory(
  blob: Blob
): Promise<{ isZip64: boolean; entries: ZipCentralEntry[] } | null> {
  if (blob.size < 22) return null;
  const tailSize = Math.min(blob.size, 65560);
  const tailStart = blob.size - tailSize;
  const tailBuf = await blob.slice(tailStart, blob.size).arrayBuffer();
  const tailDv = new DataView(tailBuf);

  let eocdPos = -1;
  for (let i = tailBuf.byteLength - 22; i >= 0; i--) {
    if (u32(tailDv, i) === 0x06054b50) {
      const commentLen = u16(tailDv, i + 20);
      if (i + 22 + commentLen <= tailBuf.byteLength) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos === -1) return null;

  let isZip64 = false;
  let totalEntries = u16(tailDv, eocdPos + 10);
  let cdSize = u32(tailDv, eocdPos + 12);
  let cdOffset = u32(tailDv, eocdPos + 16);

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locPos = eocdPos - 20;
    if (locPos >= 0 && u32(tailDv, locPos) === 0x07064b50) {
      const zip64EocdOffset = u64Safe(tailDv, locPos + 8);
      if (zip64EocdOffset + 56 <= blob.size) {
        const z64Buf = await blob.slice(zip64EocdOffset, zip64EocdOffset + 56).arrayBuffer();
        const z64Dv = new DataView(z64Buf);
        if (u32(z64Dv, 0) === 0x06064b50) {
          isZip64 = true;
          totalEntries = u64Safe(z64Dv, 32);
          cdSize = u64Safe(z64Dv, 40);
          cdOffset = u64Safe(z64Dv, 48);
        }
      }
    }
  }

  if (cdSize <= 0 || cdOffset + cdSize > blob.size) {
    return null;
  }

  const cdBuf = await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdBytes = new Uint8Array(cdBuf);
  const cdDv = new DataView(cdBuf);

  const entries: ZipCentralEntry[] = [];
  let cursor = 0;

  while (cursor + 46 <= cdBuf.byteLength && entries.length < totalEntries + 1024) {
    const sig = u32(cdDv, cursor);
    if (sig !== 0x02014b50) break;

    const flags = u16(cdDv, cursor + 8);
    const compressionMethod = u16(cdDv, cursor + 10);
    let compressedSize = u32(cdDv, cursor + 20);
    let uncompressedSize = u32(cdDv, cursor + 24);
    const nameLen = u16(cdDv, cursor + 28);
    const extraLen = u16(cdDv, cursor + 30);
    const commentLen = u16(cdDv, cursor + 32);
    let localHeaderOffset = u32(cdDv, cursor + 42);

    const nameStart = cursor + 46;
    const extraStart = nameStart + nameLen;
    const nextCursor = extraStart + extraLen + commentLen;
    if (nextCursor > cdBuf.byteLength) break;

    const fileName = decodeEntryName(
      cdBytes.subarray(nameStart, nameStart + nameLen),
      (flags & 0x0800) !== 0
    );

    // Parse ZIP64 extra field (tag 0x0001) if needed
    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      let ex = extraStart;
      const exEnd = extraStart + extraLen;
      while (ex + 4 <= exEnd) {
        const tag = u16(cdDv, ex);
        const sz = u16(cdDv, ex + 2);
        if (tag === 0x0001 && ex + 4 + sz <= exEnd) {
          let p = ex + 4;
          if (uncompressedSize === 0xffffffff && p + 8 <= ex + 4 + sz) {
            uncompressedSize = u64Safe(cdDv, p);
            p += 8;
          }
          if (compressedSize === 0xffffffff && p + 8 <= ex + 4 + sz) {
            compressedSize = u64Safe(cdDv, p);
            p += 8;
          }
          if (localHeaderOffset === 0xffffffff && p + 8 <= ex + 4 + sz) {
            localHeaderOffset = u64Safe(cdDv, p);
          }
          break;
        }
        ex += 4 + sz;
      }
    }

    cursor = nextCursor;

    if (!fileName || fileName.endsWith('/') || fileName.startsWith('__MACOSX/')) {
      continue;
    }

    entries.push({
      fileName,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  return { isZip64, entries };
}

async function getZipEntryDataBlob(archiveBlob: Blob, entry: ZipCentralEntry): Promise<Blob | null> {
  if (entry.localHeaderOffset + 30 > archiveBlob.size) return null;
  const lfhBuf = await archiveBlob
    .slice(entry.localHeaderOffset, entry.localHeaderOffset + 30)
    .arrayBuffer();
  const lfhDv = new DataView(lfhBuf);
  if (u32(lfhDv, 0) !== 0x04034b50) return null;

  const nameLen = u16(lfhDv, 26);
  const extraLen = u16(lfhDv, 28);
  const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > archiveBlob.size) return null;

  return archiveBlob.slice(dataStart, dataEnd);
}

async function decompressZipEntryBlob(
  compressedBlob: Blob,
  compressionMethod: number
): Promise<ArrayBuffer> {
  if (compressionMethod === 0) {
    return compressedBlob.arrayBuffer();
  }
  if (compressionMethod === 8) {
    const DecompCtor = (
      globalThis as unknown as {
        DecompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array>;
      }
    ).DecompressionStream;
    if (!DecompCtor) {
      throw new Error('Navegador sem suporte a DecompressionStream (deflate-raw)');
    }
    const stream = compressedBlob.stream().pipeThrough(
      new DecompCtor('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>
    );
    return new Response(stream).arrayBuffer();
  }
  throw new Error(`Método de compressão ZIP não suportado (${compressionMethod})`);
}

async function parseZipLocalHeadersFallback(
  blob: Blob
): Promise<{ isZip64: boolean; entries: ZipCentralEntry[] } | null> {
  if (blob.size < 30) return null;
  const headDv = new DataView(await blob.slice(0, 4).arrayBuffer());
  if (u32(headDv, 0) !== 0x04034b50) return null;

  const entries: ZipCentralEntry[] = [];
  let offset = 0;

  while (offset + 30 <= blob.size && entries.length < 4096) {
    const lfhBuf = await blob.slice(offset, offset + 30).arrayBuffer();
    const dv = new DataView(lfhBuf);
    if (u32(dv, 0) !== 0x04034b50) break;

    const flags = u16(dv, 6);
    const compressionMethod = u16(dv, 8);
    let compressedSize = u32(dv, 18);
    let uncompressedSize = u32(dv, 22);
    const nameLen = u16(dv, 26);
    const extraLen = u16(dv, 28);

    // Data descriptor entries without known size cannot be safely skipped sequentially
    if ((flags & 0x0008) !== 0 && compressedSize === 0) {
      return null;
    }

    const metaSlice = await blob.slice(offset + 30, offset + 30 + nameLen + extraLen).arrayBuffer();
    const metaBytes = new Uint8Array(metaSlice);
    const fileName = decodeEntryName(metaBytes.subarray(0, nameLen), (flags & 0x0800) !== 0);

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      const exDv = new DataView(metaSlice, nameLen, extraLen);
      let ex = 0;
      while (ex + 4 <= extraLen) {
        const tag = u16(exDv, ex);
        const sz = u16(exDv, ex + 2);
        if (tag === 0x0001 && ex + 4 + sz <= extraLen) {
          let p = ex + 4;
          if (uncompressedSize === 0xffffffff && p + 8 <= ex + 4 + sz) {
            uncompressedSize = u64Safe(exDv, p);
            p += 8;
          }
          if (compressedSize === 0xffffffff && p + 8 <= ex + 4 + sz) {
            compressedSize = u64Safe(exDv, p);
          }
          break;
        }
        ex += 4 + sz;
      }
    }

    const dataStart = offset + 30 + nameLen + extraLen;
    if (dataStart + compressedSize > blob.size) break;

    if (fileName && !fileName.endsWith('/') && !fileName.startsWith('__MACOSX/')) {
      entries.push({
        fileName,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset: offset,
      });
    }
    offset = dataStart + compressedSize;
  }

  return entries.length > 0 ? { isZip64: false, entries } : null;
}

function isNordProgramOrMetadataFile(path: string): boolean {
  return /\.(ns4p|ns4l|ns4s|ns3f|ns2p|ne6p|np5p)$/i.test(path);
}

function isNestedRestoreFile(path: string): boolean {
  return /\.(ns4b|ns4y|ns3b|ns3y|ns2b|ne6b|zip)$/i.test(path);
}

/**
 * Streams a Nord Stage 4 Restore (.ns4 / .ns4b / .zip) archive without loading the entire file into RAM,
 * extracting playable audio assets (.npno, .nsmp4, .nsmp3, .nsmp, .wav, .sf2, .sf3) one by one.
 */
export async function extractNordRestoreArchive(
  file: Blob,
  fileName: string,
  fallbackFolder: TimbreFolderId,
  onAsset: (asset: ExtractedRestoreAsset) => Promise<void>,
  onProgress?: (progress: RestoreProgressUpdate) => void,
  signal?: AbortSignal,
  depth = 0
): Promise<RestoreExtractionSummary> {
  onProgress?.({
    phase: 'scanning',
    currentIndex: 0,
    totalCount: 0,
    currentName: fileName,
  });

  // 1. Check direct CBIN single-timbre container (e.g., if user renamed a single .npno/.nsmp4 to .ns4)
  if (file.size >= 24) {
    const headBuf = await file.slice(0, 16).arrayBuffer();
    const headBytes = new Uint8Array(headBuf);
    const magic = String.fromCharCode(headBytes[0], headBytes[1], headBytes[2], headBytes[3]);
    if (magic === 'CBIN') {
      const tag = String.fromCharCode(headBytes[8], headBytes[9], headBytes[10], headBytes[11]);
      if (tag === 'npno' || tag === 'nsmp') {
        const format: TimbreFileFormat = tag === 'npno' ? 'npno' : 'nsmp4';
        const cleanName = fileName.replace(/\.(ns4|ns4b|ns3b|ns2b|ne6b)$/i, '') + '.' + format;
        const buffer = await file.arrayBuffer();
        await onAsset({
          entryPath: cleanName,
          fileName: cleanName,
          format,
          targetFolder: inferNordRestoreFolder(cleanName, format, fallbackFolder),
          buffer,
          fileSize: buffer.byteLength,
        });
        return {
          containerType: 'cbin',
          totalArchiveEntries: 1,
          programFilesCount: 0,
          extractedCount: 1,
          skippedCount: 0,
          errorCount: 0,
        };
      }
    }
  }

  // 2. Try ZIP32 / ZIP64 Central Directory via streaming Blob slices (with PK local-header fallback)
  let zip = await parseZipCentralDirectory(file);
  if (!zip) {
    zip = await parseZipLocalHeadersFallback(file);
  }
  if (!zip) {
    return {
      containerType: 'unknown',
      totalArchiveEntries: 0,
      programFilesCount: 0,
      extractedCount: 0,
      skippedCount: 0,
      errorCount: 1,
      diagnosticMessage:
        'Estrutura proprietária não-ZIP ou arquivo criptografado/corrompido. Exporte os arquivos individuais (.npno / .nsmp4) pelo Nord Sound Manager ou selecione o pacote .ns4b/.zip compatível.',
    };
  }

  let programFilesCount = 0;
  let extractedCount = 0;
  let skippedCount = 0;
  let errorCount = 0;
  let diagnosticMessage: string | undefined;

  const playableEntries: Array<{ entry: ZipCentralEntry; format: TimbreFileFormat }> = [];
  const nestedEntries: ZipCentralEntry[] = [];

  for (const entry of zip.entries) {
    if (isNordProgramOrMetadataFile(entry.fileName)) {
      programFilesCount++;
      continue;
    }
    const fmt = detectTimbreFormat(entry.fileName);
    if (fmt && fmt !== 'builtin') {
      playableEntries.push({ entry, format: fmt });
    } else if (depth === 0 && isNestedRestoreFile(entry.fileName)) {
      nestedEntries.push(entry);
    } else {
      skippedCount++;
    }
  }

  const totalWork = playableEntries.length + nestedEntries.length;

  for (let i = 0; i < playableEntries.length; i++) {
    if (signal?.aborted) break;
    const { entry, format } = playableEntries[i];
    const baseName = entry.fileName.split('/').pop() || entry.fileName;

    onProgress?.({
      phase: 'extracting',
      currentIndex: i + 1,
      totalCount: totalWork,
      currentName: baseName,
    });
    await yieldToUi();
    if (signal?.aborted) break;

    try {
      const rawSlice = await getZipEntryDataBlob(file, entry);
      if (!rawSlice) {
        errorCount++;
        continue;
      }
      const buffer = await decompressZipEntryBlob(rawSlice, entry.compressionMethod);
      const targetFolder = inferNordRestoreFolder(entry.fileName, format, fallbackFolder);

      await onAsset({
        entryPath: entry.fileName,
        fileName: baseName,
        format,
        targetFolder,
        buffer,
        fileSize: buffer.byteLength,
      });
      extractedCount++;
    } catch (err) {
      errorCount++;
      if (err instanceof DOMException && err.name === 'QuotaExceededError') {
        diagnosticMessage =
          'Armazenamento local do navegador cheio (QuotaExceededError) ao salvar os timbres extraídos. Libere espaço removendo bancos grandes ou use a versão Desktop nativa.';
        break;
      }
    }
  }

  // Handle nested .ns4b / .ns4y / .zip inside factory restore .zip wrappers
  const MAX_COMPRESSED_NESTED_BYTES = 512 * 1024 * 1024;
  for (let j = 0; j < nestedEntries.length; j++) {
    if (signal?.aborted) break;
    const nested = nestedEntries[j];
    const baseName = nested.fileName.split('/').pop() || nested.fileName;

    onProgress?.({
      phase: 'scanning',
      currentIndex: playableEntries.length + j + 1,
      totalCount: totalWork,
      currentName: baseName,
    });
    await yieldToUi();
    if (signal?.aborted) break;

    if (nested.compressionMethod !== 0 && nested.uncompressedSize > MAX_COMPRESSED_NESTED_BYTES) {
      errorCount++;
      diagnosticMessage = `O arquivo interno "${baseName}" (${(nested.uncompressedSize / (1024 * 1024)).toFixed(0)} MB) está comprimido dentro do .zip. Descompacte o .zip no sistema e importe o "${baseName}" diretamente.`;
      continue;
    }

    try {
      const rawSlice = await getZipEntryDataBlob(file, nested);
      if (!rawSlice) {
        errorCount++;
        continue;
      }
      let nestedBlob: Blob;
      if (nested.compressionMethod === 0) {
        nestedBlob = rawSlice;
      } else {
        const decompBuf = await decompressZipEntryBlob(rawSlice, nested.compressionMethod);
        nestedBlob = new Blob([decompBuf]);
      }

      const subSummary = await extractNordRestoreArchive(
        nestedBlob,
        baseName,
        fallbackFolder,
        onAsset,
        onProgress,
        signal,
        depth + 1
      );
      programFilesCount += subSummary.programFilesCount;
      extractedCount += subSummary.extractedCount;
      skippedCount += subSummary.skippedCount;
      errorCount += subSummary.errorCount;
      if (subSummary.diagnosticMessage && !diagnosticMessage) {
        diagnosticMessage = subSummary.diagnosticMessage;
      }
    } catch {
      errorCount++;
    }
  }

  return {
    containerType: zip.isZip64 ? 'zip64' : 'zip',
    totalArchiveEntries: zip.entries.length,
    programFilesCount,
    extractedCount,
    skippedCount,
    errorCount,
    diagnosticMessage,
  };
}

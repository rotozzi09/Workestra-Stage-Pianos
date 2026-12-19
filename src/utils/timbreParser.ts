import { BasicSoundBank, SoundBankLoader } from 'spessasynth_core';
import {
  ParsedSampleRegion,
  Sf2PresetInfo,
  TimbreFileFormat,
  TimbreFolderId,
  TimbreItem,
} from '../types/workstation';
import { decodeNsmpFile, inspectNsmpMetadata, parseNpnoIndex } from './nordDecoder';
import {
  decodeSfzBundleToParsedRegions,
  isWsfzBundle,
  parseSfzText,
  parseWsfzHeader,
} from './sfzParser';

const SUPPORTED_EXTENSIONS: TimbreFileFormat[] = ['sf2', 'sf3', 'npno', 'nsmp4', 'nsmp3', 'nsmp', 'wav', 'sfz', 'flac'];

export function detectTimbreFormat(fileName: string): TimbreFileFormat | null {
  const lower = fileName.toLowerCase();
  for (const ext of SUPPORTED_EXTENSIONS) {
    if (lower.endsWith('.' + ext)) return ext;
  }
  return null;
}

export function stripTimbreExtension(fileName: string): string {
  return fileName.replace(/\.(sf2|sf3|npno|nsmp4|nsmp3|nsmp|wav|sfz|flac)$/i, '');
}

/**
 * Infer folder from relative webkitRelativePath when importing a parent directory tree.
 */
export function inferFolderFromPath(relativePath: string, fallbackFolder: TimbreFolderId): TimbreFolderId {
  const norm = relativePath.toLowerCase().replace(/\\/g, '/');
  const parts = norm.split('/').slice(0, -1).join('/');
  if (parts.includes('piano a') || parts.includes('piano_a') || parts.includes('piano-a') || parts.includes('acust') || parts.includes('acoust')) {
    return 'piano-a';
  }
  if (parts.includes('piano b') || parts.includes('piano_b') || parts.includes('piano-b') || parts.includes('ep') || parts.includes('eletric') || parts.includes('electric')) {
    return 'piano-b';
  }
  if (parts.includes('string') || parts.includes('corda')) {
    return 'strings';
  }
  if (parts.includes('synth') || parts.includes('sint')) {
    return 'synth';
  }
  if (parts.includes('organ') || parts.includes('orgao') || parts.includes('órgão')) {
    return 'organ';
  }
  if (parts.includes('pad')) {
    return 'pads';
  }
  if (parts.includes('drum') || parts.includes('bateria') || parts.includes('perc')) {
    return 'drums';
  }
  return fallbackFolder;
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  const max = Math.min(view.byteLength, offset + length);
  for (let i = offset; i < max; i++) {
    const c = view.getUint8(i);
    if (c === 0) break;
    if (c >= 32 && c <= 126) out += String.fromCharCode(c);
  }
  return out.trim();
}

export interface ParsedTimbrePayload {
  format: TimbreFileFormat;
  sf2Presets?: string[];
  sf2PresetInfos?: Sf2PresetInfo[];
  regions: ParsedSampleRegion[];
  metadataNote: string;
  audioStatus: 'ready' | 'metadata-only' | 'error';
}

export function decodeAudioDataSafe(ctx: AudioContext, buffer: ArrayBuffer): Promise<AudioBuffer> {
  const copy = buffer.slice(0);
  return new Promise((resolve, reject) => {
    let settled = false;
    try {
      const maybePromise = ctx.decodeAudioData(
        copy,
        (decoded) => {
          if (!settled) {
            settled = true;
            resolve(decoded);
          }
        },
        (err) => {
          if (!settled) {
            settled = true;
            reject(err || new Error('Falha ao decodificar áudio'));
          }
        }
      );
      if (maybePromise && typeof (maybePromise as Promise<AudioBuffer>).then === 'function') {
        (maybePromise as Promise<AudioBuffer>).then(
          (decoded) => {
            if (!settled) {
              settled = true;
              resolve(decoded);
            }
          },
          (err) => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          }
        );
      }
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });
}

/**
 * Extracts preset list from SF2/SF3/DLS via SpessaSynth Core.
 */
export async function parseSoundBankMetadata(buffer: ArrayBuffer): Promise<{
  presets: Sf2PresetInfo[];
  sampleCount: number;
  bankName: string;
}> {
  await BasicSoundBank.ready;
  const bank = SoundBankLoader.fromArrayBuffer(buffer.slice(0));
  const presets: Sf2PresetInfo[] = bank.presets.map((p) => ({
    name: p.name || `Program ${p.program}`,
    bankMSB: p.bankMSB ?? 0,
    bankLSB: p.bankLSB ?? 0,
    program: p.program ?? 0,
    isDrum: Boolean(p.isDrum || p.isGMGSDrum),
  }));
  return {
    presets,
    sampleCount: bank.samples.length,
    bankName: bank.soundBankInfo?.name || '',
  };
}

/**
 * Scans Nord container bytes for any embedded uncompressed RIFF/WAVE streams.
 */
async function tryExtractEmbeddedWaves(
  buffer: ArrayBuffer,
  audioCtx?: AudioContext
): Promise<ParsedSampleRegion[]> {
  if (!audioCtx || buffer.byteLength < 64) return [];
  const bytes = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  const regions: ParsedSampleRegion[] = [];

  // Search up to 24 embedded RIFF....WAVE headers using fast indexOf jumps
  let i = 0;
  while (i <= bytes.length - 44 && regions.length < 24) {
    const nextR = bytes.indexOf(0x52, i);
    if (nextR === -1 || nextR > bytes.length - 44) break;
    i = nextR;
    if (
      bytes[i + 1] === 0x49 && // I
      bytes[i + 2] === 0x46 && // F
      bytes[i + 3] === 0x46 && // F
      bytes[i + 8] === 0x57 && // W
      bytes[i + 9] === 0x41 && // A
      bytes[i + 10] === 0x56 && // V
      bytes[i + 11] === 0x45 // E
    ) {
      const riffSize = dv.getUint32(i + 4, true) + 8;
      if (riffSize >= 44 && i + riffSize <= bytes.length) {
        try {
          const slice = buffer.slice(i, i + riffSize);
          const decoded = await decodeAudioDataSafe(audioCtx, slice);
          regions.push({
            name: `Embedded WAV #${regions.length + 1}`,
            originalPitch: 60,
            sampleRate: decoded.sampleRate,
            pcmFloat32: decoded.getChannelData(0),
          });
          i += riffSize;
          continue;
        } catch {
          // Ignore non-decodable false positive
        }
      }
    }
    i++;
  }
  return regions;
}

/**
 * Parses SoundFont (.sf2 / .sf3) via SpessaSynth Core, .wav headers, and inspects .npno / .nsmp3 / .nsmp4 containers.
 */
export async function parseTimbreFile(
  buffer: ArrayBuffer,
  format: TimbreFileFormat,
  audioCtx?: AudioContext,
  metadataOnly = false
): Promise<ParsedTimbrePayload> {
  if (format === 'wav') {
    let sampleRate = 44100;
    let isValidRiff = false;
    if (buffer.byteLength >= 44) {
      const dv = new DataView(buffer);
      if (readAscii(dv, 0, 4) === 'RIFF' && readAscii(dv, 8, 4) === 'WAVE') {
        isValidRiff = true;
        sampleRate = dv.getUint32(24, true) || 44100;
      }
    }
    if (!metadataOnly && audioCtx) {
      try {
        const decoded = await decodeAudioDataSafe(audioCtx, buffer);
        sampleRate = decoded.sampleRate || sampleRate;
      } catch {
        return {
          format: 'wav',
          regions: [],
          metadataNote: 'WAV inválido ou codec não suportado',
          audioStatus: 'error',
        };
      }
    } else if (!isValidRiff) {
      return {
        format: 'wav',
        regions: [],
        metadataNote: 'WAV inválido ou cabeçalho RIFF ausente',
        audioStatus: 'error',
      };
    }
    return {
      format: 'wav',
      regions: [],
      metadataNote: `WAV PCM · ${(sampleRate / 1000).toFixed(1)} kHz`,
      audioStatus: 'ready',
    };
  }

  if (format === 'flac') {
    let sampleRate = 44100;
    let isValidFlac = false;
    if (buffer.byteLength >= 26) {
      const u8 = new Uint8Array(buffer);
      if (u8[0] === 0x66 && u8[1] === 0x4c && u8[2] === 0x61 && u8[3] === 0x43) {
        isValidFlac = true;
        // STREAMINFO metadata block starts at byte 4 (header 4 bytes + 10 bytes offsets -> bytes 18..20 hold 20-bit sample rate)
        const sr = (u8[18] << 12) | (u8[19] << 4) | (u8[20] >> 4);
        if (sr >= 8000 && sr <= 384000) {
          sampleRate = sr;
        }
      }
    }
    if (!metadataOnly && audioCtx) {
      try {
        const decoded = await decodeAudioDataSafe(audioCtx, buffer);
        sampleRate = decoded.sampleRate || sampleRate;
      } catch {
        return {
          format: 'flac',
          regions: [],
          metadataNote: 'FLAC inválido ou não suportado pelo motor de áudio',
          audioStatus: 'error',
        };
      }
    } else if (!isValidFlac) {
      return {
        format: 'flac',
        regions: [],
        metadataNote: 'FLAC inválido ou assinatura fLaC ausente',
        audioStatus: 'error',
      };
    }
    return {
      format: 'flac',
      regions: [],
      metadataNote: `FLAC Lossless · ${(sampleRate / 1000).toFixed(1)} kHz`,
      audioStatus: 'ready',
    };
  }

  if (format === 'sfz') {
    if (isWsfzBundle(buffer)) {
      try {
        const { manifest } = parseWsfzHeader(buffer);
        if (metadataOnly || !audioCtx) {
          return {
            format: 'sfz',
            regions: [],
            metadataNote: `SFZ · ${manifest.regions.length} zona(s) · ${manifest.files.length} sample(s)`,
            audioStatus: manifest.regions.length > 0 ? 'ready' : 'error',
          };
        }
        const regions = await decodeSfzBundleToParsedRegions(buffer, audioCtx, decodeAudioDataSafe);
        return {
          format: 'sfz',
          regions,
          metadataNote: `SFZ · ${regions.length} zona(s) decodificada(s) · ${manifest.files.length} sample(s)`,
          audioStatus: regions.length > 0 ? 'ready' : 'error',
        };
      } catch (err) {
        return {
          format: 'sfz',
          regions: [],
          metadataNote: `SFZ · Erro ao abrir pacote (${err instanceof Error ? err.message : 'inválido'})`,
          audioStatus: 'error',
        };
      }
    }
    const text = new TextDecoder().decode(buffer);
    const defs = parseSfzText(text);
    return {
      format: 'sfz',
      regions: [],
      metadataNote:
        defs.length > 0
          ? `SFZ (${defs.length} zonas) sem os arquivos de áudio (.wav/.flac). Use 'Importar Pasta' ou selecione o .sfz junto com os samples.`
          : 'SFZ vazio ou sem regiões (<region>) válidas.',
      audioStatus: 'error',
    };
  }

  if (format === 'sf2' || format === 'sf3') {
    try {
      const parsed = await parseSoundBankMetadata(buffer);
      const sf2Presets = parsed.presets.map((p) => p.name);
      return {
        format,
        sf2Presets,
        sf2PresetInfos: parsed.presets,
        regions: [],
        metadataNote: `${format.toUpperCase()} · ${parsed.presets.length} presets · ${parsed.sampleCount} samples · SpessaSynth`,
        audioStatus: parsed.presets.length > 0 ? 'ready' : 'error',
      };
    } catch {
      return {
        format,
        sf2Presets: [],
        sf2PresetInfos: [],
        regions: [],
        metadataNote: `${format.toUpperCase()} · Erro ao ler banco SoundFont`,
        audioStatus: 'error',
      };
    }
  }

  // Native Nord container decoding (.npno, .nsmp, .nsmp3, .nsmp4)
  if (format === 'npno') {
    try {
      const idx = parseNpnoIndex(buffer);
      const chLabel = idx.meta.channels === 2 ? 'Estéreo' : 'Mono';
      return {
        format: 'npno',
        regions: [],
        metadataNote: `NPNO ${idx.meta.versionLabel} · ${chLabel} · ${idx.attackStrokes.length} samples · Nord Nativo`,
        audioStatus: idx.attackStrokes.length > 0 ? 'ready' : 'error',
      };
    } catch (err) {
      const embeddedRegions = await tryExtractEmbeddedWaves(buffer, audioCtx);
      if (embeddedRegions.length > 0) {
        return {
          format,
          regions: embeddedRegions,
          metadataNote: `${format.toUpperCase()} · ${embeddedRegions.length} amostra(s) WAV extraída(s)`,
          audioStatus: 'ready',
        };
      }
      return {
        format,
        regions: [],
        metadataNote: `NPNO · Erro ao decodificar (${err instanceof Error ? err.message : 'formato inválido'})`,
        audioStatus: 'error',
      };
    }
  }

  if (format === 'nsmp' || format === 'nsmp3' || format === 'nsmp4') {
    try {
      if (metadataOnly) {
        const meta = inspectNsmpMetadata(buffer);
        const chLabel = meta.channels === 2 ? 'Estéreo' : 'Mono';
        return {
          format,
          regions: [],
          metadataNote: `${format.toUpperCase()} (${meta.versionLabel}) · ${meta.zoneCount} zona(s) · ${chLabel} · Nord Nativo`,
          audioStatus: meta.zoneCount > 0 ? 'ready' : 'error',
        };
      }

      const decoded = decodeNsmpFile(buffer);
      const regions: ParsedSampleRegion[] = decoded.zones.map((z) => ({
        name: z.name,
        originalPitch: z.rootMidi,
        lowKey: z.lowKey,
        highKey: z.highKey,
        velMin: z.velMin,
        velMax: z.velMax,
        sampleRate: z.sampleRate,
        loopStart: z.loopStartSec,
        loopEnd: z.loopEndSec,
        pcmFloat32: z.pcmLeft,
        pcmRightFloat32: z.pcmRight,
        gainLinear: z.gainLinear,
        detuneCents: z.detuneCents,
      }));
      const chLabel = decoded.meta.channels === 2 ? 'Estéreo' : 'Mono';
      return {
        format,
        regions,
        metadataNote: `${format.toUpperCase()} (${decoded.meta.versionLabel}) · ${regions.length} zona(s) · ${chLabel} · Nord Nativo`,
        audioStatus: regions.length > 0 ? 'ready' : 'error',
      };
    } catch (err) {
      if (!metadataOnly) {
        const embeddedRegions = await tryExtractEmbeddedWaves(buffer, audioCtx);
        if (embeddedRegions.length > 0) {
          return {
            format,
            regions: embeddedRegions,
            metadataNote: `${format.toUpperCase()} · ${embeddedRegions.length} amostra(s) WAV extraída(s)`,
            audioStatus: 'ready',
          };
        }
      }
      return {
        format,
        regions: [],
        metadataNote: `${format.toUpperCase()} · Erro ao decodificar (${err instanceof Error ? err.message : 'formato inválido'})`,
        audioStatus: 'error',
      };
    }
  }

  const dv = new DataView(buffer);
  const magic = buffer.byteLength >= 16 ? readAscii(dv, 0, 12) : '';
  return {
    format,
    regions: [],
    metadataNote: `${format.toUpperCase()}${magic ? ` (${magic.slice(0, 8)})` : ''} · ${(buffer.byteLength / 1024).toFixed(0)} KB`,
    audioStatus: 'metadata-only',
  };
}

/* ---------------- IndexedDB Persistence for User Timbres ---------------- */

const DB_NAME = 'workestra_timbres_db';
const DB_VERSION = 1;
const META_STORE = 'timbre_meta';
const BLOB_STORE = 'timbre_blobs';

let cachedDbPromise: Promise<IDBDatabase> | null = null;

function openTimbreDB(): Promise<IDBDatabase> {
  if (cachedDbPromise) return cachedDbPromise;
  cachedDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        db.createObjectStore(BLOB_STORE);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        cachedDbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        cachedDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      cachedDbPromise = null;
      reject(req.error);
    };
  });
  return cachedDbPromise;
}

export async function saveUserTimbreToDB(item: TimbreItem, binary: ArrayBuffer): Promise<void> {
  const db = await openTimbreDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
    tx.objectStore(META_STORE).put(item);
    tx.objectStore(BLOB_STORE).put(binary, item.id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transação IndexedDB abortada'));
  });
}

export async function saveUserTimbresBatchToDB(
  entries: Array<{ item: TimbreItem; binary: ArrayBuffer }>
): Promise<void> {
  if (entries.length === 0) return;
  const db = await openTimbreDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
    const metaStore = tx.objectStore(META_STORE);
    const blobStore = tx.objectStore(BLOB_STORE);
    for (const entry of entries) {
      metaStore.put(entry.item);
      blobStore.put(entry.binary, entry.item.id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transação IndexedDB abortada'));
  });
}

export async function updateUserTimbreMetaInDB(item: TimbreItem): Promise<void> {
  try {
    const db = await openTimbreDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function loadAllUserTimbresMeta(): Promise<TimbreItem[]> {
  try {
    const db = await openTimbreDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(META_STORE, 'readonly');
      const req = tx.objectStore(META_STORE).getAll();
      req.onsuccess = () => resolve((req.result as TimbreItem[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function loadTimbreBinaryFromDB(id: string): Promise<ArrayBuffer | null> {
  try {
    const db = await openTimbreDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readonly');
      const req = tx.objectStore(BLOB_STORE).get(id);
      req.onsuccess = () => resolve((req.result as ArrayBuffer) || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function deleteUserTimbreFromDB(id: string): Promise<void> {
  const db = await openTimbreDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
    tx.objectStore(META_STORE).delete(id);
    tx.objectStore(BLOB_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

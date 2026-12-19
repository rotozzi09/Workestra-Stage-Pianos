import { ParsedSampleRegion } from '../types/workstation';

export interface SfzRegionDefinition {
  name: string;
  samplePath: string;
  originalPitch: number;
  lowKey: number;
  highKey: number;
  velMin: number;
  velMax: number;
  detuneCents: number;
  gainLinear: number;
  loopContinuous: boolean;
  loopStartFrame?: number;
  loopEndFrame?: number;
}

export interface WsfzManifestFile {
  path: string;
  offset: number;
  length: number;
}

export interface WsfzManifestRegion {
  name: string;
  fileIndex: number;
  originalPitch: number;
  lowKey: number;
  highKey: number;
  velMin: number;
  velMax: number;
  detuneCents: number;
  gainLinear: number;
  loopContinuous: boolean;
  loopStartFrame?: number;
  loopEndFrame?: number;
}

export interface WsfzManifest {
  version: 1;
  files: WsfzManifestFile[];
  regions: WsfzManifestRegion[];
}

export interface SfzCachedRegion {
  rootMidi: number;
  lowKey?: number;
  highKey?: number;
  velMin?: number;
  velMax?: number;
  buffer: AudioBuffer;
  loopStart?: number;
  loopEnd?: number;
  gainLinear?: number;
  detuneCents?: number;
}

const WSFZ_MAGIC = [0x57, 0x53, 0x46, 0x5a] as const; // "WSFZ"

const NOTE_NAME_OFFSETS: Record<string, number> = {
  c: 0,
  'c#': 1,
  db: 1,
  d: 2,
  'd#': 3,
  eb: 3,
  e: 4,
  fb: 4,
  'e#': 5,
  f: 5,
  'f#': 6,
  gb: 6,
  g: 7,
  'g#': 8,
  ab: 8,
  a: 9,
  'a#': 10,
  bb: 10,
  b: 11,
  cb: 11,
};

export function parseSfzMidiNote(raw: string | undefined, fallback = 60): number {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (/^-?\d+$/.test(trimmed)) {
    const n = parseInt(trimmed, 10);
    return Math.max(0, Math.min(127, n));
  }
  const m = trimmed.match(/^([a-gA-G][#b]?)(-?\d+)$/);
  if (!m) return fallback;
  const semi = NOTE_NAME_OFFSETS[m[1].toLowerCase()];
  if (semi === undefined) return fallback;
  const octave = parseInt(m[2], 10);
  const midi = (octave + 1) * 12 + semi;
  return Math.max(0, Math.min(127, midi));
}

function normalizeRelPath(p: string): string {
  return String(p || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/');
}

function resolveJoinedPath(baseDir: string, defaultPath: string, samplePath: string): string {
  const cleanSample = normalizeRelPath(samplePath);
  const cleanDefault = normalizeRelPath(defaultPath);
  const parts: string[] = [];

  const pushSegments = (segStr: string) => {
    for (const seg of segStr.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop();
      } else {
        parts.push(seg);
      }
    }
  };

  if (baseDir) pushSegments(normalizeRelPath(baseDir));
  if (cleanDefault) pushSegments(cleanDefault);
  pushSegments(cleanSample);
  return parts.join('/');
}

function parseSectionOpcodes(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const normalized = body.replace(/\r\n/g, '\n').replace(/\n+/g, ' ');
  const keyMatches: Array<{ key: string; valueStart: number; matchStart: number }> = [];
  const re = /(?:^|\s)([a-zA-Z0-9_]+)=/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) {
    keyMatches.push({
      key: m[1].toLowerCase(),
      matchStart: m.index,
      valueStart: m.index + m[0].length,
    });
  }
  for (let i = 0; i < keyMatches.length; i++) {
    const cur = keyMatches[i];
    const nextStart = i + 1 < keyMatches.length ? keyMatches[i + 1].matchStart : normalized.length;
    out[cur.key] = normalized.slice(cur.valueStart, nextStart).trim();
  }
  return out;
}

/**
 * Parses an SFZ instrument definition string (<control>, <global>, <group>, <region>)
 * into normalized synthesis/mapping regions.
 */
export function parseSfzText(sfzText: string): SfzRegionDefinition[] {
  const stripped = sfzText
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '');

  const headerRe = /<(control|global|group|region|master)>/gi;
  const headers: Array<{ tag: string; start: number; bodyStart: number }> = [];
  let hm: RegExpExecArray | null;
  while ((hm = headerRe.exec(stripped)) !== null) {
    headers.push({
      tag: hm[1].toLowerCase(),
      start: hm.index,
      bodyStart: hm.index + hm[0].length,
    });
  }

  let defaultPath = '';
  let globalOpcodes: Record<string, string> = {};
  let masterOpcodes: Record<string, string> = {};
  let groupOpcodes: Record<string, string> = {};
  const regions: SfzRegionDefinition[] = [];

  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    const bodyEnd = i + 1 < headers.length ? headers[i + 1].start : stripped.length;
    const ops = parseSectionOpcodes(stripped.slice(h.bodyStart, bodyEnd));

    if (h.tag === 'control') {
      if (ops.default_path !== undefined) {
        defaultPath = ops.default_path;
      }
      continue;
    }
    if (h.tag === 'global') {
      globalOpcodes = { ...globalOpcodes, ...ops };
      masterOpcodes = {};
      groupOpcodes = {};
      continue;
    }
    if (h.tag === 'master') {
      masterOpcodes = { ...ops };
      groupOpcodes = {};
      continue;
    }
    if (h.tag === 'group') {
      groupOpcodes = { ...ops };
      continue;
    }
    if (h.tag === 'region') {
      const merged = { ...globalOpcodes, ...masterOpcodes, ...groupOpcodes, ...ops };
      if (!merged.sample) continue;

      const singleKey = merged.key !== undefined ? parseSfzMidiNote(merged.key, 60) : undefined;
      const lowKey =
        merged.lokey !== undefined
          ? parseSfzMidiNote(merged.lokey, 0)
          : singleKey !== undefined
          ? singleKey
          : 0;
      const highKey =
        merged.hikey !== undefined
          ? parseSfzMidiNote(merged.hikey, 127)
          : singleKey !== undefined
          ? singleKey
          : 127;
      const originalPitch =
        merged.pitch_keycenter !== undefined
          ? parseSfzMidiNote(merged.pitch_keycenter, singleKey ?? 60)
          : singleKey !== undefined
          ? singleKey
          : Math.round((lowKey + highKey) / 2);

      const velMin = merged.lovel !== undefined ? Math.max(0, Math.min(127, parseInt(merged.lovel, 10) || 0)) : 0;
      const velMax =
        merged.hivel !== undefined ? Math.max(velMin, Math.min(127, parseInt(merged.hivel, 10) || 127)) : 127;

      const tuneCents = merged.tune !== undefined ? parseFloat(merged.tune) || 0 : 0;
      const transposeSemis = merged.transpose !== undefined ? parseFloat(merged.transpose) || 0 : 0;
      const detuneCents = tuneCents + transposeSemis * 100;

      const volumeDb = merged.volume !== undefined ? parseFloat(merged.volume) || 0 : 0;
      const gainLinear = Math.max(0.01, Math.min(4, Math.pow(10, volumeDb / 20)));

      const loopMode = (merged.loop_mode || '').toLowerCase();
      const loopStartFrame =
        merged.loop_start !== undefined
          ? parseInt(merged.loop_start, 10)
          : merged.loopstart !== undefined
          ? parseInt(merged.loopstart, 10)
          : undefined;
      const loopEndFrame =
        merged.loop_end !== undefined
          ? parseInt(merged.loop_end, 10)
          : merged.loopend !== undefined
          ? parseInt(merged.loopend, 10)
          : undefined;
      const loopContinuous =
        loopMode === 'loop_continuous' ||
        loopMode === 'loop_sustain' ||
        (loopMode !== 'no_loop' &&
          loopMode !== 'one_shot' &&
          loopStartFrame !== undefined &&
          loopEndFrame !== undefined &&
          loopEndFrame > loopStartFrame);

      const resolvedSample = resolveJoinedPath('', merged.default_path ?? defaultPath, merged.sample);
      const baseName = resolvedSample.split('/').pop() || resolvedSample;

      regions.push({
        name: baseName,
        samplePath: resolvedSample,
        originalPitch,
        lowKey: Math.min(lowKey, highKey),
        highKey: Math.max(lowKey, highKey),
        velMin,
        velMax,
        detuneCents,
        gainLinear,
        loopContinuous,
        loopStartFrame: Number.isFinite(loopStartFrame) ? loopStartFrame : undefined,
        loopEndFrame: Number.isFinite(loopEndFrame) ? loopEndFrame : undefined,
      });
    }
  }

  return regions;
}

export function isWsfzBundle(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 8) return false;
  const u8 = new Uint8Array(buffer, 0, 4);
  return (
    u8[0] === WSFZ_MAGIC[0] &&
    u8[1] === WSFZ_MAGIC[1] &&
    u8[2] === WSFZ_MAGIC[2] &&
    u8[3] === WSFZ_MAGIC[3]
  );
}

export function parseWsfzHeader(buffer: ArrayBuffer): { manifest: WsfzManifest; dataOffset: number } {
  if (!isWsfzBundle(buffer)) {
    throw new Error('Pacote SFZ inválido (cabeçalho WSFZ ausente)');
  }
  const dv = new DataView(buffer);
  const manifestLen = dv.getUint32(4, true);
  if (8 + manifestLen > buffer.byteLength) {
    throw new Error('Pacote WSFZ truncado');
  }
  const manifestBytes = new Uint8Array(buffer, 8, manifestLen);
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as WsfzManifest;
  return { manifest, dataOffset: 8 + manifestLen };
}

export interface SfzPackResult {
  bundleBuffer: ArrayBuffer;
  regionCount: number;
  packedFileCount: number;
  missingSamples: string[];
  consumedFileKeys: string[];
}

/**
 * Bundles an SFZ definition together with its referenced companion audio buffers
 * (.wav / .flac / .ogg) into one self-contained WSFZ binary blob for offline storage.
 */
export function packSfzBundle(
  sfzText: string,
  sfzRelPath: string,
  availableFiles: Map<string, ArrayBuffer>
): SfzPackResult {
  const rawRegions = parseSfzText(sfzText);
  const sfzNorm = normalizeRelPath(sfzRelPath);
  const sfzDir = sfzNorm.includes('/') ? sfzNorm.slice(0, sfzNorm.lastIndexOf('/')) : '';

  // Index available files by exact lowercased path AND by basename fallback
  const lowerExactMap = new Map<string, string>();
  const basenameMap = new Map<string, string>();
  for (const key of availableFiles.keys()) {
    const norm = normalizeRelPath(key);
    const low = norm.toLowerCase();
    lowerExactMap.set(low, key);
    const base = low.split('/').pop() || low;
    if (!basenameMap.has(base)) basenameMap.set(base, key);
  }

  const findMatchingKey = (sampleRel: string): string | null => {
    const clean = normalizeRelPath(sampleRel);
    const joined = resolveJoinedPath(sfzDir, '', clean).toLowerCase();
    if (lowerExactMap.has(joined)) return lowerExactMap.get(joined)!;

    const directLower = clean.toLowerCase();
    if (lowerExactMap.has(directLower)) return lowerExactMap.get(directLower)!;

    // Suffix match (e.g., folder import adds top-level directory prefix)
    for (const [lowPath, origKey] of lowerExactMap.entries()) {
      if (lowPath.endsWith('/' + joined) || lowPath.endsWith('/' + directLower)) {
        return origKey;
      }
    }

    const base = directLower.split('/').pop() || directLower;
    if (basenameMap.has(base)) return basenameMap.get(base)!;
    return null;
  };

  const packedFiles: Array<{ path: string; key: string; buffer: ArrayBuffer }> = [];
  const fileIndexByKey = new Map<string, number>();
  const missingSamples: string[] = [];
  const manifestRegions: WsfzManifestRegion[] = [];

  for (const reg of rawRegions) {
    const matchedKey = findMatchingKey(reg.samplePath);
    if (!matchedKey) {
      if (!missingSamples.includes(reg.samplePath)) {
        missingSamples.push(reg.samplePath);
      }
      continue;
    }
    let fIdx = fileIndexByKey.get(matchedKey);
    if (fIdx === undefined) {
      const buf = availableFiles.get(matchedKey);
      if (!buf) continue;
      fIdx = packedFiles.length;
      fileIndexByKey.set(matchedKey, fIdx);
      packedFiles.push({ path: reg.samplePath, key: matchedKey, buffer: buf });
    }
    manifestRegions.push({
      name: reg.name,
      fileIndex: fIdx,
      originalPitch: reg.originalPitch,
      lowKey: reg.lowKey,
      highKey: reg.highKey,
      velMin: reg.velMin,
      velMax: reg.velMax,
      detuneCents: reg.detuneCents,
      gainLinear: reg.gainLinear,
      loopContinuous: reg.loopContinuous,
      loopStartFrame: reg.loopStartFrame,
      loopEndFrame: reg.loopEndFrame,
    });
  }

  let runningOffset = 0;
  const manifestFiles: WsfzManifestFile[] = packedFiles.map((f) => {
    const entry = { path: f.path, offset: runningOffset, length: f.buffer.byteLength };
    runningOffset += f.buffer.byteLength;
    return entry;
  });

  const manifest: WsfzManifest = {
    version: 1,
    files: manifestFiles,
    regions: manifestRegions,
  };

  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  const totalBytes = 8 + manifestBytes.byteLength + runningOffset;
  const out = new Uint8Array(totalBytes);
  out.set(WSFZ_MAGIC, 0);
  new DataView(out.buffer).setUint32(4, manifestBytes.byteLength, true);
  out.set(manifestBytes, 8);

  let writePos = 8 + manifestBytes.byteLength;
  for (const f of packedFiles) {
    out.set(new Uint8Array(f.buffer), writePos);
    writePos += f.buffer.byteLength;
  }

  return {
    bundleBuffer: out.buffer,
    regionCount: manifestRegions.length,
    packedFileCount: packedFiles.length,
    missingSamples,
    consumedFileKeys: packedFiles.map((f) => f.key),
  };
}

export async function decodeSfzBundleToAudioBuffers(
  buffer: ArrayBuffer,
  ctx: AudioContext,
  decodeAudio: (ctx: AudioContext, slice: ArrayBuffer) => Promise<AudioBuffer>
): Promise<SfzCachedRegion[]> {
  const { manifest, dataOffset } = parseWsfzHeader(buffer);
  const decodedFiles = new Map<number, AudioBuffer>();

  for (let i = 0; i < manifest.files.length; i++) {
    const f = manifest.files[i];
    const start = dataOffset + f.offset;
    const end = start + f.length;
    if (start < dataOffset || end > buffer.byteLength) continue;
    const slice = buffer.slice(start, end);
    try {
      const audioBuf = await decodeAudio(ctx, slice);
      decodedFiles.set(i, audioBuf);
    } catch {
      // Skip corrupt/unsupported individual sample
    }
  }

  const regions: SfzCachedRegion[] = [];
  for (const r of manifest.regions) {
    const buf = decodedFiles.get(r.fileIndex);
    if (!buf) continue;
    const sr = buf.sampleRate || 44100;
    const hasLoop =
      r.loopContinuous &&
      r.loopStartFrame !== undefined &&
      r.loopEndFrame !== undefined &&
      r.loopEndFrame > r.loopStartFrame;

    regions.push({
      rootMidi: r.originalPitch,
      lowKey: r.lowKey,
      highKey: r.highKey,
      velMin: r.velMin,
      velMax: r.velMax,
      buffer: buf,
      loopStart: hasLoop ? r.loopStartFrame! / sr : undefined,
      loopEnd: hasLoop ? r.loopEndFrame! / sr : undefined,
      gainLinear: r.gainLinear,
      detuneCents: r.detuneCents,
    });
  }

  return regions;
}

export async function decodeSfzBundleToParsedRegions(
  buffer: ArrayBuffer,
  ctx: AudioContext,
  decodeAudio: (ctx: AudioContext, slice: ArrayBuffer) => Promise<AudioBuffer>
): Promise<ParsedSampleRegion[]> {
  const { manifest, dataOffset } = parseWsfzHeader(buffer);
  const decodedFiles = new Map<number, AudioBuffer>();

  for (let i = 0; i < manifest.files.length; i++) {
    const f = manifest.files[i];
    const start = dataOffset + f.offset;
    const end = start + f.length;
    if (start < dataOffset || end > buffer.byteLength) continue;
    try {
      const audioBuf = await decodeAudio(ctx, buffer.slice(start, end));
      decodedFiles.set(i, audioBuf);
    } catch {
      // skip
    }
  }

  const regions: ParsedSampleRegion[] = [];
  for (const r of manifest.regions) {
    const buf = decodedFiles.get(r.fileIndex);
    if (!buf) continue;
    const sr = buf.sampleRate || 44100;
    const hasLoop =
      r.loopContinuous &&
      r.loopStartFrame !== undefined &&
      r.loopEndFrame !== undefined &&
      r.loopEndFrame > r.loopStartFrame;

    regions.push({
      name: r.name,
      originalPitch: r.originalPitch,
      lowKey: r.lowKey,
      highKey: r.highKey,
      velMin: r.velMin,
      velMax: r.velMax,
      sampleRate: sr,
      loopStart: hasLoop ? r.loopStartFrame! / sr : undefined,
      loopEnd: hasLoop ? r.loopEndFrame! / sr : undefined,
      pcmFloat32: buf.getChannelData(0),
      pcmRightFloat32: buf.numberOfChannels > 1 ? buf.getChannelData(1) : undefined,
      gainLinear: r.gainLinear,
      detuneCents: r.detuneCents,
    });
  }

  return regions;
}

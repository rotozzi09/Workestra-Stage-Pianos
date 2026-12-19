/**
 * Native browser decoder for Nord proprietary sample & piano containers:
 * - `.npno` (Nord Piano Library v5/v6, CNSP container)
 * - `.nsmp` (Nord Sample Library v2, NWS container)
 * - `.nsmp3` / `.nsmp4` (Nord Sample Library v3/v4, NSMP container)
 *
 * Format layouts, finite-difference predictor, bit-packing, and velocity tables
 * ported to TypeScript from `jmoo/drawbar` (`crates/nord-format`),
 * Copyright (c) jmoo/drawbar contributors, BSD 3-Clause License.
 */

export interface NordDecodedZone {
  name: string;
  rootMidi: number;
  lowKey: number;
  highKey: number;
  velMin: number;
  velMax: number;
  sampleRate: number;
  channels: 1 | 2;
  pcmLeft: Float32Array;
  pcmRight?: Float32Array;
  loopStartSec?: number;
  loopEndSec?: number;
  gainLinear: number;
  detuneCents: number;
  decayDbPerSec?: number;
}

export interface NordParsedMetadata {
  kind: 'npno' | 'nsmp';
  versionLabel: string;
  instrumentName: string;
  subName?: string;
  channels: 1 | 2;
  zoneCount: number;
  strokeCount: number;
}

export interface NpnoStrokeMeta {
  index: number;
  rootMidi: number;
  bank: number; // 0 = Attack, 1 = Resonance, 2 = Release
  layer: number;
  threshold: number;
  velMin: number;
  velMax: number;
  frames: number;
  blocks: number;
  audioOffsetInBody: number;
  seeds: [number[], number[]];
  loopStartFrame: number;
  loopLenFrames: number;
  trimRaw: number;
  decayRaw: number;
  gainLinear: number;
}

export interface NpnoIndexData {
  meta: NordParsedMetadata;
  streamVersion: number;
  channels: 1 | 2;
  bodyStart: number;
  bodyEnd: number;
  keyMap: Uint8Array; // 128 entries: rootMidi or 0xff
  fineTuneCents: Float32Array; // 128 entries
  attackStrokes: NpnoStrokeMeta[];
  attackByRoot: Map<number, NpnoStrokeMeta[]>;
}

const NORD_SAMPLE_RATE = 35002;
const NOTES = 128;
const UNCOVERED = 0xff;
const MAX_ORDER = 4;

const DIFFERENCE: readonly number[][] = [
  [1],
  [1, -1],
  [1, -2, 1],
  [1, -3, 3, -1],
  [1, -4, 6, -4, 1],
];

// Electro 5 velocity reach table from jmoo/drawbar (ne5/velocity.rs)
const REACH_MED: readonly number[] = [
  127, 105, 99, 91, 83, 75, 67, 61, 55, 51, 47, 43, 39, 37, 31, 29, 25, 21, 17, 15, 11,
];
const REACH_STEP = 10;
const HIGHEST_THRESHOLD = (REACH_MED.length - 1) * REACH_STEP; // 200

function npnoTopVelocity(threshold: number): number {
  if (threshold > HIGHEST_THRESHOLD) return 0;
  const step = Math.floor(threshold / REACH_STEP);
  const into = threshold % REACH_STEP;
  const low = REACH_MED[step];
  const high = step + 1 < REACH_MED.length ? REACH_MED[step + 1] : low;
  return low - Math.ceil(((low - high) * into) / REACH_STEP);
}

function readAscii(bytes: Uint8Array, start: number, end: number): string {
  const safeStart = Math.max(0, Math.min(bytes.length, start));
  const safeEnd = Math.max(safeStart, Math.min(bytes.length, end));
  let out = '';
  for (let i = safeStart; i < safeEnd; i++) {
    const b = bytes[i];
    if (b === 0) break;
    if (b >= 32 && b <= 126) out += String.fromCharCode(b);
  }
  return out.trim();
}

function le32(bytes: Uint8Array, at: number): number {
  return (
    (bytes[at] |
      (bytes[at + 1] << 8) |
      (bytes[at + 2] << 16) |
      (bytes[at + 3] << 24)) >>>
    0
  );
}

function be16(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 8) | bytes[at + 1]) >>> 0;
}

function be16Signed(bytes: Uint8Array, at: number): number {
  const v = be16(bytes, at);
  return v >= 0x8000 ? v - 0x10000 : v;
}

function be32(bytes: Uint8Array, at: number): number {
  return (
    ((bytes[at] << 24) |
      (bytes[at + 1] << 16) |
      (bytes[at + 2] << 8) |
      bytes[at + 3]) >>>
    0
  );
}

function beFloat32(bytes: Uint8Array, at: number): number {
  if (at + 4 > bytes.length) return NaN;
  const dv = new DataView(bytes.buffer, bytes.byteOffset + at, 4);
  return dv.getFloat32(0, false);
}

interface CbinContainer {
  generation: 0 | 1;
  tag: string;
  version: number;
  bodyStart: number;
  bodyEnd: number;
}

function parseCbinContainer(bytes: Uint8Array): CbinContainer {
  if (bytes.length < 0x18) {
    throw new Error('Arquivo Nord muito pequeno para cabeçalho CBIN');
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'CBIN') {
    throw new Error(`Assinatura CBIN inválida (${magic})`);
  }
  const genRaw = le32(bytes, 4);
  if (genRaw !== 0 && genRaw !== 1) {
    throw new Error(`Versão CBIN desconhecida: ${genRaw}`);
  }
  const generation = genRaw as 0 | 1;
  const tag = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  const version = le32(bytes, 20);
  const bodyStart = generation === 0 ? 0x18 : 0x2c;
  const bodyEnd = generation === 0 ? bytes.length - 2 : bytes.length;
  if (bodyEnd <= bodyStart || bytes.length < bodyStart) {
    throw new Error('Corpo CBIN truncado');
  }
  return { generation, tag, version, bodyStart, bodyEnd };
}

function predictSample(history: Int32Array, order: number, residual: number): number {
  let value = residual;
  if (order === 1) {
    value += history[0];
  } else if (order === 2) {
    value += 2 * history[0] - history[1];
  } else if (order === 3) {
    value += 3 * history[0] - 3 * history[1] + history[2];
  } else if (order === 4) {
    value += 4 * history[0] - 6 * history[1] + 4 * history[2] - history[3];
  } else if (order > 0) {
    const coeffs = DIFFERENCE[order];
    for (let j = 1; j < coeffs.length; j++) {
      value -= coeffs[j] * history[j - 1];
    }
  }
  history[3] = history[2];
  history[2] = history[1];
  history[1] = history[0];
  history[0] = value;
  return value;
}

/* ============================================================================
 * .NPNO (Nord Piano Library v5/v6, CNSP)
 * ==========================================================================*/

const NPNO_BLOCK_WORDS = 511;
const NPNO_OVERLAP = 64;
const NPNO_DIRECTORY_AT = 0x732;
const NPNO_RECORD_LEN = 118;
const NPNO_LADDER_UNITY = 0x00800000;
const NPNO_DECAY_PER_UNIT = 0.024;

export function parseNpnoIndex(buffer: ArrayBuffer): NpnoIndexData {
  const bytes = new Uint8Array(buffer);
  const cbin = parseCbinContainer(bytes);
  if (cbin.tag !== 'npno') {
    throw new Error(`Tag esperada 'npno', encontrada '${cbin.tag}'`);
  }

  const body = bytes.subarray(cbin.bodyStart, cbin.bodyEnd);
  if (body.length < NPNO_DIRECTORY_AT) {
    throw new Error('Arquivo .npno truncado antes do diretório');
  }
  const magic = String.fromCharCode(body[0], body[1], body[2], body[3]);
  if (magic !== 'CNSP') {
    throw new Error(`Stream CNSP inválido (${magic})`);
  }

  const streamVersion = be16(body, 0x04);
  if (streamVersion !== 0x450 && streamVersion !== 0x464) {
    throw new Error(`Versão .npno não suportada: 0x${streamVersion.toString(16)}`);
  }
  const isV6 = streamVersion === 0x464;
  const channelsRaw = be16(body, 0x61e);
  if (channelsRaw !== 1 && channelsRaw !== 2) {
    throw new Error(`Contagem de canais inválida em .npno: ${channelsRaw}`);
  }
  const channels = channelsRaw as 1 | 2;
  const strokeCount = be16(body, 0x620);

  const combinedName = readAscii(body, 0x1c, 0x3c);
  const parts = combinedName.split('#');
  const rawName = parts[0]?.trim() || 'Nord Piano';
  const variant = parts[1]?.trim() || '';
  const longName = isV6 ? readAscii(body, 0x3c, 0x5c) : '';
  const description = isV6 ? readAscii(body, 0x5c, 0x7c) : '';
  const instrumentName = longName || rawName;

  const keyMap = body.slice(0x8c, 0x8c + NOTES);
  const fineTuneCents = new Float32Array(NOTES);
  for (let k = 0; k < NOTES; k++) {
    const raw = body[0x18c + k];
    const signed = raw >= 128 ? raw - 256 : raw;
    fineTuneCents[k] = signed * 0.7;
  }

  const gainByte = body[0x40c];
  const libGainTenths = gainByte >= 128 ? gainByte - 256 : gainByte;

  // Build root list from 128 per-root counts at 0x622
  const roots: number[] = [];
  for (let note = 0; note < NOTES; note++) {
    const cnt = be16(body, 0x622 + note * 2);
    for (let j = 0; j < cnt; j++) {
      roots.push(note);
    }
  }
  if (roots.length !== strokeCount) {
    throw new Error(`Diretório .npno inconsistente (${roots.length} vs ${strokeCount})`);
  }

  const dirEnd = NPNO_DIRECTORY_AT + strokeCount * NPNO_RECORD_LEN;
  if (body.length < dirEnd) {
    throw new Error('Diretório de strokes .npno truncado');
  }

  const allAttack: NpnoStrokeMeta[] = [];
  const attackByRoot = new Map<number, NpnoStrokeMeta[]>();

  for (let i = 0; i < strokeCount; i++) {
    const recAt = NPNO_DIRECTORY_AT + i * NPNO_RECORD_LEN;
    const rec = body.subarray(recAt, recAt + NPNO_RECORD_LEN);
    const bank = rec[0x04];
    if (bank !== 0) continue; // Bank 0 = Attack (only strokes needed for note-on playback)

    const rootMidi = roots[i];
    const layer = rec[0x05];
    const frames = be32(rec, 0x06);
    const blocks = be16(rec, 0x0a);
    const audioOffsetInBody = be32(rec, 0x00);

    const seeds0 = [
      be16Signed(rec, 0x0c),
      be16Signed(rec, 0x0e),
      be16Signed(rec, 0x10),
      be16Signed(rec, 0x12),
    ];
    const seeds1 = [
      be16Signed(rec, 0x14),
      be16Signed(rec, 0x16),
      be16Signed(rec, 0x18),
      be16Signed(rec, 0x1a),
    ];

    const loopStartFrame = be32(rec, 0x1c);
    const loopLenFrames = be32(rec, 0x20);
    const decayRaw = be32(rec, 0x2e);
    const trimRaw = be16Signed(rec, 0x34);
    const thresholdRaw = rec[0x74];

    // Gain calculation (jmoo/drawbar npno/mod.rs)
    let gainDb = libGainTenths / 10;
    if (isV6) {
      const trimDb = -trimRaw * 0.1;
      gainDb = Math.min(10.8, gainDb + trimDb);
    } else {
      if (trimRaw < 0) {
        gainDb = -120; // Silenced in V5
      } else {
        gainDb -= trimRaw * 1.0;
      }
    }
    const gainLinear = gainDb <= -90 ? 0.0001 : Math.pow(10, gainDb / 20);

    const strokeMeta: NpnoStrokeMeta = {
      index: i,
      rootMidi,
      bank,
      layer,
      threshold: thresholdRaw,
      velMin: 0,
      velMax: 127,
      frames,
      blocks,
      audioOffsetInBody,
      seeds: [seeds0, seeds1],
      loopStartFrame,
      loopLenFrames,
      trimRaw,
      decayRaw,
      gainLinear,
    };

    allAttack.push(strokeMeta);
    const list = attackByRoot.get(rootMidi) || [];
    list.push(strokeMeta);
    attackByRoot.set(rootMidi, list);
  }

  // Compute velocity windows per root (jmoo/drawbar Version::threshold + ne5::velocity)
  for (const list of attackByRoot.values()) {
    list.sort((a, b) => a.layer - b.layer);
    if (list.length <= 1) {
      if (list[0]) {
        list[0].velMin = 0;
        list[0].velMax = 127;
      }
      continue;
    }

    const scale = isV6 ? 1 : 5;
    let prevLouderLayer: number | undefined;
    for (const s of list) {
      const effectiveThresh = isV6 && s.threshold > 0
        ? s.threshold
        : Math.ceil(((prevLouderLayer ?? 0) * scale + s.layer * scale) / 2);
      s.threshold = effectiveThresh;
      prevLouderLayer = s.layer;
    }

    // Sort by threshold ascending (loudest = smallest threshold = highest topVelocity)
    list.sort((a, b) => a.threshold - b.threshold);
    for (let idx = 0; idx < list.length; idx++) {
      const curr = list[idx];
      const topVel = idx === 0 ? 127 : Math.max(1, npnoTopVelocity(curr.threshold));
      const nextTopVel =
        idx + 1 < list.length ? Math.max(0, npnoTopVelocity(list[idx + 1].threshold)) : 0;
      curr.velMax = topVel;
      curr.velMin = idx + 1 < list.length ? Math.min(topVel, nextTopVel + 1) : 0;
    }
  }

  return {
    meta: {
      kind: 'npno',
      versionLabel: isV6 ? 'v6' : 'v5',
      instrumentName,
      subName: [variant, description].filter(Boolean).join(' · ') || undefined,
      channels,
      zoneCount: attackByRoot.size,
      strokeCount,
    },
    streamVersion,
    channels,
    bodyStart: cbin.bodyStart,
    bodyEnd: cbin.bodyEnd,
    keyMap,
    fineTuneCents,
    attackStrokes: allAttack,
    attackByRoot,
  };
}

// Reusable scratch buffers to eliminate per-stroke Int32Array GC allocations during playback
const npnoHistory0 = new Int32Array(MAX_ORDER);
const npnoHistory1 = new Int32Array(MAX_ORDER);
let npnoScratchCap = 0;
let npnoBlockBuf0 = new Int32Array(0);
let npnoBlockBuf1 = new Int32Array(0);

function ensureNpnoScratchBuffers(maxBlockFrames: number): [Int32Array, Int32Array] {
  if (maxBlockFrames > npnoScratchCap) {
    npnoScratchCap = maxBlockFrames;
    npnoBlockBuf0 = new Int32Array(maxBlockFrames);
    npnoBlockBuf1 = new Int32Array(maxBlockFrames);
  }
  return [npnoBlockBuf0, npnoBlockBuf1];
}

export function extractNpnoStrokeSlice(
  fileBytes: Uint8Array,
  index: NpnoIndexData,
  stroke: NpnoStrokeMeta
): Uint8Array {
  const ch = index.channels;
  const blockBytes = NPNO_BLOCK_WORDS * 2 * ch;
  const spanBytes = stroke.blocks * blockBytes;
  const start = index.bodyStart + stroke.audioOffsetInBody;
  if (start + spanBytes > index.bodyEnd) {
    throw new Error('Dados de áudio .npno truncados');
  }
  return fileBytes.subarray(start, start + spanBytes);
}

export function decodeNpnoStroke(
  fileBytes: Uint8Array,
  index: NpnoIndexData,
  stroke: NpnoStrokeMeta
): { pcmLeft: Float32Array; pcmRight?: Float32Array; decayDbPerSec?: number } {
  const ch = index.channels;
  const blockBytes = NPNO_BLOCK_WORDS * 2 * ch;
  const audio = extractNpnoStrokeSlice(fileBytes, index, stroke);
  const frames = stroke.frames;
  const outL = new Float32Array(frames);
  const outR = ch === 2 ? new Float32Array(frames) : undefined;
  let outPos = 0;

  for (let j = 0; j < MAX_ORDER; j++) {
    npnoHistory0[j] = stroke.seeds[0][MAX_ORDER - 1 - j];
    if (ch === 2) {
      npnoHistory1[j] = stroke.seeds[1][MAX_ORDER - 1 - j];
    }
  }
  const history = [npnoHistory0, npnoHistory1];

  // Max frames per block is 8 * (blockBytes - 2) / (1 * ch)
  const maxBlockFrames = (8 * (blockBytes - 2)) / ch;
  const blockBufs = ensureNpnoScratchBuffers(maxBlockFrames);
  const blockBuf0 = blockBufs[0];
  const blockBuf1 = blockBufs[1];

  const inv32768 = 1 / 32768;

  for (let b = 0; b < stroke.blocks; b++) {
    const rawOffset = b * blockBytes;
    const headerWord = be16(audio, rawOffset);
    const width = headerWord & 0x1f;
    const order = (headerWord >> 5) & 0x7;
    if (width < 1 || width > 16 || order > MAX_ORDER) {
      throw new Error(`Bloco .npno inválido (width=${width}, order=${order})`);
    }

    const blockFrames = Math.floor((8 * (blockBytes - 2)) / (width * ch));
    const owned = blockFrames - NPNO_OVERLAP;
    if (owned <= 0) {
      throw new Error(`Bloco .npno muito curto (${blockFrames} frames)`);
    }

    // Read width-bit fields low-bit-first from big-endian u16 words
    let wordPos = rawOffset + 2;
    const blockEnd = rawOffset + blockBytes;
    let reservoir = 0;
    let held = 0;
    const mask = (1 << width) - 1;
    const signBit = 1 << (width - 1);
    const fullRange = 1 << width;

    for (let f = 0; f < blockFrames; f++) {
      for (let c = 0; c < ch; c++) {
        while (held < width) {
          if (wordPos + 2 > blockEnd) {
            throw new Error('Fim inesperado de palavras no bloco .npno');
          }
          const w = (audio[wordPos] << 8) | audio[wordPos + 1];
          reservoir = (reservoir | (w << held)) >>> 0;
          held += 16;
          wordPos += 2;
        }
        const unsignedVal = reservoir & mask;
        reservoir = reservoir >>> width;
        held -= width;
        const signedVal = (unsignedVal & signBit) !== 0 ? unsignedVal - fullRange : unsignedVal;
        const val = predictSample(history[c], order, signedVal);
        blockBufs[c][f] = val;
      }
    }

    // Restore predictor history from just before the overlap
    for (let c = 0; c < ch; c++) {
      const buf = blockBufs[c];
      for (let j = 0; j < MAX_ORDER; j++) {
        history[c][j] = buf[owned - 1 - j];
      }
    }

    // Emit owned samples (clamped to i16 range)
    const emitCount = Math.min(owned, frames - outPos);
    for (let f = 0; f < emitCount; f++) {
      let s0 = blockBuf0[f];
      if (s0 > 32767) s0 = 32767;
      else if (s0 < -32768) s0 = -32768;
      outL[outPos + f] = s0 * inv32768;

      if (outR) {
        let s1 = blockBuf1[f];
        if (s1 > 32767) s1 = 32767;
        else if (s1 < -32768) s1 = -32768;
        outR[outPos + f] = s1 * inv32768;
      }
    }
    outPos += emitCount;
  }

  let decayDbPerSec: number | undefined;
  if (stroke.loopLenFrames > 0 && stroke.decayRaw > 0 && stroke.decayRaw < NPNO_LADDER_UNITY) {
    decayDbPerSec = (NPNO_LADDER_UNITY - stroke.decayRaw) * NPNO_DECAY_PER_UNIT;
  }

  return { pcmLeft: outL, pcmRight: outR, decayDbPerSec };
}

/* ============================================================================
 * .NSMP / .NSMP3 / .NSMP4 (Nord Sample Library v2/v3/v4)
 * ==========================================================================*/

type NsmpLayout = 'V2' | 'V3' | 'V4';

interface NsmpSection {
  tag: string;
  version: number;
  payload: Uint8Array;
  payloadOffsetInBody: number;
}

function readNsmpSections(body: Uint8Array, wide: boolean): NsmpSection[] {
  const sections: NsmpSection[] = [];
  const headerLen = wide ? 12 : 9;
  let pos = 0;
  while (pos < body.length) {
    if (pos + headerLen > body.length) {
      throw new Error('Cabeçalho de seção .nsmp truncado');
    }
    let tag: string;
    let version: number;
    let len: number;
    if (wide) {
      tag = String.fromCharCode(body[pos], body[pos + 1], body[pos + 2], body[pos + 3]);
      version = be32(body, pos + 4);
      len = be32(body, pos + 8);
    } else {
      tag = String.fromCharCode(body[pos], body[pos + 1], body[pos + 2]);
      version = body[pos + 4];
      len = be32(body, pos + 5);
    }
    const payloadOffsetInBody = pos + headerLen;
    const end = payloadOffsetInBody + len;
    if (end > body.length) {
      throw new Error(`Seção ${tag} excede tamanho do arquivo`);
    }
    sections.push({
      tag,
      version,
      payload: body.subarray(payloadOffsetInBody, end),
      payloadOffsetInBody,
    });
    pos = end;
  }
  return sections;
}

function readBigEndianField(stream: Uint8Array, bitOffset: number, width: number): number {
  let v = 0;
  for (let b = 0; b < width; b++) {
    const bitIdx = bitOffset + b;
    const bit = (stream[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
    v = (v << 1) | bit;
  }
  const signBit = 1 << (width - 1);
  return (v & signBit) !== 0 ? v - (1 << width) : v;
}

function decodeNsmpStroke(
  stroke: Uint8Array,
  strokeAtInBody: number,
  layout: NsmpLayout,
  filePeak: number
): {
  channels: 1 | 2;
  pcmLeft: Float32Array;
  pcmRight?: Float32Array;
  loopStartSec?: number;
  loopEndSec?: number;
  zoneGainDb?: number;
} {
  const isV2 = layout === 'V2';
  const isV4 = layout === 'V4';
  const wordLen = isV2 ? 3 : 4;
  const wordBits = wordLen * 8;
  const headerLen = isV2 ? 51 : 68;
  const cell = isV2 ? 24 : 32;

  if (stroke.length < headerLen) {
    throw new Error('Stroke .nsmp menor que seu cabeçalho');
  }

  const stream = stroke.subarray(headerLen);
  const words = Math.floor(stream.length / wordLen);
  const readWord = (idx: number): number => {
    const o = idx * wordLen;
    if (wordLen === 3) {
      return ((stream[o] << 16) | (stream[o + 1] << 8) | stream[o + 2]) >>> 0;
    }
    return be32(stream, o);
  };

  // Read directory pointers at SEEK_AT=20, stride=9
  const firstPtr = be16(stroke, 20);
  const termPtr = be16(stroke, 20 + 9 * 3);

  const WRAP = 65536;
  const base = Math.floor((strokeAtInBody + headerLen) / wordLen) % WRAP;
  const firstRecord = (firstPtr + WRAP - base) % WRAP;
  if (firstRecord >= words) {
    throw new Error('Ponteiro inicial do stroke .nsmp fora do stream');
  }

  let last = (termPtr + WRAP - base) % WRAP;
  while (last + WRAP < words) {
    last += WRAP;
  }
  const hasLast = last < words;

  const isTerminatorCell = (raw: number): number | null => {
    if (raw >>> 24 !== 0) return null;
    const oneToOne = ((raw >>> 23) & 1) !== 0;
    const width = ((raw >>> 19) & 0xf) + 1;
    const mark = ((raw >>> 18) & 1) !== 0;
    const reserved = ((raw >>> 17) & 1) !== 0;
    const order = (raw >>> 14) & 0x7;
    const count = raw & 0x3fff;
    if (oneToOne && width === 1 && !mark && !reserved && order === 0 && (count === cell || count === 2 * cell)) {
      return count;
    }
    return null;
  };

  const stereo = hasLast && isTerminatorCell(readWord(last)) === 2 * cell;
  const channels: 1 | 2 = stereo ? 2 : 1;
  const wideOpenings = stereo && isV4;

  // Walk records first to know total fields & decode residuals
  interface WalkedRec {
    firstField: number;
    oneToOne: boolean;
    order: number;
    mark: boolean;
    values: Int32Array;
  }

  const records: WalkedRec[] = [];
  let totalFields = 0;
  let i = firstRecord;
  let gathered = new Uint8Array(0);
  let terminated = false;

  while (i < words) {
    const raw = readWord(i);
    const over = raw >>> 24;
    const oneToOne = ((raw >>> 23) & 1) !== 0;
    const width = ((raw >>> 19) & 0xf) + 1;
    const mark = ((raw >>> 18) & 1) !== 0;
    const reserved = ((raw >>> 17) & 1) !== 0;
    const order = (raw >>> 14) & 0x7;
    const count = raw & 0x3fff;

    const termCell = isTerminatorCell(raw);
    if ((hasLast && i === last) || termCell !== null) {
      terminated = true;
      break;
    }

    if (over !== 0 || reserved || order > MAX_ORDER || count === 0) {
      throw new Error(`Registro .nsmp malformado na palavra ${i}`);
    }

    let span: number;
    if (wideOpenings) {
      const halfSpan = Math.ceil(((count / 2) * width) / wordBits);
      span = 1 + 2 * halfSpan;
    } else {
      span = Math.ceil((wordBits + count * width) / wordBits);
    }

    if (i + span > (hasLast ? last : words)) {
      throw new Error(`Desync em .nsmp na palavra ${i}`);
    }

    const values = new Int32Array(count);
    const baseBit = (i + 1) * wordBits;

    if (!stereo) {
      for (let k = 0; k < count; k++) {
        values[k] = readBigEndianField(stream, baseBit + k * width, width);
      }
    } else if (wideOpenings) {
      const per = count / 2;
      const halfWords = Math.ceil((per * width) / wordBits);
      const needed = halfWords * wordLen;
      if (gathered.length < needed) gathered = new Uint8Array(needed);
      for (let c = 0; c < 2; c++) {
        for (let k = 0; k < halfWords; k++) {
          const srcAt = (i + 1 + 2 * k + c) * wordLen;
          for (let b = 0; b < wordLen; b++) {
            gathered[k * wordLen + b] = stream[srcAt + b];
          }
        }
        const offset = c * per;
        for (let k = 0; k < per; k++) {
          values[offset + k] = readBigEndianField(gathered, k * width, width);
        }
      }
    } else {
      // V2 & V3 alternate channel fields in one bitstream
      const per = count / 2;
      for (let c = 0; c < 2; c++) {
        const offset = c * per;
        for (let j = 0; j < per; j++) {
          const fieldIdx = 2 * j + c;
          values[offset + j] = readBigEndianField(stream, baseBit + fieldIdx * width, width);
        }
      }
    }

    records.push({ firstField: totalFields, oneToOne, order, mark, values });
    totalFields += count;
    i += span;
    while (i < words && readWord(i) === 0) i++;
  }

  if (!terminated) {
    throw new Error('Stroke .nsmp sem terminador');
  }

  const peak = Math.max(1, filePeak);
  const exponent = stroke[12];
  const bits = Math.floor(Math.log2(peak)) + 1;
  const exactPower = (peak & (peak - 1)) === 0 ? 1 : 0;
  const shift = exponent + bits - 22 - exactPower;
  const scale = Math.pow(2, shift);

  const frames = Math.floor(totalFields / channels);
  const outL = new Float32Array(frames);
  const outR = channels === 2 ? new Float32Array(frames) : undefined;
  const history = [new Int32Array(MAX_ORDER), new Int32Array(MAX_ORDER)];
  const inv32768 = 1 / 32768;

  let loopStartFrame: number | undefined;

  for (const rec of records) {
    const order = rec.oneToOne ? 0 : rec.order;
    if (rec.mark && loopStartFrame === undefined) {
      loopStartFrame = Math.floor(rec.firstField / channels);
    }
    const per = Math.floor(rec.values.length / channels);
    const frameBase = Math.floor(rec.firstField / channels);
    for (let c = 0; c < channels; c++) {
      const valOffset = c * per;
      const target = c === 0 ? outL : outR!;
      const hist = history[c];
      for (let k = 0; k < per; k++) {
        const predicted = predictSample(hist, order, rec.values[valOffset + k]);
        let scaled = shift >= 0 ? predicted * scale : Math.floor(predicted / Math.pow(2, -shift));
        if (scaled > 32767) scaled = 32767;
        else if (scaled < -32768) scaled = -32768;
        const idx = frameBase + k;
        if (idx < frames) target[idx] = scaled * inv32768;
      }
    }
  }

  let loopStartSec: number | undefined;
  let loopEndSec: number | undefined;
  if (loopStartFrame !== undefined && frames > loopStartFrame + 64) {
    loopStartSec = loopStartFrame / NORD_SAMPLE_RATE;
    loopEndSec = frames / NORD_SAMPLE_RATE;
  }

  let zoneGainDb: number | undefined;
  if (!isV2) {
    const db = beFloat32(stroke, 57);
    if (Number.isFinite(db)) zoneGainDb = db;
  }

  return {
    channels,
    pcmLeft: outL,
    pcmRight: outR,
    loopStartSec,
    loopEndSec,
    zoneGainDb,
  };
}

function nsmpStrokePeak(stroke: Uint8Array, layout: NsmpLayout): number {
  if (stroke.length < 16) return 0;
  const v = ((stroke[13] << 16) | (stroke[14] << 8) | stroke[15]) >>> 0;
  const signed = layout !== 'V2' && v >= 0x800000 ? v - 0x1000000 : v;
  return Math.abs(signed);
}

function readMapGainLinear(bytes: Uint8Array, at: number): number {
  const g = ((bytes[at] << 16) | (bytes[at + 1] << 8) | bytes[at + 2]) >>> 0;
  return g / 0x100000;
}

function readMapDetuneCents(bytes: Uint8Array, at: number): number {
  const raw = ((bytes[at] << 16) | (bytes[at + 1] << 8) | bytes[at + 2]) >>> 0;
  const signed = raw >= 0x800000 ? raw - 0x1000000 : raw;
  return (signed / 256) * 100;
}

export function inspectNsmpMetadata(buffer: ArrayBuffer): NordParsedMetadata {
  const bytes = new Uint8Array(buffer);
  const cbin = parseCbinContainer(bytes);
  if (cbin.tag !== 'nsmp') {
    throw new Error(`Tag esperada 'nsmp', encontrada '${cbin.tag}'`);
  }
  if (cbin.version >= 500) {
    throw new Error(`Versão .nsmp (${cbin.version}) ainda não suportada`);
  }

  const layout: NsmpLayout =
    cbin.version >= 400 ? 'V4' : cbin.version >= 300 ? 'V3' : 'V2';
  const body = bytes.subarray(cbin.bodyStart, cbin.bodyEnd);
  const wide = layout !== 'V2';
  const sections = readNsmpSections(body, wide);

  const hdrTag = wide ? '\0hdr' : 'hdr';
  const mapTag = wide ? '\0map' : 'map';
  const stkTag = wide ? '\0stk' : 'stk';

  const hdr = sections.find((s) => s.tag === hdrTag);
  const mapSec = sections.find((s) => s.tag === mapTag);
  const stkSecs = sections.filter((s) => s.tag === stkTag);
  if (!hdr || !mapSec || stkSecs.length === 0) {
    throw new Error('Seções obrigatórias (hdr/map/stk) ausentes no arquivo .nsmp');
  }

  let instrumentName = '';
  let subName = '';
  if (wide) {
    instrumentName = readAscii(hdr.payload, 10, 76);
    subName = readAscii(hdr.payload, 76, hdr.payload.length);
  } else {
    instrumentName = hdr.payload.length >= 44 ? readAscii(hdr.payload, 12, 44) : '';
  }

  // Peek channel flag on the first stroke terminator word without decoding audio
  let channels: 1 | 2 = 1;
  const firstStk = stkSecs[0];
  const isV2 = layout === 'V2';
  const headerLen = isV2 ? 51 : 68;
  const wordLen = isV2 ? 3 : 4;
  const cell = isV2 ? 24 : 32;
  if (firstStk && firstStk.payload.length >= headerLen + wordLen) {
    const stroke = firstStk.payload;
    const stream = stroke.subarray(headerLen);
    const words = Math.floor(stream.length / wordLen);
    const termPtr = be16(stroke, 20 + 9 * 3);
    const WRAP = 65536;
    const base = Math.floor((firstStk.payloadOffsetInBody + headerLen) / wordLen) % WRAP;
    let last = (termPtr + WRAP - base) % WRAP;
    while (last + WRAP < words) last += WRAP;
    if (last < words) {
      const o = last * wordLen;
      const raw =
        wordLen === 3
          ? ((stream[o] << 16) | (stream[o + 1] << 8) | stream[o + 2]) >>> 0
          : be32(stream, o);
      if (raw >>> 24 === 0 && (raw & 0x3fff) === 2 * cell) {
        channels = 2;
      }
    }
  }

  return {
    kind: 'nsmp',
    versionLabel: layout.toLowerCase(),
    instrumentName: instrumentName || 'Nord Sample',
    subName: subName || undefined,
    channels,
    zoneCount: stkSecs.length,
    strokeCount: stkSecs.length,
  };
}

export function decodeNsmpFile(buffer: ArrayBuffer): {
  meta: NordParsedMetadata;
  zones: NordDecodedZone[];
} {
  const bytes = new Uint8Array(buffer);
  const cbin = parseCbinContainer(bytes);
  if (cbin.tag !== 'nsmp') {
    throw new Error(`Tag esperada 'nsmp', encontrada '${cbin.tag}'`);
  }
  if (cbin.version >= 500) {
    throw new Error(`Versão .nsmp (${cbin.version}) ainda não suportada`);
  }

  const layout: NsmpLayout =
    cbin.version >= 400 ? 'V4' : cbin.version >= 300 ? 'V3' : 'V2';
  const body = bytes.subarray(cbin.bodyStart, cbin.bodyEnd);
  const wide = layout !== 'V2';
  const sections = readNsmpSections(body, wide);

  const hdrTag = wide ? '\0hdr' : 'hdr';
  const mapTag = wide ? '\0map' : 'map';
  const stkTag = wide ? '\0stk' : 'stk';

  const hdr = sections.find((s) => s.tag === hdrTag);
  const mapSec = sections.find((s) => s.tag === mapTag);
  const stkSecs = sections.filter((s) => s.tag === stkTag);
  if (!hdr || !mapSec || stkSecs.length === 0) {
    throw new Error('Seções obrigatórias (hdr/map/stk) ausentes no arquivo .nsmp');
  }

  let instrumentName = '';
  let subName = '';
  if (wide) {
    instrumentName = readAscii(hdr.payload, 10, 76);
    subName = readAscii(hdr.payload, 76, hdr.payload.length);
  } else {
    instrumentName = hdr.payload.length >= 44 ? readAscii(hdr.payload, 12, 44) : '';
  }

  // Compute global filePeak across all strokes (critical for exact dequantization)
  let filePeak = 0;
  for (const s of stkSecs) {
    const p = nsmpStrokePeak(s.payload, layout);
    if (p > filePeak) filePeak = p;
  }

  interface RawZone {
    rootMidi: number;
    lowKey?: number;
    highKey: number;
    velMin: number;
    velMax: number;
    gainLinear: number;
    detuneCents: number;
    stk: NsmpSection;
  }

  const rawZones: RawZone[] = [];

  if (!wide) {
    // Narrow V2 (.nsmp)
    const map = mapSec.payload;
    const isEarly = mapSec.version === 9;
    const stride = isEarly ? 12 : 15;
    if (map.length < 786) throw new Error('Mapa .nsmp truncado');

    const instGain = readMapGainLinear(map, 0);
    const instDetune = readMapDetuneCents(map, 3);
    const zoneCount = map[785];
    if (map.length < 786 + zoneCount * stride) {
      throw new Error('Tabela de zonas .nsmp truncada');
    }

    for (let z = 0; z < zoneCount; z++) {
      const r = map.subarray(786 + z * stride, 786 + (z + 1) * stride);
      const strokeIdByte = r[2];
      const zoneGain = readMapGainLinear(r, 3);
      const topNote = r[9];
      const stk = stkSecs.find((s) => s.payload.length >= 6 && (be32(s.payload, 0) & 0xff) === strokeIdByte);
      if (!stk) continue;
      const rootMidi = stk.payload[5];
      rawZones.push({
        rootMidi,
        highKey: topNote,
        velMin: 0,
        velMax: 127,
        gainLinear: (zoneGain > 0 ? zoneGain : 1) * (instGain > 0 ? instGain : 1),
        detuneCents: instDetune,
        stk,
      });
    }

    // V2 zones tile: sort ascending by highKey to infer lowKey
    rawZones.sort((a, b) => a.highKey - b.highKey);
    for (let z = 0; z < rawZones.length; z++) {
      rawZones[z].lowKey = z === 0 ? 0 : Math.min(127, rawZones[z - 1].highKey + 1);
    }
  } else {
    // Wide V3/V4 (.nsmp3 / .nsmp4)
    const map = mapSec.payload;
    const mapVer = mapSec.version;
    const recordLen = mapVer === 12 ? 11 : 16;
    const gidOffset = mapVer === 12 ? 5 : 8;
    const storesLow = mapVer === 14 || mapVer === 21;

    const strokeLookup = stkSecs.map((s) => ({
      gid: s.payload.length >= 6 ? be32(s.payload, 0) : 0,
      root: s.payload.length >= 6 ? s.payload[5] : 60,
      sec: s,
    }));

    let tableAt = -1;
    const expectedCount = stkSecs.length;

    const verifyTableAt = (candidate: number, recLen: number, gOff: number): boolean => {
      if (candidate < 0 || candidate + expectedCount * recLen > map.length) return false;
      for (let z = 0; z < expectedCount; z++) {
        const off = candidate + z * recLen;
        const root = map[off];
        if (root > 127) return false;
        const gid = be32(map, off + gOff);
        if (!strokeLookup.some((x) => x.gid === gid && x.root === root)) {
          return false;
        }
      }
      return true;
    };

    if (mapVer === 14 && verifyTableAt(775, recordLen, gidOffset)) tableAt = 775;
    else if (mapVer === 21 && verifyTableAt(1318, recordLen, gidOffset)) tableAt = 1318;
    else {
      // V12 or newer/variant V3/V4 map sections: search by expectedCount prefix or matching gid+root run
      for (let tail = 0; tail <= 16; tail++) {
        const candidate = map.length - (expectedCount * recordLen + tail);
        if (candidate >= 1 && map[candidate - 1] === expectedCount && verifyTableAt(candidate, recordLen, gidOffset)) {
          tableAt = candidate;
          break;
        }
      }
      if (tableAt === -1) {
        const gid0 = strokeLookup[0]?.gid;
        const root0 = strokeLookup[0]?.root;
        for (let off = 1; off + expectedCount * recordLen <= map.length; off++) {
          if (map[off] === root0 && be32(map, off + gidOffset) === gid0 && verifyTableAt(off, recordLen, gidOffset)) {
            tableAt = off;
            break;
          }
        }
      }
    }

    if (tableAt < 1 || tableAt + expectedCount * recordLen > map.length) {
      throw new Error('Não foi possível localizar tabela de zonas .nsmp3/.nsmp4');
    }

    const instGain = mapVer >= 21 ? readMapGainLinear(map, 0) : 1;
    const instDetune = mapVer >= 21 ? readMapDetuneCents(map, 3) : 0;

    for (let z = 0; z < expectedCount; z++) {
      const r = map.subarray(tableAt + z * recordLen, tableAt + (z + 1) * recordLen);
      const rootMidi = r[0];
      const topNote = r[1];
      const lowNote = storesLow ? r[2] : undefined;
      const gid = be32(r, gidOffset);
      const velMin = storesLow ? r[14] : 0;
      const velMax = storesLow ? r[15] : 127;
      const entry = strokeLookup.find((x) => x.gid === gid);
      if (!entry) continue;

      rawZones.push({
        rootMidi,
        lowKey: lowNote,
        highKey: topNote,
        velMin,
        velMax,
        gainLinear: instGain > 0 ? instGain : 1,
        detuneCents: instDetune,
        stk: entry.sec,
      });
    }

    if (!storesLow) {
      rawZones.sort((a, b) => a.highKey - b.highKey);
      for (let z = 0; z < rawZones.length; z++) {
        rawZones[z].lowKey = z === 0 ? 0 : Math.min(127, rawZones[z - 1].highKey + 1);
      }
    } else {
      rawZones.sort(
        (a, b) => (a.lowKey ?? 0) - (b.lowKey ?? 0) || a.highKey - b.highKey
      );
    }
  }

  // Decode audio for each zone (cache per stk offset in case multiple zones share one stroke)
  const decodedCache = new Map<
    number,
    ReturnType<typeof decodeNsmpStroke>
  >();
  const decodedZones: NordDecodedZone[] = [];
  let maxChannels: 1 | 2 = 1;

  for (let idx = 0; idx < rawZones.length; idx++) {
    const z = rawZones[idx];
    let audio = decodedCache.get(z.stk.payloadOffsetInBody);
    if (!audio) {
      audio = decodeNsmpStroke(z.stk.payload, z.stk.payloadOffsetInBody, layout, filePeak);
      decodedCache.set(z.stk.payloadOffsetInBody, audio);
    }
    if (audio.channels === 2) maxChannels = 2;

    let finalGain = z.gainLinear;
    if (audio.zoneGainDb !== undefined && Number.isFinite(audio.zoneGainDb)) {
      finalGain *= Math.pow(10, audio.zoneGainDb / 20);
    }

    decodedZones.push({
      name: `${instrumentName || 'Nord Sample'} Z${idx + 1}`,
      rootMidi: z.rootMidi,
      lowKey: z.lowKey ?? 0,
      highKey: z.highKey,
      velMin: z.velMin,
      velMax: z.velMax,
      sampleRate: NORD_SAMPLE_RATE,
      channels: audio.channels,
      pcmLeft: audio.pcmLeft,
      pcmRight: audio.pcmRight,
      loopStartSec: audio.loopStartSec,
      loopEndSec: audio.loopEndSec,
      gainLinear: Math.max(0.01, Math.min(4.0, finalGain)),
      detuneCents: z.detuneCents,
    });
  }

  return {
    meta: {
      kind: 'nsmp',
      versionLabel: layout.toLowerCase(),
      instrumentName: instrumentName || 'Nord Sample',
      subName: subName || undefined,
      channels: maxChannels,
      zoneCount: decodedZones.length,
      strokeCount: stkSecs.length,
    },
    zones: decodedZones,
  };
}

export interface CifraClubFetchResult {
  ok: boolean;
  cifra?: string;
  originalKey?: string;
  targetKey?: string;
  bpm?: number;
  title?: string;
  artist?: string;
  sourceUrl?: string;
  directUrl: string;
  searchUrl: string;
  blocked?: boolean;
  message?: string;
}

const SHARP_NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const FLAT_NOTES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb'] as const;

const NOTE_TO_SEMI: Record<string, number> = {
  C: 0,
  'B#': 0,
  'C#': 1,
  DB: 1,
  D: 2,
  'D#': 3,
  EB: 3,
  E: 4,
  FB: 4,
  'E#': 5,
  F: 5,
  'F#': 6,
  GB: 6,
  G: 7,
  'G#': 8,
  AB: 8,
  A: 9,
  'A#': 10,
  BB: 10,
  B: 11,
  CB: 11,
};

const FLAT_PREFERRED_KEYS = new Set([
  'F',
  'BB',
  'A#',
  'EB',
  'D#',
  'AB',
  'G#',
  'DB',
  'C#',
  'GB',
  'DM',
  'GM',
  'CM',
  'FM',
  'BBM',
]);

export function slugifyCifraClub(text: string): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' e ')
    .replace(/['’`"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function stripSongParentheses(text: string): string {
  return String(text || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildCifraClubCandidateUrls(title: string, artist: string): string[] {
  const cleanTitle = title.trim();
  const cleanArtist = artist.trim();
  const titleNoParens = stripSongParentheses(cleanTitle);
  const artistNoParens = stripSongParentheses(cleanArtist);

  const artistSlugs = Array.from(
    new Set(
      [
        slugifyCifraClub(cleanArtist),
        slugifyCifraClub(artistNoParens),
        cleanArtist
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, ''),
      ].filter(Boolean)
    )
  );

  const titleSlugs = Array.from(
    new Set(
      [
        slugifyCifraClub(cleanTitle),
        slugifyCifraClub(titleNoParens),
        cleanTitle
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, ''),
      ].filter(Boolean)
    )
  );

  const urls: string[] = [];
  for (const a of artistSlugs) {
    for (const t of titleSlugs) {
      urls.push(`https://www.cifraclub.com.br/${a}/${t}/?instrument=keyboard`);
    }
  }
  return Array.from(new Set(urls));
}

export function buildCifraClubDirectUrl(title: string, artist: string, key?: string): string {
  const aSlug = slugifyCifraClub(stripSongParentheses(artist));
  const tSlug = slugifyCifraClub(stripSongParentheses(title));
  const tomHash = key ? `#tom=${encodeURIComponent(normalizeKeyName(key))}` : '';
  if (aSlug && tSlug) {
    return `https://www.cifraclub.com.br/${aSlug}/${tSlug}/?instrument=keyboard${tomHash}`;
  }
  return buildCifraClubSearchUrl(title, artist);
}

export function buildCifraClubSearchUrl(title: string, artist: string): string {
  const query = [title.trim(), artist.trim()].filter(Boolean).join(' ');
  return `https://www.cifraclub.com.br/?q=${encodeURIComponent(query)}&instrument=keyboard`;
}

export function normalizeKeyName(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/♯/g, '#')
    .replace(/♭/g, 'b');
  const m = cleaned.match(/^([A-Ga-g])([#b]?)(m?)/);
  if (!m) return 'C';
  return `${m[1].toUpperCase()}${m[2]}${m[3]}`;
}

export function keyToSemitone(key: string): number | null {
  const norm = normalizeKeyName(key);
  const m = norm.match(/^([A-G][#b]?)/);
  if (!m) return null;
  const lookup = m[1].toUpperCase();
  return lookup in NOTE_TO_SEMI ? NOTE_TO_SEMI[lookup] : null;
}

const CHORD_TOKEN_REGEX =
  /^([A-G])([#b]?)(m(?!aj)|maj|min|dim|aug|sus|add|M|°|\+|[0-9])*(?:[#b+\-0-9()°])*(?:\/([A-G][#b]?))?$/;

export function isValidChordToken(token: string): boolean {
  const trimmed = token.trim().replace(/^[[(]+|[\]),.:;]+$/g, '');
  if (!trimmed) return false;
  if (/-{2,}/.test(trimmed) || trimmed.includes('|')) return false;
  if (!CHORD_TOKEN_REGEX.test(trimmed)) return false;
  return true;
}

function transposeRoot(root: string, semitones: number, preferFlat: boolean): string {
  const semi = NOTE_TO_SEMI[root.toUpperCase()];
  if (semi === undefined) return root;
  const next = ((semi + semitones) % 12 + 12) % 12;
  return preferFlat ? FLAT_NOTES[next] : SHARP_NOTES[next];
}

export function transposeChordToken(token: string, semitones: number, preferFlat: boolean): string {
  const m = token.match(/^([^A-G]*)([A-G][#b]?)(.*?)(\/([A-G][#b]?))?([^A-Za-z0-9#b+()°/]*)$/);
  if (!m) return token;
  const [, lead, root, quality, slashPart, bass, trail] = m;
  const newRoot = transposeRoot(root, semitones, preferFlat);
  const newBass = slashPart && bass ? `/${transposeRoot(bass, semitones, preferFlat)}` : '';
  return `${lead}${newRoot}${quality}${newBass}${trail}`;
}

const LEADING_SECTION_PREFIX_RE =
  /^(?:\[[^\]]+\]\s*|(?:Intro|Solo|Ponte|Refrão|Refrao|Verso|Estrofe|Final|Turnaround|Instrumental|Pré-Refrão|Pre-Refrao)\s*:\s*)+/i;

export function isChordLine(line: string): boolean {
  const stripped = line.replace(/\r/g, '');
  if (!stripped.trim()) return false;

  const trimmed = stripped.trim();
  // Never treat guitar/bass tablature lines (e.g. "E|-8-7-8---|") as chord lines
  if (/^[A-Ga-g][#b]?\s*\|/.test(trimmed) || /\|.*-{2,}/.test(trimmed)) return false;
  if (/^\[[^\]]+\]\s*$/.test(trimmed)) return false;

  const content = trimmed.replace(LEADING_SECTION_PREFIX_RE, '').trim();
  if (!content) return false;

  const tokens = content
    .split(/\s+/)
    .map((t) => t.replace(/\|/g, '').trim())
    .filter(Boolean);
  if (tokens.length === 0) return false;

  let chordCount = 0;
  let nonChordCount = 0;
  for (const tok of tokens) {
    if (isValidChordToken(tok)) {
      chordCount++;
    } else if (/^(x\d+|\(\d+x\)|-|–|—|\/|%)$/i.test(tok)) {
      // Musical repetition/bar symbol allowed alongside chords
    } else {
      nonChordCount++;
    }
  }

  // Strictly avoid mistaking lyric lines like "A tua graça" or "E quando" for chord lines
  if (nonChordCount > 0) return false;
  return chordCount >= 1;
}

function transposeChordLinePreservingSpacing(
  line: string,
  semitones: number,
  preferFlat: boolean
): string {
  // Preserve optional leading [Section] / Intro: prefix without shifting its characters
  const leadMatch = line.match(
    /^(\s*(?:\[[^\]]+\]\s*|(?:Intro|Solo|Ponte|Refrão|Refrao|Verso|Estrofe|Final|Turnaround|Instrumental|Pré-Refrão|Pre-Refrao)\s*:\s*)+)/i
  );
  const prefix = leadMatch ? leadMatch[1] : '';
  const body = prefix ? line.slice(prefix.length) : line;

  // Replace each chord token while compensating width changes in the following spaces so lyrics stay aligned
  let out = '';
  let i = 0;
  let deltaCarry = 0;

  while (i < body.length) {
    if (body[i] === ' ' || body[i] === '\t') {
      let spaceEnd = i;
      while (spaceEnd < body.length && body[spaceEnd] === ' ') spaceEnd++;
      let spaces = spaceEnd - i;
      if (spaces > 0 && deltaCarry !== 0) {
        if (deltaCarry > 0 && spaces > 1) {
          const eat = Math.min(deltaCarry, spaces - 1);
          spaces -= eat;
          deltaCarry -= eat;
        } else if (deltaCarry < 0) {
          spaces += -deltaCarry;
          deltaCarry = 0;
        }
      }
      if (spaceEnd > i) {
        out += ' '.repeat(spaces);
        if (body[spaceEnd] === '\t') {
          out += '\t';
          i = spaceEnd + 1;
        } else {
          i = spaceEnd;
        }
      } else {
        out += body[i];
        i++;
      }
      continue;
    }

    let tokEnd = i;
    while (tokEnd < body.length && body[tokEnd] !== ' ' && body[tokEnd] !== '\t') tokEnd++;
    const tok = body.slice(i, tokEnd);
    const clean = tok.replace(/\|/g, '');
    if (clean && isValidChordToken(clean)) {
      const transposed = transposeChordToken(tok, semitones, preferFlat);
      deltaCarry += transposed.length - tok.length;
      out += transposed;
    } else {
      out += tok;
    }
    i = tokEnd;
  }

  return `${prefix}${out}`;
}

export function transposeCifraBySemitones(
  cifraText: string,
  semitones: number,
  targetKey?: string
): string {
  const normSemi = ((semitones % 12) + 12) % 12;
  if (normSemi === 0) return cifraText;
  const preferFlat = targetKey
    ? FLAT_PREFERRED_KEYS.has(normalizeKeyName(targetKey).toUpperCase())
    : false;

  return cifraText
    .split('\n')
    .map((line) => {
      if (isChordLine(line)) {
        return transposeChordLinePreservingSpacing(line, normSemi, preferFlat);
      }
      // Also support inline [Chord] annotations inside lyrics
      return line.replace(/\[([A-G][#b]?[^\]]*)\]/g, (full, inner) =>
        isValidChordToken(inner) ? `[${transposeChordToken(inner, normSemi, preferFlat)}]` : full
      );
    })
    .join('\n');
}

export function transposeCifraText(cifraText: string, fromKey: string, toKey: string): string {
  const fromSemi = keyToSemitone(fromKey);
  const toSemi = keyToSemitone(toKey);
  if (fromSemi === null || toSemi === null) return cifraText;
  const diff = ((toSemi - fromSemi) % 12 + 12) % 12;
  if (diff === 0) return cifraText;
  return transposeCifraBySemitones(cifraText, diff, toKey);
}

export function detectKeyFromCifra(cifraText: string): string | null {
  const chords: string[] = [];
  for (const line of cifraText.split('\n')) {
    if (!isChordLine(line)) continue;
    const content = line.trim().replace(LEADING_SECTION_PREFIX_RE, '');
    for (const rawTok of content.split(/\s+/)) {
      const tok = rawTok.replace(/^[[(|]+|[\]),.:;|]+$/g, '');
      if (isValidChordToken(tok)) chords.push(tok);
    }
  }
  if (chords.length === 0) return null;
  const first = chords[0];
  const m = first.match(/^([A-G][#b]?)(m(?!aj))?/);
  if (!m) return null;
  return `${m[1]}${m[2] || ''}`;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(parseInt(dec, 10)));
}

function extractBpmFromHtmlOrText(html: string, cifraText: string): number | null {
  const validBpm = (n: number): number | null =>
    Number.isFinite(n) && n >= 40 && n <= 240 ? Math.round(n) : null;

  // 1) Next.js / JSON embedded metronome bpm in Cifra Club HTML (e.g. "bpm":70 or \"bpm\":70)
  const jsonBpmMatches = [...html.matchAll(/\\?"bpm\\?"\s*:\s*(\d{2,3})/gi)];
  for (const m of jsonBpmMatches) {
    const val = validBpm(Number(m[1]));
    if (val) return val;
  }

  // 2) data-bpm / data-tempo HTML attributes
  const attrMatch = html.match(/data-(?:bpm|tempo)="(\d{2,3})"/i);
  if (attrMatch?.[1]) {
    const val = validBpm(Number(attrMatch[1]));
    if (val) return val;
  }

  // 3) Explicit BPM / Andamento / Metronome notes inside cifra text
  const textPatterns = [
    /(?:BPM|Andamento|Tempo)\s*[:=]\s*(\d{2,3})/i,
    /♩\s*=\s*(\d{2,3})/,
    /\b(\d{2,3})\s*bpm\b/i,
  ];
  for (const re of textPatterns) {
    const m = cifraText.match(re) || html.match(re);
    if (m?.[1]) {
      const val = validBpm(Number(m[1]));
      if (val) return val;
    }
  }

  return null;
}

export function parseCifraClubHtml(
  html: string,
  sourceUrl: string
): {
  cifra: string;
  originalKey: string | null;
  bpm: number | null;
  title: string | null;
  artist: string | null;
} | null {
  if (!html || /<title>\s*Access Denied\s*<\/title>/i.test(html)) {
    return null;
  }

  // Cifra Club renders chords + lyrics inside <div class="cifra_cnt ..."><pre>...</pre></div>
  // or modern React DOM <pre data-chord-content="true">...</pre>
  let preContent: string | null = null;
  const modernPreMatch = html.match(/<pre[^>]*data-chord-content="true"[^>]*>([\s\S]*?)<\/pre>/i);
  const cntMatch = html.match(/class="[^"]*cifra_cnt[^"]*"[\s\S]*?<pre[^>]*>([\s\S]*?)<\/pre>/i);
  if (modernPreMatch?.[1]) {
    preContent = modernPreMatch[1];
  } else if (cntMatch?.[1]) {
    preContent = cntMatch[1];
  } else {
    const preMatches = [...html.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/gi)];
    for (const m of preMatches) {
      if (m[1] && m[1].length > (preContent?.length ?? 0)) {
        preContent = m[1];
      }
    }
  }

  if (!preContent) return null;

  // Remove guitar-only tablature blocks (<div class="tabs"> / <span class="tab">) for Teclado (keyboard) view
  const withoutGuitarTabs = preContent
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/<div[^>]*class="[^"]*\btabs\b[^"]*"[^>]*>[\s\S]*?<\/div>/gi, '\n')
    .replace(/<span[^>]*class="[^"]*\btab\b[^"]*"[^>]*>[\s\S]*?<\/span>/gi, '\n');

  const cleanedCifra = decodeHtmlEntities(
    withoutGuitarTabs
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/div>/gi, '\n')
      .replace(/<div[^>]*>/gi, '')
      .replace(/<\/?(?:b|strong|span|u|i|a)[^>]*>/gi, '')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\r\n/g, '\n')
    // Strip any plain-text guitar tablature lines (e.g., "E|-8-7-8---|" or "[Tab - Intro]")
    .replace(/^\[Tab[^\]]*\]\s*$/gim, '')
    .replace(/^[EBGDAE]\s*\|[-0-9hpb/\\~x^|() \t]+$/gm, '')
    // Separate section tags (like "[Primeira Parte]" or "[Refrão]") that share a div right after chords
    .replace(/([^\n])(\[(?:Primeira|Segunda|Terceira|Quarta|Pré-Refrão|Pre-Refrao|Refrão|Refrao|Ponte|Final|Solo|Intro|Parte|Estrofe|Verso|Base|Interlúdio|Interludio)[^\]]*\])/gi, '$1\n\n$2')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!cleanedCifra || cleanedCifra.length < 20) return null;

  let originalKey: string | null = null;
  const chordToneBtn = html.match(/data-anchor="--chord-tone"[^>]*>([^<]+)<\/button>/i);
  const tomBlockMatch = html.match(/id="cifra_tom"[\s\S]*?<a[^>]*>([^<]+)<\/a>/i);
  if (chordToneBtn?.[1]) {
    originalKey = normalizeKeyName(decodeHtmlEntities(chordToneBtn[1]));
  } else if (tomBlockMatch?.[1]) {
    originalKey = normalizeKeyName(decodeHtmlEntities(tomBlockMatch[1]));
  } else {
    const tomSimple = html.match(/Tom:\s*(?:<[^>]+>)*\s*([A-G][#b]?m?)/i);
    if (tomSimple?.[1]) originalKey = normalizeKeyName(tomSimple[1]);
  }
  if (!originalKey) {
    originalKey = detectKeyFromCifra(cleanedCifra);
  }

  const bpm = extractBpmFromHtmlOrText(html, cleanedCifra);

  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const h2Matches = [...html.matchAll(/<h2([^>]*)>([\s\S]*?)<\/h2>/gi)];
  const artistH2 = h2Matches.find((m) => !/u-srOnly/i.test(m[1] || ''));

  const stripSrAndTags = (raw: string) =>
    decodeHtmlEntities(
      raw
        .replace(/<span[^>]*class="[^"]*u-srOnly[^"]*"[^>]*>[\s\S]*?<\/span>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<[^>]+>/g, '')
    )
      .replace(/\s+/g, ' ')
      .trim();

  const title = h1Match?.[1] ? stripSrAndTags(h1Match[1]) : null;
  const artist = artistH2?.[2] ? stripSrAndTags(artistH2[2]) : null;

  if (!sourceUrl && !title) return null;
  return {
    cifra: cleanedCifra,
    originalKey,
    bpm,
    title,
    artist,
  };
}

export function parseCifrasComBrHtml(
  html: string,
  sourceUrl: string
): {
  cifra: string;
  originalKey: string | null;
  bpm: number | null;
  title: string | null;
  artist: string | null;
} | null {
  if (!html) return null;
  const preMatch = html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
  if (!preMatch?.[1]) return null;

  const cleaned = decodeHtmlEntities(
    preMatch[1]
      .replace(/<div[^>]*class=['"][^'"]*tabs[^'"]*['"][^>]*>[\s\S]*?<\/div>/gi, '\n')
      .replace(/<button[^>]*>[\s\S]*?<\/button>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/div>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/^\[Tab[^\]]*\]\s*$/gim, '')
    .replace(/^[EBGDAE]\s*\|[-0-9hpb/\\~x^|() \t]+$/gm, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!cleaned || cleaned.length < 20) return null;

  const keyMatch =
    html.match(/data-tom="([A-G][#b]?m?)"/i) ||
    html.match(/Tom:\s*(?:<[^>]+>)*\s*([A-G][#b]?m?)/i);
  const originalKey = keyMatch?.[1]
    ? normalizeKeyName(keyMatch[1])
    : detectKeyFromCifra(cleaned);

  const bpm = extractBpmFromHtmlOrText(html, cleaned);

  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const h2 = html.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
  const strip = (s: string) =>
    decodeHtmlEntities(s.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

  if (!sourceUrl && !h1?.[1]) return null;
  return {
    cifra: cleaned,
    originalKey,
    bpm,
    title: h1?.[1] ? strip(h1[1]) : null,
    artist: h2?.[1] ? strip(h2[1]) : null,
  };
}

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCifraClubCandidateUrls,
  buildCifraClubDirectUrl,
  buildCifraClubSearchUrl,
  detectKeyFromCifra,
  normalizeKeyName,
  parseCifraClubHtml,
  parseCifrasComBrHtml,
  slugifyCifraClub,
  stripSongParentheses,
  transposeCifraText,
} from './src/utils/cifraClub.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
  Referer: 'https://www.cifraclub.com.br/',
};

async function fetchWithTimeout(
  url: string,
  timeoutMs = 7000,
  extraHeaders?: Record<string, string>
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: extraHeaders ? { ...BROWSER_HEADERS, ...extraHeaders } : BROWSER_HEADERS,
      redirect: 'follow',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchViaJinaProxy(
  targetUrl: string,
  format: 'html' | 'markdown' = 'html',
  timeoutMs = 9500
): Promise<string | null> {
  try {
    const resp = await fetchWithTimeout(`https://r.jina.ai/${targetUrl}`, timeoutMs, {
      'X-Return-Format': format,
      Accept: format === 'html' ? 'text/html,application/xhtml+xml,*/*' : 'text/plain,text/markdown,*/*',
    });
    if (!resp.ok) return null;
    const text = await resp.text();
    if (!text || /<title>\s*Access Denied\s*<\/title>/i.test(text)) return null;
    return text;
  } catch {
    return null;
  }
}

function normalizeWords(raw: string): string[] {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

function ensureKeyboardCifraClubUrl(url: string): string {
  if (!/cifraclub\.com\.br/i.test(url)) return url;
  const clean = url.split('#')[0];
  if (/[?&]instrument=/i.test(clean)) {
    return clean.replace(/([?&]instrument=)[^&]*/i, '$1keyboard');
  }
  const hasQuery = clean.includes('?');
  const withSlash = !hasQuery && !clean.endsWith('/') ? `${clean}/` : clean;
  return `${withSlash}${hasQuery ? '&' : '?'}instrument=keyboard`;
}

async function discoverArtistRepertoireUrls(title: string, artist: string): Promise<string[]> {
  if (!artist.trim()) return [];
  const artistSlugs = Array.from(
    new Set([slugifyCifraClub(artist), slugifyCifraClub(stripSongParentheses(artist))].filter(Boolean))
  );
  const targetTokens = new Set([
    ...normalizeWords(stripSongParentheses(title)),
    ...normalizeWords(title),
  ]);
  if (targetTokens.size === 0) return [];

  for (const aSlug of artistSlugs) {
    const md = await fetchViaJinaProxy(`https://www.cifraclub.com.br/${aSlug}/`, 'markdown', 8500);
    if (!md) continue;

    const urlRe = new RegExp(
      `https?://(?:www\\.)?cifraclub\\.com\\.br/${aSlug}/([a-z0-9-]+)/?`,
      'gi'
    );
    const scored = new Map<string, number>();
    let match: RegExpExecArray | null;
    while ((match = urlRe.exec(md)) !== null) {
      const songSlug = match[1];
      if (!songSlug || /^(?:fotos|videos|discografia|letras|noticias|musicas|agenda)$/i.test(songSlug)) {
        continue;
      }
      const slugWords = songSlug.split('-').filter(Boolean);
      let hits = 0;
      for (const w of slugWords) {
        if (targetTokens.has(w)) hits++;
      }
      if (hits === 0) continue;
      // Reward higher word overlap and closer length to title
      const score = hits * 10 - Math.abs(slugWords.length - targetTokens.size);
      const cleanUrl = `https://www.cifraclub.com.br/${aSlug}/${songSlug}/?instrument=keyboard`;
      const prev = scored.get(cleanUrl);
      if (prev === undefined || score > prev) {
        scored.set(cleanUrl, score);
      }
    }

    if (scored.size > 0) {
      return [...scored.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([u]) => u);
    }
  }
  return [];
}

async function discoverCifraClubUrls(title: string, artist: string): Promise<string[]> {
  const discovered: string[] = [];
  const query = `site:cifraclub.com.br ${title} ${artist}`.trim();
  try {
    const res = await fetchWithTimeout(
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
      5500
    );
    if (res.ok) {
      const html = await res.text();
      const matches = html.match(/https?:\/\/(?:www\.)?cifraclub\.com\.br\/[a-z0-9-]+\/[a-z0-9-]+\/?/gi);
      if (matches) {
        for (const rawUrl of matches) {
          const clean = ensureKeyboardCifraClubUrl(rawUrl.replace(/^http:/i, 'https:'));
          if (!/\/(?:musicas|estilos|artistas|videoaulas|enviar|cifra-club)\//i.test(clean)) {
            discovered.push(clean);
          }
        }
      }
    }
  } catch {
    // ignore search discovery network failures
  }
  return Array.from(new Set(discovered)).slice(0, 4);
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT || 3000);

  app.use(express.json({ limit: '256kb' }));

  app.post('/api/cifraclub', async (req, res) => {
    const body = (req.body || {}) as { title?: string; artist?: string; key?: string };
    const title = String(body.title || '').trim();
    const artist = String(body.artist || '').trim();
    const targetKey = normalizeKeyName(String(body.key || 'C'));

    if (!title) {
      res.status(400).json({
        ok: false,
        directUrl: buildCifraClubDirectUrl('', artist, targetKey),
        searchUrl: buildCifraClubSearchUrl('', artist),
        message: 'Informe o nome da música para buscar no Cifra Club.',
      });
      return;
    }

    const directUrl = buildCifraClubDirectUrl(title, artist, targetKey);
    const searchUrl = buildCifraClubSearchUrl(title, artist);
    const directCandidates = buildCifraClubCandidateUrls(title, artist).map(ensureKeyboardCifraClubUrl);

    let directBlockedInCloud = false;

    const tryFetchAndParseCifraClub = async (rawUrl: string) => {
      const url = ensureKeyboardCifraClubUrl(rawUrl);
      let html: string | null = null;

      if (!directBlockedInCloud) {
        try {
          const resp = await fetchWithTimeout(url, 4500);
          if (resp.status === 403) {
            directBlockedInCloud = true;
          } else if (resp.ok) {
            const raw = await resp.text();
            if (/<title>\s*Access Denied\s*<\/title>/i.test(raw)) {
              directBlockedInCloud = true;
            } else {
              html = raw;
            }
          }
        } catch {
          // Try proxy contour below
        }
      }

      if (!html) {
        html = await fetchViaJinaProxy(url, 'html', 9500);
      }

      if (!html) return null;
      return parseCifraClubHtml(html, url);
    };

    const respondSuccess = (
      parsed: {
        cifra: string;
        originalKey: string | null;
        bpm?: number | null;
        title: string | null;
        artist: string | null;
      },
      url: string
    ) => {
      const origKey = parsed.originalKey || detectKeyFromCifra(parsed.cifra) || targetKey;
      const finalCifra = transposeCifraText(parsed.cifra, origKey, targetKey);
      const finalUrl = url.includes('cifraclub.com.br')
        ? `${ensureKeyboardCifraClubUrl(url)}#tom=${encodeURIComponent(targetKey)}`
        : directUrl;

      res.json({
        ok: true,
        cifra: finalCifra,
        originalKey: origKey,
        targetKey,
        bpm: parsed.bpm ?? undefined,
        title: parsed.title || title,
        artist: parsed.artist || artist,
        sourceUrl: finalUrl,
        directUrl: finalUrl,
        searchUrl,
      });
    };

    // 1) Try exact candidate slugs on Cifra Club (direct on local IPs, proxy contour on cloud IPs)
    for (const url of directCandidates.slice(0, 4)) {
      const parsed = await tryFetchAndParseCifraClub(url);
      if (parsed) {
        respondSuccess(parsed, url);
        return;
      }
    }

    // 2) Fuzzy-match artist catalog on Cifra Club via Jina markdown + DuckDuckGo search discovery
    const [repertoireMatches, ddgMatches] = await Promise.all([
      discoverArtistRepertoireUrls(title, artist),
      discoverCifraClubUrls(title, artist),
    ]);
    const triedSet = new Set(directCandidates.slice(0, 4));
    const secondaryCifraClubUrls = [...repertoireMatches, ...ddgMatches].filter((u) => !triedSet.has(u));

    for (const url of secondaryCifraClubUrls.slice(0, 4)) {
      const parsed = await tryFetchAndParseCifraClub(url);
      if (parsed) {
        respondSuccess(parsed, url);
        return;
      }
    }

    // 3) Backup chord source (Cifras.com.br) when Cifra Club fails or has alternate catalog slug
    const aSlug = slugifyCifraClub(stripSongParentheses(artist));
    const tSlug = slugifyCifraClub(stripSongParentheses(title));
    if (aSlug && tSlug) {
      const backupUrl = `https://www.cifras.com.br/cifra/${aSlug}/${tSlug}`;
      try {
        const resp = await fetchWithTimeout(backupUrl, 6000);
        if (resp.ok) {
          const html = await resp.text();
          const parsedBackup = parseCifrasComBrHtml(html, backupUrl);
          if (parsedBackup) {
            respondSuccess(parsedBackup, backupUrl);
            return;
          }
        }
      } catch {
        // ignore backup failure
      }
    }

    res.json({
      ok: false,
      blocked: directBlockedInCloud,
      directUrl,
      searchUrl,
      message:
        'Não foi possível localizar essa versão automaticamente. Confira o nome da música/autor ou abra pelo link direto.',
    });
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Workestra Stage Pianos server listening on http://0.0.0.0:${port}`);
  });
}

void startServer();

import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Edit3,
  ExternalLink,
  Eye,
  ListMusic,
  Loader2,
  Maximize2,
  Music2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { nativeAudioBridge } from '../../audio/NativeAudioBridge';
import { MidiLearnTag, useMidiMapping } from '../../context/MidiMappingContext';
import { ProgramPresetSnapshot, SongPageItem } from '../../types/workstation';
import {
  CifraClubFetchResult,
  buildCifraClubCandidateUrls,
  buildCifraClubDirectUrl,
  buildCifraClubSearchUrl,
  detectKeyFromCifra,
  isChordLine,
  normalizeKeyName,
  parseCifraClubHtml,
  parseCifrasComBrHtml,
  slugifyCifraClub,
  stripSongParentheses,
  transposeCifraBySemitones,
  transposeCifraText,
} from '../../utils/cifraClub';

const KEYS: Array<{ value: string; label: string }> = [
  { value: 'C', label: 'C' },
  { value: 'C#', label: 'C# / Db' },
  { value: 'D', label: 'D' },
  { value: 'D#', label: 'D# / Eb' },
  { value: 'E', label: 'E' },
  { value: 'F', label: 'F' },
  { value: 'F#', label: 'F# / Gb' },
  { value: 'G', label: 'G' },
  { value: 'G#', label: 'G# / Ab' },
  { value: 'A', label: 'A' },
  { value: 'A#', label: 'A# / Bb' },
  { value: 'B', label: 'B' },
];

interface DesktopCifraBridge {
  fetchCifraClub?: (req: {
    title: string;
    artist: string;
    key: string;
  }) => Promise<CifraClubFetchResult>;
}

const TAURI_CIFRA_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
  Referer: 'https://www.cifraclub.com.br/',
};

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

async function fetchCifraClubViaTauri(
  title: string,
  artist: string,
  targetKey: string
): Promise<CifraClubFetchResult> {
  const directUrl = buildCifraClubDirectUrl(title, artist, targetKey);
  const searchUrl = buildCifraClubSearchUrl(title, artist);
  const candidateUrls = artist ? buildCifraClubCandidateUrls(title, artist) : [];
  let blockedByCloudflare = false;

  const fetchTauriText = async (url: string, headers: Record<string, string>) => {
    const res = await nativeAudioBridge.fetchTextViaTauri(url, headers);
    if (!res) return null;
    if (res.status === 403 || /Access Denied|Just a moment|cf-browser-verification/i.test(res.body)) {
      blockedByCloudflare = true;
    }
    return res.ok ? res.body : null;
  };

  const tryParseUrl = async (
    url: string,
    site: 'cifraclub' | 'cifras'
  ): Promise<CifraClubFetchResult | null> => {
    const html = await fetchTauriText(url, TAURI_CIFRA_HEADERS);
    if (html) {
      const parsed =
        site === 'cifraclub' ? parseCifraClubHtml(html, url) : parseCifrasComBrHtml(html, url);
      if (parsed) {
        const orig = parsed.originalKey || normalizeKeyName(targetKey);
        const transposed =
          targetKey && orig !== normalizeKeyName(targetKey)
            ? transposeCifraText(parsed.cifra, orig, targetKey)
            : parsed.cifra;
        return {
          ok: true,
          cifra: transposed,
          originalKey: orig,
          targetKey: normalizeKeyName(targetKey),
          bpm: parsed.bpm ?? undefined,
          title: parsed.title ?? undefined,
          artist: parsed.artist ?? undefined,
          sourceUrl: url,
          directUrl,
          searchUrl,
        };
      }
    }

    if (site === 'cifraclub') {
      const jinaHtml = await fetchTauriText(`https://r.jina.ai/${url}`, {
        ...TAURI_CIFRA_HEADERS,
        'X-Return-Format': 'html',
        Accept: 'text/html,application/xhtml+xml,*/*',
      });
      if (jinaHtml && !/<title>\s*Access Denied\s*<\/title>/i.test(jinaHtml)) {
        const parsed = parseCifraClubHtml(jinaHtml, url);
        if (parsed) {
          const orig = parsed.originalKey || normalizeKeyName(targetKey);
          const transposed =
            targetKey && orig !== normalizeKeyName(targetKey)
              ? transposeCifraText(parsed.cifra, orig, targetKey)
              : parsed.cifra;
          return {
            ok: true,
            cifra: transposed,
            originalKey: orig,
            targetKey: normalizeKeyName(targetKey),
            bpm: parsed.bpm ?? undefined,
            title: parsed.title ?? undefined,
            artist: parsed.artist ?? undefined,
            sourceUrl: url,
            directUrl,
            searchUrl,
          };
        }
      }
    }

    return null;
  };

  for (const url of candidateUrls) {
    const hit = await tryParseUrl(url, 'cifraclub');
    if (hit) return hit;
  }

  // Fallback: DuckDuckGo discovery for Cifra Club and Cifras.com.br
  const ddgHtml = await fetchTauriText(
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(
      `site:cifraclub.com.br ${stripSongParentheses(title)} ${stripSongParentheses(artist)}`.trim()
    )}`,
    TAURI_CIFRA_HEADERS
  );
  if (ddgHtml) {
    const matches = ddgHtml.match(/https?:\/\/(?:www\.)?cifraclub\.com\.br\/[a-z0-9-]+\/[a-z0-9-]+\/?/gi) || [];
    const seen = new Set(candidateUrls);
    for (const raw of matches) {
      const clean = ensureKeyboardCifraClubUrl(raw.replace(/^http:/i, 'https:'));
      if (seen.has(clean) || /\/(?:musicas|estilos|artistas|videoaulas|enviar|cifra-club)\//i.test(clean)) {
        continue;
      }
      seen.add(clean);
      const hit = await tryParseUrl(clean, 'cifraclub');
      if (hit) return hit;
    }
  }

  // Secondary fallback: Cifras.com.br
  if (artist) {
    const aSlug = slugifyCifraClub(stripSongParentheses(artist));
    const tSlug = slugifyCifraClub(stripSongParentheses(title));
    if (aSlug && tSlug) {
      const hit = await tryParseUrl(`https://www.cifras.com.br/cifra/${aSlug}/${tSlug}`, 'cifras');
      if (hit) return hit;
    }
  }

  return {
    ok: false,
    blocked: blockedByCloudflare,
    directUrl,
    searchUrl,
    message: blockedByCloudflare
      ? 'O Cifra Club bloqueou o acesso automatizado. Use o botão "Abrir Cifra Club" para abrir e copiar.'
      : 'Não encontramos essa música automaticamente. Clique em "Abrir Cifra Club" para localizar manualmente.',
  };
}

interface SongSetlistModalProps {
  isOpen: boolean;
  startInStageMode?: boolean;
  songs: SongPageItem[];
  activeSongId: string;
  presets: ProgramPresetSnapshot[];
  onSelectSong: (song: SongPageItem) => void;
  onStepSong: (dir: -1 | 1) => void;
  onAddSong: () => void;
  onUpdateSong: (id: string, patch: Partial<SongPageItem>) => void;
  onMoveSong: (id: string, dir: -1 | 1) => void;
  onDeleteSong: (id: string) => void;
  onClose: () => void;
}

const STAGE_SCROLL_PREFS_KEY = 'workestra_stage_scroll_prefs_v1';

function loadStageScrollPrefs(): {
  stageFontSizePx: number;
  autoScrollSpeed: number;
  syncScrollToBpm: boolean;
  bpmScrollFactor: number;
} {
  try {
    const raw = localStorage.getItem(STAGE_SCROLL_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<{
        stageFontSizePx: number;
        autoScrollSpeed: number;
        syncScrollToBpm: boolean;
        bpmScrollFactor: number;
      }>;
      return {
        stageFontSizePx:
          typeof parsed.stageFontSizePx === 'number'
            ? Math.max(14, Math.min(34, parsed.stageFontSizePx))
            : 14,
        autoScrollSpeed:
          typeof parsed.autoScrollSpeed === 'number'
            ? Math.max(8, Math.min(120, parsed.autoScrollSpeed))
            : 28,
        syncScrollToBpm:
          typeof parsed.syncScrollToBpm === 'boolean' ? parsed.syncScrollToBpm : true,
        bpmScrollFactor:
          typeof parsed.bpmScrollFactor === 'number'
            ? Math.max(0.3, Math.min(2.5, Number(parsed.bpmScrollFactor.toFixed(1))))
            : 1.0,
      };
    }
  } catch {
    // ignore
  }
  return {
    stageFontSizePx: 14,
    autoScrollSpeed: 28,
    syncScrollToBpm: true,
    bpmScrollFactor: 1.0,
  };
}

export const SongSetlistModal: React.FC<SongSetlistModalProps> = ({
  isOpen,
  startInStageMode = false,
  songs,
  activeSongId,
  presets,
  onSelectSong,
  onStepSong,
  onAddSong,
  onUpdateSong,
  onMoveSong,
  onDeleteSong,
  onClose,
}) => {
  const initialScrollPrefs = React.useMemo(() => loadStageScrollPrefs(), []);
  const [editMode, setEditMode] = useState(false);
  const [stagePopupOpen, setStagePopupOpen] = useState(() => Boolean(isOpen && startInStageMode));
  const [fontSizePx, setFontSizePx] = useState(12);
  const [stageFontSizePx, setStageFontSizePx] = useState(initialScrollPrefs.stageFontSizePx);
  const [autoScrollOn, setAutoScrollOn] = useState(false);
  const [autoScrollSpeed, setAutoScrollSpeed] = useState(initialScrollPrefs.autoScrollSpeed); // px per second
  const [syncScrollToBpm, setSyncScrollToBpm] = useState(initialScrollPrefs.syncScrollToBpm);
  const [bpmScrollFactor, setBpmScrollFactor] = useState(initialScrollPrefs.bpmScrollFactor);
  const stageScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollCarryRef = useRef(0);
  const [searchingCifra, setSearchingCifra] = useState(false);
  const [searchNotice, setSearchNotice] = useState<{
    type: 'success' | 'warn' | 'error';
    text: string;
    directUrl?: string;
    searchUrl?: string;
  } | null>(null);

  const midiCtx = useMidiMapping();

  useEffect(() => {
    setSearchNotice(null);
    setAutoScrollOn(false);
    scrollCarryRef.current = 0;
    if (stageScrollRef.current) {
      stageScrollRef.current.scrollTop = 0;
    }
  }, [activeSongId]);

  useEffect(() => {
    if (!isOpen) {
      setStagePopupOpen(false);
      setAutoScrollOn(false);
    } else if (startInStageMode) {
      setEditMode(false);
      setStagePopupOpen(true);
    }
  }, [isOpen, startInStageMode]);

  useEffect(() => {
    if (!stagePopupOpen) {
      setAutoScrollOn(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setStagePopupOpen(false);
        if (startInStageMode) {
          onClose();
        }
      } else if (
        e.key === ' ' &&
        !['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes((e.target as HTMLElement)?.tagName || '')
      ) {
        e.preventDefault();
        setAutoScrollOn((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [stagePopupOpen, startInStageMode, onClose]);

  const activeIndex = Math.max(
    0,
    songs.findIndex((s) => s.id === activeSongId)
  );
  const activeSong = songs[activeIndex] || songs[0] || null;
  const activeSongBpm = Math.max(40, Math.min(240, Number(activeSong?.bpm) || 120));
  const bpmDerivedScrollSpeed = Math.max(
    4,
    Math.min(
      140,
      Number(((activeSongBpm / 100) * 24 * (stageFontSizePx / 16) * bpmScrollFactor).toFixed(1))
    )
  );
  const effectiveScrollSpeed = syncScrollToBpm ? bpmDerivedScrollSpeed : autoScrollSpeed;

  useEffect(() => {
    try {
      localStorage.setItem(
        STAGE_SCROLL_PREFS_KEY,
        JSON.stringify({
          stageFontSizePx,
          autoScrollSpeed,
          syncScrollToBpm,
          bpmScrollFactor,
        })
      );
    } catch {
      // ignore
    }
  }, [stageFontSizePx, autoScrollSpeed, syncScrollToBpm, bpmScrollFactor]);

  useEffect(() => {
    if (!stagePopupOpen || !autoScrollOn) return;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      const el = stageScrollRef.current;
      if (el) {
        const maxScroll = el.scrollHeight - el.clientHeight;
        if (maxScroll <= 0 || el.scrollTop >= maxScroll - 1) {
          setAutoScrollOn(false);
          return;
        }
        scrollCarryRef.current += effectiveScrollSpeed * dt;
        const wholePx = Math.floor(scrollCarryRef.current);
        if (wholePx >= 1) {
          el.scrollTop = Math.min(maxScroll, el.scrollTop + wholePx);
          scrollCarryRef.current -= wholePx;
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [stagePopupOpen, autoScrollOn, effectiveScrollSpeed]);

  if (!isOpen) return null;

  const prevControlId = 'setlist:prev';
  const nextControlId = 'setlist:next';
  const prevMapping = midiCtx.mappings[prevControlId];
  const nextMapping = midiCtx.mappings[nextControlId];
  const prevArmed = midiCtx.armedControl?.controlId === prevControlId;
  const nextArmed = midiCtx.armedControl?.controlId === nextControlId;
  const learnActive = midiCtx.midiLearnActive;

  const handleArmSetlistStep = (controlId: string, label: string, fromContextMenu = false) => {
    if (fromContextMenu) midiCtx.setMidiLearnActive(true);
    midiCtx.armControl({
      controlId,
      label,
      kind: 'trigger',
      min: 0,
      max: 1,
      step: 1,
    });
  };

  const handleKeyChange = (newKey: string) => {
    if (!activeSong) return;
    const prevKey = activeSong.key || 'C';
    const patch: Partial<SongPageItem> = { key: newKey };
    if (activeSong.cifra?.trim() && prevKey !== newKey) {
      const transposed = transposeCifraText(activeSong.cifra, prevKey, newKey);
      if (transposed !== activeSong.cifra) {
        patch.cifra = transposed;
      }
    }
    onUpdateSong(activeSong.id, patch);
  };

  const handleTransposeSemitone = (delta: -1 | 1) => {
    if (!activeSong) return;
    const idx = KEYS.findIndex((k) => k.value === activeSong.key);
    const curIdx = idx >= 0 ? idx : 0;
    const nextKey = KEYS[(curIdx + delta + KEYS.length) % KEYS.length].value;
    const patch: Partial<SongPageItem> = { key: nextKey };
    if (activeSong.cifra?.trim()) {
      patch.cifra = transposeCifraBySemitones(activeSong.cifra, delta, nextKey);
    }
    onUpdateSong(activeSong.id, patch);
  };

  const handleMatchCifraToSelectedKey = () => {
    if (!activeSong || !activeSong.cifra?.trim()) return;
    const detected = detectKeyFromCifra(activeSong.cifra);
    if (!detected) {
      setSearchNotice({
        type: 'warn',
        text: 'Nenhum acorde reconhecido nesta cifra para transpor.',
      });
      return;
    }
    const transposed = transposeCifraText(activeSong.cifra, detected, activeSong.key);
    onUpdateSong(activeSong.id, { cifra: transposed });
    setSearchNotice({
      type: 'success',
      text: `Cifra ajustada de ${detected} para o tom selecionado (${activeSong.key}).`,
    });
  };

  const handleSearchCifraClub = async () => {
    if (!activeSong || searchingCifra) return;
    const title = activeSong.title.trim();
    const artist = (activeSong.artist || '').trim();
    const key = activeSong.key || 'C';

    if (!title) {
      setSearchNotice({
        type: 'warn',
        text: 'Digite o nome da música antes de buscar no Cifra Club.',
      });
      return;
    }

    setSearchingCifra(true);
    setSearchNotice(null);
    const fallbackDirect = buildCifraClubDirectUrl(title, artist, key);
    const fallbackSearch = buildCifraClubSearchUrl(title, artist);

    try {
      const desktopApi = (window as unknown as { workestraDesktop?: DesktopCifraBridge })
        .workestraDesktop;
      let result: CifraClubFetchResult;

      if (desktopApi?.fetchCifraClub) {
        result = await desktopApi.fetchCifraClub({ title, artist, key });
      } else if (nativeAudioBridge.isTauriRuntime()) {
        result = await fetchCifraClubViaTauri(title, artist, key);
      } else {
        const resp = await fetch('/api/cifraclub', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, artist, key }),
        });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        result = (await resp.json()) as CifraClubFetchResult;
      }

      if (result.ok && result.cifra) {
        const patch: Partial<SongPageItem> = { cifra: result.cifra };
        if (typeof result.bpm === 'number' && result.bpm >= 40 && result.bpm <= 240) {
          patch.bpm = result.bpm;
        }
        if (result.title && !activeSong.title.trim()) patch.title = result.title;
        if (result.artist && !(activeSong.artist || '').trim()) patch.artist = result.artist;
        onUpdateSong(activeSong.id, patch);
        setEditMode(false);
        const origLabel = result.originalKey || key;
        const bpmSuffix = patch.bpm ? ` · ${patch.bpm} BPM` : '';
        setSearchNotice({
          type: 'success',
          text:
            origLabel !== key
              ? `Cifra de Teclado carregada do Cifra Club (original ${origLabel} → transposta para ${key}${bpmSuffix}).`
              : `Cifra de Teclado carregada do Cifra Club no tom ${key}${bpmSuffix}.`,
          directUrl: result.sourceUrl || result.directUrl || fallbackDirect,
          searchUrl: result.searchUrl || fallbackSearch,
        });
        setTimeout(() => {
          setSearchNotice((curr) => (curr?.type === 'success' ? null : curr));
        }, 3000);
      } else {
        setSearchNotice({
          type: 'warn',
          text:
            result.message ||
            'Não foi possível baixar automaticamente. Use o link direto para abrir no Cifra Club.',
          directUrl: result.directUrl || fallbackDirect,
          searchUrl: result.searchUrl || fallbackSearch,
        });
      }
    } catch {
      setSearchNotice({
        type: 'error',
        text: 'Falha ao consultar o servidor de busca. Abra o Cifra Club diretamente pelo link abaixo:',
        directUrl: fallbackDirect,
        searchUrl: fallbackSearch,
      });
    } finally {
      setSearchingCifra(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-3 sm:p-4">
      {!(startInStageMode && stagePopupOpen) && (
      <div className="w-full max-w-5xl rounded-xl border border-slate-700 bg-[#161b23] shadow-2xl overflow-hidden flex flex-col h-[86vh]">
        {/* Header */}
        <div className="stage-red-chassis px-4 py-3 flex items-center justify-between border-b border-black shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <ListMusic className="w-5 h-5 text-white shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display font-bold text-base text-white leading-none truncate">
                Setlist & Cifras de Palco (Song Pages)
              </h2>
              <p className="text-xs text-white/80 mt-0.5 truncate">
                Troque músicas com SST contínuo, busca no Cifra Club, sincronia de Tom no Pad e BPM
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div
              className="relative"
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleArmSetlistStep(prevControlId, 'SETLIST · Música Anterior', true);
              }}
            >
              <MidiLearnTag mapping={prevMapping} isArmed={prevArmed} isLearnMode={learnActive} />
              <button
                type="button"
                onClick={(e) => {
                  if (learnActive) {
                    e.preventDefault();
                    e.stopPropagation();
                    handleArmSetlistStep(prevControlId, 'SETLIST · Música Anterior');
                    return;
                  }
                  onStepSong(-1);
                }}
                disabled={!learnActive && songs.length <= 1}
                className={`flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-black/35 hover:bg-black/55 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer ${
                  prevArmed
                    ? 'ring-2 ring-amber-400 animate-pulse'
                    : learnActive && prevMapping
                    ? 'ring-2 ring-sky-400'
                    : ''
                }`}
                title="Música anterior do Setlist (Botão direito p/ MIDI)"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Anterior</span>
              </button>
            </div>
            <div
              className="relative"
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleArmSetlistStep(nextControlId, 'SETLIST · Próxima Música', true);
              }}
            >
              <MidiLearnTag mapping={nextMapping} isArmed={nextArmed} isLearnMode={learnActive} />
              <button
                type="button"
                onClick={(e) => {
                  if (learnActive) {
                    e.preventDefault();
                    e.stopPropagation();
                    handleArmSetlistStep(nextControlId, 'SETLIST · Próxima Música');
                    return;
                  }
                  onStepSong(1);
                }}
                disabled={!learnActive && songs.length <= 1}
                className={`flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-black/35 hover:bg-black/55 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer ${
                  nextArmed
                    ? 'ring-2 ring-amber-400 animate-pulse'
                    : learnActive && nextMapping
                    ? 'ring-2 ring-sky-400'
                    : ''
                }`}
                title="Próxima música do Setlist (Botão direito p/ MIDI)"
              >
                <span>Próxima</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-black/30 hover:bg-black/50 text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[270px_minmax(0,1fr)]">
          {/* Left: Ordered Setlist */}
          <div className="border-b md:border-b-0 md:border-r border-slate-800 bg-[#10141b] flex flex-col min-h-0">
            <div className="px-3 py-2.5 border-b border-slate-800 flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                Repertório ({songs.length})
              </span>
              <button
                type="button"
                onClick={onAddSong}
                className="flex items-center gap-1 px-2 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-semibold cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>Nova</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
              {songs.map((song, idx) => {
                const isSelected = activeSong?.id === song.id;
                const linkedPreset = presets.find((p) => p.id === song.presetId);
                return (
                  <div
                    key={song.id}
                    className={`rounded-lg border p-2 transition-colors ${
                      isSelected
                        ? 'bg-sky-500/15 border-sky-400/70'
                        : 'bg-[#151a23] border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSelectSong(song)}
                        className="flex-1 min-w-0 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 shrink-0">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <span className="text-xs font-semibold text-white truncate">
                            {song.title || 'Sem Título'}
                          </span>
                        </div>
                        {song.artist?.trim() && (
                          <div className="mt-0.5 text-[10px] text-slate-300 truncate pl-7">
                            {song.artist}
                          </div>
                        )}
                        <div className="mt-1 flex items-center gap-2 text-[10px] font-mono text-slate-400">
                          <span className="text-sky-300 font-bold">Tom: {song.key}</span>
                          <span>{song.bpm} BPM</span>
                          {linkedPreset && (
                            <span className="truncate text-emerald-300">
                              {linkedPreset.bank}:{String(linkedPreset.number).padStart(2, '0')}
                            </span>
                          )}
                        </div>
                      </button>

                      <div className="flex flex-col gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onMoveSong(song.id, -1)}
                          disabled={idx === 0}
                          className="p-0.5 rounded text-slate-400 hover:text-white disabled:opacity-25 cursor-pointer"
                          title="Subir na ordem"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onMoveSong(song.id, 1)}
                          disabled={idx === songs.length - 1}
                          className="p-0.5 rounded text-slate-400 hover:text-white disabled:opacity-25 cursor-pointer"
                          title="Descer na ordem"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Active Song Stage Page & Editor */}
          {activeSong ? (
            <div className="flex flex-col min-h-0 bg-[#131820]">
              {/* Song Controls */}
              <div className="p-3 border-b border-slate-800 bg-[#171c25] space-y-2.5 shrink-0">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="flex-1 min-w-[160px]">
                    <label className="block text-[9px] font-mono uppercase text-slate-400 mb-0.5">
                      Música
                    </label>
                    <input
                      type="text"
                      value={activeSong.title}
                      onChange={(e) => onUpdateSong(activeSong.id, { title: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSearchCifraClub();
                      }}
                      className="w-full px-2.5 py-1.5 rounded bg-[#0d1117] border border-slate-700 text-xs font-semibold text-white"
                      placeholder="Ex: Lugar Secreto"
                    />
                  </div>

                  <div className="flex-1 min-w-[150px]">
                    <label className="flex items-center gap-1 text-[9px] font-mono uppercase text-slate-400 mb-0.5">
                      <User className="w-2.5 h-2.5 text-amber-300" />
                      <span>Autor / Artista</span>
                    </label>
                    <input
                      type="text"
                      value={activeSong.artist || ''}
                      onChange={(e) => onUpdateSong(activeSong.id, { artist: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSearchCifraClub();
                      }}
                      className="w-full px-2.5 py-1.5 rounded bg-[#0d1117] border border-slate-700 text-xs font-semibold text-amber-100"
                      placeholder="Ex: Gabriela Rocha"
                    />
                  </div>

                  <div className="w-24">
                    <label className="block text-[9px] font-mono uppercase text-slate-400 mb-0.5">
                      Tom
                    </label>
                    <select
                      value={activeSong.key}
                      onChange={(e) => handleKeyChange(e.target.value)}
                      className="w-full px-2 py-1.5 rounded bg-[#0d1117] border border-slate-700 text-xs font-mono font-bold text-amber-300"
                    >
                      {KEYS.map((k) => (
                        <option key={k.value} value={k.value}>
                          {k.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="w-18">
                    <label className="block text-[9px] font-mono uppercase text-slate-400 mb-0.5">
                      BPM
                    </label>
                    <input
                      type="number"
                      min={40}
                      max={240}
                      value={activeSong.bpm}
                      onChange={(e) =>
                        onUpdateSong(activeSong.id, {
                          bpm: Math.max(40, Math.min(240, Number(e.target.value) || 120)),
                        })
                      }
                      className="w-full px-2 py-1.5 rounded bg-[#0d1117] border border-slate-700 text-xs font-mono text-sky-300 tabular-nums"
                    />
                  </div>

                  <div className="w-40">
                    <label className="block text-[9px] font-mono uppercase text-slate-400 mb-0.5">
                      Preset Vinculado
                    </label>
                    <select
                      value={activeSong.presetId}
                      onChange={(e) => onUpdateSong(activeSong.id, { presetId: e.target.value })}
                      className="w-full px-2 py-1.5 rounded bg-[#0d1117] border border-slate-700 text-xs font-mono text-emerald-300"
                    >
                      {presets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.bank}:{String(p.number).padStart(2, '0')} · {p.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleSearchCifraClub()}
                    disabled={searchingCifra}
                    title="Buscar a cifra de Teclado no Cifra Club usando Música, Autor e Tom"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 text-xs font-bold cursor-pointer shrink-0 shadow"
                  >
                    {searchingCifra ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Search className="w-3.5 h-3.5" />
                    )}
                    <span>{searchingCifra ? 'Buscando...' : 'Buscar Cifra Club'}</span>
                  </button>
                </div>

                {searchNotice && (
                  <div
                    className={`rounded-md border px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] ${
                      searchNotice.type === 'success'
                        ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                        : searchNotice.type === 'warn'
                        ? 'bg-amber-950/50 border-amber-500/40 text-amber-200'
                        : 'bg-red-950/50 border-red-500/40 text-red-200'
                    }`}
                  >
                    <span>{searchNotice.text}</span>
                    {(searchNotice.directUrl || searchNotice.searchUrl) && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        {searchNotice.directUrl && (
                          <a
                            href={searchNotice.directUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black/40 hover:bg-black/60 border border-white/15 text-[10px] font-semibold text-amber-200"
                          >
                            <span>Abrir Versão (Tom {activeSong.key})</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        {searchNotice.searchUrl && (
                          <a
                            href={searchNotice.searchUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black/40 hover:bg-black/60 border border-white/15 text-[10px] font-semibold text-sky-200"
                          >
                            <span>Pesquisar</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={activeSong.syncPadKey}
                        onChange={(e) =>
                          onUpdateSong(activeSong.id, { syncPadKey: e.target.checked })
                        }
                        className="accent-sky-400"
                      />
                      <span>Sincronizar Tom no Pad Contínuo</span>
                    </label>
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={activeSong.syncBpm}
                        onChange={(e) =>
                          onUpdateSong(activeSong.id, { syncBpm: e.target.checked })
                        }
                        className="accent-sky-400"
                      />
                      <span>Sincronizar BPM</span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleTransposeSemitone(-1)}
                      className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] font-mono text-amber-300 cursor-pointer"
                      title="Descer 1 semitom (-½)"
                    >
                      -½ Tom
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTransposeSemitone(1)}
                      className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] font-mono text-amber-300 cursor-pointer"
                      title="Subir 1 semitom (+½)"
                    >
                      +½ Tom
                    </button>
                    <button
                      type="button"
                      onClick={handleMatchCifraToSelectedKey}
                      className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] font-mono text-emerald-300 cursor-pointer"
                      title="Detectar o tom da cifra colada e transpor para o Tom selecionado acima"
                    >
                      Ajustar p/ {activeSong.key}
                    </button>
                    <button
                      type="button"
                      onClick={() => setFontSizePx((f) => Math.max(12, f - 2))}
                      className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] font-mono text-slate-200 cursor-pointer"
                      title="Diminuir fonte da cifra"
                    >
                      A-
                    </button>
                    <button
                      type="button"
                      onClick={() => setFontSizePx((f) => Math.min(26, f + 2))}
                      className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] font-mono text-slate-200 cursor-pointer"
                      title="Aumentar fonte da cifra"
                    >
                      A+
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditMode((v) => !v)}
                      className={`flex items-center gap-1 px-2.5 py-1 rounded text-xs font-semibold cursor-pointer ${
                        editMode
                          ? 'bg-sky-600 hover:bg-sky-500 text-white'
                          : 'bg-slate-800 hover:bg-slate-700 text-sky-300'
                      }`}
                    >
                      {editMode ? <Eye className="w-3.5 h-3.5" /> : <Edit3 className="w-3.5 h-3.5" />}
                      <span>{editMode ? 'Concluir Edição' : 'Editar Cifra'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditMode(false);
                        setStagePopupOpen(true);
                      }}
                      title="Abrir cifra em tela ampla (Modo Palco)"
                      className="flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer shadow"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      <span>Modo Palco</span>
                    </button>
                    {songs.length > 1 && (
                      <button
                        type="button"
                        onClick={() => onDeleteSong(activeSong.id)}
                        className="p-1.5 rounded bg-red-950/60 hover:bg-red-800 text-red-200 cursor-pointer"
                        title="Remover música do setlist"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Chord Chart / Stage Lyrics Area */}
              <div className="flex-1 min-h-0 p-4 overflow-y-auto">
                {editMode ? (
                  <textarea
                    value={activeSong.cifra}
                    onChange={(e) => onUpdateSong(activeSong.id, { cifra: e.target.value })}
                    className="w-full h-full min-h-[260px] p-4 rounded-lg bg-[#0b0e14] border border-slate-700 font-mono text-slate-100 leading-relaxed focus:outline-none focus:border-sky-400 resize-none"
                    style={{ fontSize: `${fontSizePx}px` }}
                    placeholder="Cole aqui a cifra, letra, notas de cena ou marcações (Intro, Verso, Refrão, Ponte)..."
                  />
                ) : (
                  <div
                    className="min-h-full p-5 rounded-lg bg-[#0a0d12] border border-slate-800 font-mono whitespace-pre-wrap leading-relaxed select-text"
                    style={{ fontSize: `${fontSizePx}px` }}
                  >
                    {activeSong.cifra?.trim() ? (
                      activeSong.cifra.split('\n').map((line, lineIdx) => {
                        const trimmed = line.trim();
                        const isSection = /^\[[^\]]+\]$/.test(trimmed);
                        const isChords = !isSection && isChordLine(line);
                        return (
                          <div
                            key={lineIdx}
                            className={
                              isSection
                                ? 'text-sky-300 font-bold mt-2'
                                : isChords
                                ? 'text-amber-300 font-bold tracking-wide'
                                : 'text-slate-400 font-normal'
                            }
                          >
                            {line || '\u00A0'}
                          </div>
                        );
                      })
                    ) : (
                      <div className="h-48 flex flex-col items-center justify-center text-slate-500 gap-2 text-xs">
                        <Music2 className="w-6 h-6 text-slate-600" />
                        <span>
                          Nenhuma cifra adicionada. Use <strong>Buscar Cifra Club</strong> ou clique em{' '}
                          <strong>Editar Cifra</strong> para inserir acordes e anotações.
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      )}

      {/* Expanded Full-Stage Cifra Pop-up */}
      {stagePopupOpen && activeSong && (
        <div className="fixed inset-0 z-[70] bg-black/92 flex items-center justify-center p-2 sm:p-4">
          <div className="w-full max-w-[1440px] h-[94vh] rounded-xl border border-slate-700 bg-[#090c11] shadow-2xl overflow-hidden flex flex-col">
            <div className="stage-red-chassis border-b border-black shrink-0">
              {/* Top Title Row with always-visible pinned Close (X) button */}
              <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span className="font-mono text-[11px] font-bold px-1.5 py-0.5 rounded bg-black/40 text-amber-300 shrink-0">
                    {String(activeIndex + 1).padStart(2, '0')} / {String(songs.length).padStart(2, '0')}
                  </span>
                  <div className="min-w-0 flex items-center gap-2 flex-wrap">
                    <h3 className="font-display font-bold text-sm sm:text-base text-white leading-tight truncate">
                      {activeSong.title || 'Sem Título'}
                    </h3>
                    {activeSong.artist?.trim() && (
                      <span className="text-xs text-white/80 font-medium truncate">
                        · {activeSong.artist}
                      </span>
                    )}
                    <span className="px-1.5 py-0.5 rounded bg-black/35 text-amber-300 font-mono text-[11px] font-bold">
                      Tom: {activeSong.key}
                    </span>
                    <span className="text-white/80 font-mono text-[11px]">
                      {activeSong.bpm} BPM
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setStagePopupOpen(false);
                    if (startInStageMode) {
                      onClose();
                    }
                  }}
                  aria-label="Fechar Modo Palco"
                  title="Fechar Modo Palco (ESC)"
                  className="shrink-0 flex items-center gap-1 px-2 py-1.5 rounded-lg bg-black/55 hover:bg-black/80 text-white border border-white/35 cursor-pointer shadow"
                >
                  <X className="w-4 h-4" />
                  <span className="hidden sm:inline text-xs font-bold">Fechar</span>
                </button>
              </div>

              {/* Wrapping Stage Controls Bar (Setlist Nav, Transpose, Auto-Scroll & Speed, Font Size) */}
              <div className="px-3 py-1.5 bg-black/25 border-t border-black/35 flex flex-wrap items-center gap-1.5">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onStepSong(-1)}
                    disabled={songs.length <= 1}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-black/45 hover:bg-black/65 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                    title="Música anterior"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Anterior</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onStepSong(1)}
                    disabled={songs.length <= 1}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-black/45 hover:bg-black/65 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                    title="Próxima música"
                  >
                    <span>Próxima</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleTransposeSemitone(-1)}
                    className="px-2 py-1.5 rounded bg-black/45 hover:bg-black/65 text-xs font-mono font-bold text-amber-300 cursor-pointer"
                    title="Descer 1 semitom"
                  >
                    -½
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTransposeSemitone(1)}
                    className="px-2 py-1.5 rounded bg-black/45 hover:bg-black/65 text-xs font-mono font-bold text-amber-300 cursor-pointer"
                    title="Subir 1 semitom"
                  >
                    +½
                  </button>
                </div>

                {/* Auto-Scroll Controls */}
                <div className="flex flex-wrap items-center gap-1.5 px-2 py-1 rounded-md bg-black/45 border border-white/15">
                  <button
                    type="button"
                    onClick={() => {
                      scrollCarryRef.current = 0;
                      setAutoScrollOn((v) => !v);
                    }}
                    className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-bold cursor-pointer transition-colors ${
                      autoScrollOn
                        ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
                    }`}
                    title="Ligar ou pausar rolagem automática (Espaço)"
                  >
                    {autoScrollOn ? (
                      <Pause className="w-3.5 h-3.5" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    <span>{autoScrollOn ? 'Rolando' : 'Rolagem Auto'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSyncScrollToBpm((v) => !v)}
                    title={
                      syncScrollToBpm
                        ? `Sincronizado ao BPM da música (${activeSongBpm} BPM). Clique para usar velocidade fixa em px/s.`
                        : 'Ativar sincronia automática da rolagem pelo BPM da música'
                    }
                    className={`px-2 py-1 rounded border text-[11px] font-mono font-bold cursor-pointer transition-colors ${
                      syncScrollToBpm
                        ? 'bg-amber-400/20 border-amber-400/75 text-amber-200'
                        : 'bg-black/45 border-white/15 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Sync {activeSongBpm} BPM
                  </button>

                  {syncScrollToBpm ? (
                    <div className="flex items-center gap-1 pl-0.5">
                      <span className="text-[10px] font-mono uppercase text-white/75">
                        Ritmo
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setBpmScrollFactor((f) => Math.max(0.3, Number((f - 0.1).toFixed(1))))
                        }
                        className="w-5 h-5 flex items-center justify-center rounded bg-black/50 hover:bg-black/75 text-xs font-mono text-white cursor-pointer"
                        title="Diminuir multiplicador do BPM"
                      >
                        -
                      </button>
                      <input
                        type="range"
                        min={0.3}
                        max={2.5}
                        step={0.1}
                        value={bpmScrollFactor}
                        onChange={(e) => setBpmScrollFactor(Number(e.target.value))}
                        className="w-20 sm:w-24 accent-amber-400 cursor-pointer"
                        aria-label="Multiplicador da rolagem por BPM"
                        title={`Fator ${bpmScrollFactor.toFixed(1)}x · ${Math.round(effectiveScrollSpeed)} px/s`}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setBpmScrollFactor((f) => Math.min(2.5, Number((f + 0.1).toFixed(1))))
                        }
                        className="w-5 h-5 flex items-center justify-center rounded bg-black/50 hover:bg-black/75 text-xs font-mono text-white cursor-pointer"
                        title="Aumentar multiplicador do BPM"
                      >
                        +
                      </button>
                      <span className="font-mono text-[11px] font-bold text-amber-300 tabular-nums whitespace-nowrap">
                        {bpmScrollFactor.toFixed(1)}x ({Math.round(effectiveScrollSpeed)}px/s)
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 pl-0.5">
                      <span className="text-[10px] font-mono uppercase text-white/75">
                        Vel
                      </span>
                      <button
                        type="button"
                        onClick={() => setAutoScrollSpeed((s) => Math.max(8, s - 6))}
                        className="w-5 h-5 flex items-center justify-center rounded bg-black/50 hover:bg-black/75 text-xs font-mono text-white cursor-pointer"
                        title="Diminuir velocidade de rolagem"
                      >
                        -
                      </button>
                      <input
                        type="range"
                        min={8}
                        max={120}
                        step={2}
                        value={autoScrollSpeed}
                        onChange={(e) => setAutoScrollSpeed(Number(e.target.value))}
                        className="w-20 sm:w-28 accent-emerald-400 cursor-pointer"
                        aria-label="Velocidade da rolagem automática"
                        title={`Velocidade: ${autoScrollSpeed} px/s`}
                      />
                      <button
                        type="button"
                        onClick={() => setAutoScrollSpeed((s) => Math.min(120, s + 6))}
                        className="w-5 h-5 flex items-center justify-center rounded bg-black/50 hover:bg-black/75 text-xs font-mono text-white cursor-pointer"
                        title="Aumentar velocidade de rolagem"
                      >
                        +
                      </button>
                      <span className="font-mono text-[11px] font-bold text-emerald-300 tabular-nums w-11 text-right">
                        {autoScrollSpeed}px/s
                      </span>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setAutoScrollOn(false);
                      scrollCarryRef.current = 0;
                      stageScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="p-1 rounded bg-black/50 hover:bg-black/75 text-white/85 hover:text-white cursor-pointer"
                    title="Voltar ao topo da cifra"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-center gap-1 ml-auto">
                  <button
                    type="button"
                    onClick={() => setStageFontSizePx((f) => Math.max(14, f - 2))}
                    className="px-2 py-1.5 rounded bg-black/45 hover:bg-black/65 text-xs font-mono text-white cursor-pointer"
                    title="Diminuir fonte no Modo Palco"
                  >
                    A-
                  </button>
                  <button
                    type="button"
                    onClick={() => setStageFontSizePx((f) => Math.min(34, f + 2))}
                    className="px-2 py-1.5 rounded bg-black/45 hover:bg-black/65 text-xs font-mono text-white cursor-pointer"
                    title="Aumentar fonte no Modo Palco"
                  >
                    A+
                  </button>
                </div>
              </div>
            </div>

            <div
              ref={stageScrollRef}
              className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-8 pb-28 bg-[#070a0f]"
            >
              {activeSong.cifra?.trim() ? (
                <div
                  className="max-w-5xl mx-auto font-mono whitespace-pre-wrap leading-relaxed select-text"
                  style={{ fontSize: `${stageFontSizePx}px` }}
                >
                  {activeSong.cifra.split('\n').map((line, lineIdx) => {
                    const trimmed = line.trim();
                    const isSection = /^\[[^\]]+\]$/.test(trimmed);
                    const isChords = !isSection && isChordLine(line);
                    return (
                      <div
                        key={lineIdx}
                        className={
                          isSection
                            ? 'text-sky-300 font-bold mt-2'
                            : isChords
                            ? 'text-amber-300 font-bold tracking-wide'
                            : 'text-slate-400 font-normal'
                        }
                      >
                        {line || '\u00A0'}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-slate-500 gap-3 text-sm">
                  <Music2 className="w-8 h-8 text-slate-600" />
                  <span>Nenhuma cifra adicionada para esta música.</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

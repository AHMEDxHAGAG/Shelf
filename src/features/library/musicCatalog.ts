export type MusicSearchField = "all" | "title" | "artist" | "genre";
export type MusicProvider = "openverse" | "wikimedia";

export interface MusicShortcut {
  id: string;
  label: string;
  query: string;
  field: MusicSearchField;
  wikimediaCategories: readonly string[];
  animeHint?: boolean;
}

export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  sourceName: string;
  sourceUrl: string;
  licenseLabel: string;
  licenseUrl: string | null;
  audioUrl: string;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  provider: MusicProvider;
  mimeHint?: string;
}

export type MusicFallbackReason = "rate_limited" | "busy" | "unavailable" | "no_results";

export interface MusicSearchResult {
  tracks: MusicTrack[];
  provider: MusicProvider;
  fallbackReason: MusicFallbackReason | null;
  notice: string | null;
  youtubeMusicUrl: string;
  cached: boolean;
}

export class MusicSearchError extends Error {
  constructor(
    public readonly kind: "rate_limited" | "busy" | "network" | "invalid",
    message: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "MusicSearchError";
  }
}

export const OPENVERSE_AUDIO_ENDPOINT = "https://api.openverse.org/v1/audio/";
export const WIKIMEDIA_API_ENDPOINT = "https://commons.wikimedia.org/w/api.php";
export const YOUTUBE_MUSIC_SEARCH_BASE = "https://music.youtube.com/search";

// Verified HTTPS hosts returned by Openverse (Jamendo / Wikimedia Commons) and Wikimedia Commons API.
// Keep this allowlist narrow; never proxy or fetch arbitrary user-supplied URLs.
export const ALLOWED_AUDIO_HOSTS: ReadonlySet<string> = new Set([
  "prod-1.storage.jamendo.com",
  "upload.wikimedia.org",
]);

export const ALLOWED_THUMB_HOSTS: ReadonlySet<string> = new Set([
  "api.openverse.org",
  "upload.wikimedia.org",
]);

export const MUSIC_SHORTCUTS: readonly MusicShortcut[] = [
  {
    id: "anime",
    label: "Anime",
    query: "anime",
    field: "all",
    wikimediaCategories: ["Category:Soundtracks", "Category:Audio_files_of_music"],
    animeHint: true,
  },
  {
    id: "soundtrack",
    label: "Soundtrack",
    query: "soundtrack",
    field: "genre",
    wikimediaCategories: ["Category:Soundtracks"],
  },
  {
    id: "lofi",
    label: "Lo-fi",
    query: "lo-fi",
    field: "genre",
    wikimediaCategories: ["Category:Audio_files_of_music"],
  },
  {
    id: "piano",
    label: "Piano",
    query: "piano",
    field: "genre",
    wikimediaCategories: [
      "Category:Audio_files_of_piano_music",
      "Category:Audio_files_of_classical_music_for_piano",
    ],
  },
  {
    id: "ambient",
    label: "Ambient",
    query: "ambient",
    field: "genre",
    wikimediaCategories: ["Category:Audio_files_of_music", "Category:Soundtracks"],
  },
  {
    id: "jazz",
    label: "Jazz",
    query: "jazz",
    field: "genre",
    wikimediaCategories: ["Category:Audio_files_of_jazz_music"],
  },
  {
    id: "classical",
    label: "Classical",
    query: "classical",
    field: "genre",
    wikimediaCategories: [
      "Category:Audio_files_of_classical_music_for_piano",
      "Category:Audio_files_of_music",
    ],
  },
];

const CACHE_KEY = "shelf.music.cache.v1";
const OPENVERSE_COOLDOWN_KEY = "shelf.music.openverse.cooldown.v1";
const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 32;
const MAX_QUERY_LENGTH = 120;
const DEFAULT_OPENVERSE_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_OPENVERSE_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const MIN_WIKIMEDIA_DURATION_SECONDS = 8;

const PLAYABLE_AUDIO_MIME_RE = /^(audio\/(mpeg|mp3|ogg|opus|wav|x-wav|flac|x-flac|mp4|aac|webm)|application\/ogg)$/i;
const PLAYABLE_AUDIO_EXT_RE = /\.(mp3|ogg|oga|opus|wav|flac|m4a|aac|webm)$/i;
const PRONUNCIATION_PREFIX_RE = /^(File:)?(Nl|En|En-us|En-uk|De|Fr|Es|It|Ja|Zh|Ru|Ar|Pt|Pl|Sv|Ko)-/i;
const ANIME_HINT_RE = /\b(anime|ost|opening|ending|op|ed|ghibli|naruto|bleach|one\s*piece|attack\s*on\s*titan|shingeki|demon\s*slayer|kimetsu|jujutsu|eva(ngelion)?|cowboy\s*bebop|jojo|fma|gundam|vocaloid|hatsune|j-?pop|j-?rock|sawano|hisaishi|kajiura)\b/i;

const OPENVERSE_LICENSE_LABELS: Readonly<Record<string, string>> = {
  by: "CC BY",
  "by-sa": "CC BY-SA",
  "by-nc": "CC BY-NC",
  "by-nc-sa": "CC BY-NC-SA",
  "by-nd": "CC BY-ND",
  "by-nc-nd": "CC BY-NC-ND",
  cc0: "CC0",
  pdm: "Public domain",
};

const SOURCE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  jamendo: "Jamendo via Openverse",
  wikimedia_audio: "Wikimedia Commons via Openverse",
  freesound: "Freesound via Openverse",
};

const CATEGORY_KEYWORD_MAP: readonly { pattern: RegExp; categories: readonly string[] }[] = [
  { pattern: /\b(soundtrack|score|ost|film|cinema|theme|game|anime)\b/i, categories: ["Category:Soundtracks"] },
  {
    pattern: /\b(piano|chopin|beethoven|mozart|bach|debussy|satie|liszt|sonata|nocturne|prelude|ragtime)\b/i,
    categories: ["Category:Audio_files_of_piano_music", "Category:Audio_files_of_classical_music_for_piano"],
  },
  { pattern: /\b(jazz|blues|swing|fox\s*trot|rag|sax|trumpet)\b/i, categories: ["Category:Audio_files_of_jazz_music"] },
  {
    pattern: /\b(classical|symphony|concerto|orchestra|violin|cello|baroque|chamber|opera)\b/i,
    categories: ["Category:Audio_files_of_classical_music_for_piano", "Category:Audio_files_of_music"],
  },
  { pattern: /\b(lofi|lo-fi|ambient|chill|study|relax|focus|instrumental|music)\b/i, categories: ["Category:Audio_files_of_music", "Category:Soundtracks"] },
];

interface CachedEntry {
  expiresAt: number;
  value: MusicSearchResult;
}

const memoryCache = new Map<string, CachedEntry>();
let memoryOpenverseCooldownUntil = 0;

function readSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function resetMusicCatalogCache(): void {
  memoryCache.clear();
  memoryOpenverseCooldownUntil = 0;
  const storage = readSessionStorage();
  try {
    storage?.removeItem(CACHE_KEY);
    storage?.removeItem(OPENVERSE_COOLDOWN_KEY);
  } catch {
    /* Storage may be blocked. */
  }
}

export function sanitizeHttpsUrl(
  raw: unknown,
  allowedHosts?: ReadonlySet<string>,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (allowedHosts && !allowedHosts.has(parsed.hostname.toLowerCase())) {
    return null;
  }
  return parsed.href;
}

export function normalizeMusicQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").slice(0, MAX_QUERY_LENGTH);
}

export function isAnimeQuery(raw: string): boolean {
  return ANIME_HINT_RE.test(normalizeMusicQuery(raw));
}

export function buildYoutubeMusicSearchUrl(rawQuery: string): string {
  const cleaned = normalizeMusicQuery(rawQuery) || "anime soundtrack";
  const url = new URL(YOUTUBE_MUSIC_SEARCH_BASE);
  url.searchParams.set("q", cleaned);
  return url.href;
}

export function formatLicenseLabel(license: unknown, version?: unknown): string {
  const raw = typeof license === "string" ? license.trim() : "";
  if (!raw) return "Check source license";
  const lower = raw.toLowerCase();
  const base = OPENVERSE_LICENSE_LABELS[lower];
  const ver = typeof version === "string" ? version.trim() : "";
  if (base) {
    if (lower === "pdm" || lower === "cc0") return ver ? `${base} ${ver}` : base;
    return ver ? `${base} ${ver}` : base;
  }
  return raw;
}

export function formatTrackTime(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "--:--";
  const whole = Math.floor(seconds);
  const hrs = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function decodeBasicEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_m, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) && n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : " ";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const n = Number.parseInt(hex, 16);
      return Number.isFinite(n) && n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : " ";
    });
}

export function stripWikimediaHtml(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const withoutScripts = raw.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const withoutTags = withoutScripts.replace(/<[^>]+>/g, " ");
  return decodeBasicEntities(withoutTags).replace(/\s+/g, " ").trim();
}

export function cleanWikimediaTitle(rawTitle: unknown): string {
  if (typeof rawTitle !== "string") return "Untitled audio";
  return rawTitle
    .replace(/^File:/i, "")
    .replace(PLAYABLE_AUDIO_EXT_RE, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim() || "Untitled audio";
}

function loadOpenverseCooldown(now: number): number {
  let until = memoryOpenverseCooldownUntil;
  const storage = readSessionStorage();
  if (storage) {
    try {
      const saved = Number(storage.getItem(OPENVERSE_COOLDOWN_KEY) ?? "0");
      if (Number.isFinite(saved) && saved > until) until = saved;
    } catch {
      /* Ignore storage failures. */
    }
  }
  return until > now ? until : 0;
}

function saveOpenverseCooldown(now: number, retryAfterHeader: string | null): number {
  let waitMs = DEFAULT_OPENVERSE_COOLDOWN_MS;
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader.trim());
    if (Number.isFinite(seconds) && seconds > 0) {
      waitMs = Math.min(MAX_OPENVERSE_COOLDOWN_MS, Math.max(30_000, seconds * 1000));
    } else {
      const dateMs = Date.parse(retryAfterHeader);
      if (Number.isFinite(dateMs) && dateMs > now) {
        waitMs = Math.min(MAX_OPENVERSE_COOLDOWN_MS, Math.max(30_000, dateMs - now));
      }
    }
  }
  const until = now + waitMs;
  memoryOpenverseCooldownUntil = until;
  const storage = readSessionStorage();
  try {
    storage?.setItem(OPENVERSE_COOLDOWN_KEY, String(until));
  } catch {
    /* Ignore storage failures. */
  }
  return Math.round(waitMs / 1000);
}

function readCache(key: string, now: number): MusicSearchResult | null {
  const mem = memoryCache.get(key);
  if (mem && mem.expiresAt > now) {
    return { ...mem.value, cached: true };
  }
  if (mem) memoryCache.delete(key);

  const storage = readSessionStorage();
  if (!storage) return null;
  try {
    const parsed = JSON.parse(storage.getItem(CACHE_KEY) ?? "null") as Record<string, CachedEntry> | null;
    const entry = parsed?.[key];
    if (entry && entry.expiresAt > now && entry.value && Array.isArray(entry.value.tracks)) {
      memoryCache.set(key, entry);
      return { ...entry.value, cached: true };
    }
  } catch {
    /* Ignore corrupted cache entries. */
  }
  return null;
}

function writeCache(key: string, value: MusicSearchResult, now: number): void {
  const entry: CachedEntry = {
    expiresAt: now + CACHE_TTL_MS,
    value: { ...value, cached: false },
  };
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  while (memoryCache.size > MAX_CACHE_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (oldest === undefined) break;
    memoryCache.delete(oldest);
  }
  const storage = readSessionStorage();
  if (!storage) return;
  try {
    const stored: Record<string, CachedEntry> = {};
    for (const [k, v] of memoryCache.entries()) {
      if (v.expiresAt > now) stored[k] = v;
    }
    storage.setItem(CACHE_KEY, JSON.stringify(stored));
  } catch {
    /* Storage quota may be full; keep memory cache. */
  }
}

export function parseOpenverseResponse(payload: unknown): MusicTrack[] {
  if (!payload || typeof payload !== "object") return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];

  const tracks: MusicTrack[] = [];
  const seenAudio = new Set<string>();
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const audioUrl = sanitizeHttpsUrl(rec.url, ALLOWED_AUDIO_HOSTS);
    if (!audioUrl || seenAudio.has(audioUrl)) continue;
    const sourceUrl = sanitizeHttpsUrl(rec.foreign_landing_url);
    if (!sourceUrl) continue;

    seenAudio.add(audioUrl);
    const idRaw = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : audioUrl;
    const title = typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : "Untitled track";
    const artist =
      typeof rec.creator === "string" && rec.creator.trim() ? rec.creator.trim() : "Unknown artist";
    const sourceKey = typeof rec.source === "string" ? rec.source.toLowerCase() : "";
    const sourceName = SOURCE_DISPLAY_NAMES[sourceKey] ?? "Openverse";
    const licenseUrl = sanitizeHttpsUrl(rec.license_url);
    const durationMs =
      typeof rec.duration === "number" && Number.isFinite(rec.duration) && rec.duration > 0
        ? rec.duration
        : null;
    const thumbnailUrl = sanitizeHttpsUrl(rec.thumbnail, ALLOWED_THUMB_HOSTS);
    const filetype = typeof rec.filetype === "string" ? rec.filetype.toLowerCase() : undefined;

    tracks.push({
      id: `openverse:${idRaw}`,
      title,
      artist,
      sourceName,
      sourceUrl,
      licenseLabel: formatLicenseLabel(rec.license, rec.license_version),
      licenseUrl,
      audioUrl,
      thumbnailUrl,
      durationSeconds: durationMs !== null ? durationMs / 1000 : null,
      provider: "openverse",
      mimeHint: filetype === "mp3" || filetype === "mp32" ? "audio/mpeg" : undefined,
    });
  }
  return tracks;
}

function readWikimediaApiError(payload: unknown): { code: string; info: string } | null {
  if (!payload || typeof payload !== "object") return null;
  const err = (payload as { error?: unknown }).error;
  if (!err || typeof err !== "object") return null;
  const code = typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : "error";
  const info =
    typeof (err as { info?: unknown }).info === "string"
      ? (err as { info: string }).info
      : "Wikimedia Commons returned an error.";
  return { code, info };
}

export function parseWikimediaResponse(payload: unknown): MusicTrack[] {
  const apiError = readWikimediaApiError(payload);
  if (apiError) {
    const lower = apiError.code.toLowerCase();
    const kind =
      lower.includes("ratelimit") || lower.includes("throttle")
        ? "rate_limited"
        : lower.includes("busy") || lower.includes("maxlag") || lower.includes("timeout")
          ? "busy"
          : "network";
    throw new MusicSearchError(kind, apiError.info);
  }
  if (!payload || typeof payload !== "object") return [];
  const pagesObj = (payload as { query?: { pages?: unknown } }).query?.pages;
  if (!pagesObj || typeof pagesObj !== "object") return [];

  const tracks: MusicTrack[] = [];
  const seenAudio = new Set<string>();
  const pages = Object.values(pagesObj as Record<string, unknown>);
  for (const page of pages) {
    if (!page || typeof page !== "object") continue;
    const rec = page as Record<string, unknown>;
    const rawTitle = typeof rec.title === "string" ? rec.title : "";
    if (!rawTitle || PRONUNCIATION_PREFIX_RE.test(rawTitle)) continue;

    const imageinfo = Array.isArray(rec.imageinfo) ? rec.imageinfo[0] : null;
    if (!imageinfo || typeof imageinfo !== "object") continue;
    const info = imageinfo as Record<string, unknown>;
    const mime = typeof info.mime === "string" ? info.mime.trim() : "";
    const audioUrl = sanitizeHttpsUrl(info.url, ALLOWED_AUDIO_HOSTS);
    if (!audioUrl || seenAudio.has(audioUrl)) continue;
    if (!PLAYABLE_AUDIO_MIME_RE.test(mime)) continue;

    const parsedAudioPath = new URL(audioUrl).pathname;
    if (!PLAYABLE_AUDIO_EXT_RE.test(parsedAudioPath)) continue;

    const durationSeconds =
      typeof info.duration === "number" && Number.isFinite(info.duration) && info.duration > 0
        ? info.duration
        : null;
    if (durationSeconds !== null && durationSeconds < MIN_WIKIMEDIA_DURATION_SECONDS) continue;

    const descriptionUrl =
      sanitizeHttpsUrl(info.descriptionurl) ??
      `https://commons.wikimedia.org/wiki/${encodeURIComponent(rawTitle.replace(/ /g, "_"))}`;
    const ext =
      info.extmetadata && typeof info.extmetadata === "object"
        ? (info.extmetadata as Record<string, { value?: unknown }>)
        : {};
    const artist = stripWikimediaHtml(ext.Artist?.value) || "Unknown artist";
    const licenseRaw =
      stripWikimediaHtml(ext.LicenseShortName?.value) ||
      stripWikimediaHtml(ext.UsageTerms?.value) ||
      "Check Wikimedia license";
    const licenseUrl = sanitizeHttpsUrl(ext.LicenseUrl?.value);
    const pageId = typeof rec.pageid === "number" || typeof rec.pageid === "string" ? String(rec.pageid) : audioUrl;

    seenAudio.add(audioUrl);
    tracks.push({
      id: `wikimedia:${pageId}`,
      title: cleanWikimediaTitle(rawTitle),
      artist,
      sourceName: "Wikimedia Commons",
      sourceUrl: descriptionUrl,
      licenseLabel: licenseRaw,
      licenseUrl,
      audioUrl,
      thumbnailUrl: null,
      durationSeconds,
      provider: "wikimedia",
      mimeHint: mime,
    });
  }
  return tracks;
}

function buildOpenverseUrl(query: string, field: MusicSearchField): string {
  const url = new URL(OPENVERSE_AUDIO_ENDPOINT);
  if (field === "title") url.searchParams.set("title", query);
  else if (field === "artist") url.searchParams.set("creator", query);
  else url.searchParams.set("q", query);
  url.searchParams.set("category", "music");
  url.searchParams.set("page_size", "16");
  return url.href;
}

function buildWikimediaSearchUrl(query: string): string {
  const url = new URL(WIKIMEDIA_API_ENDPOINT);
  url.searchParams.set("action", "query");
  url.searchParams.set("format", "json");
  url.searchParams.set("origin", "*");
  url.searchParams.set("generator", "search");
  url.searchParams.set("gsrnamespace", "6");
  url.searchParams.set("gsrlimit", "18");
  url.searchParams.set("gsrsearch", `filetype:audio ${query}`);
  url.searchParams.set("prop", "imageinfo");
  url.searchParams.set("iiprop", "url|mime|size|extmetadata|dimensions");
  url.searchParams.set("iiextmetadatafilter", "Artist|LicenseShortName|LicenseUrl|UsageTerms");
  return url.href;
}

function buildWikimediaCategoryUrl(category: string): string {
  const url = new URL(WIKIMEDIA_API_ENDPOINT);
  url.searchParams.set("action", "query");
  url.searchParams.set("format", "json");
  url.searchParams.set("origin", "*");
  url.searchParams.set("generator", "categorymembers");
  url.searchParams.set("gcmtitle", category);
  url.searchParams.set("gcmnamespace", "6");
  url.searchParams.set("gcmtype", "file");
  url.searchParams.set("gcmlimit", "24");
  url.searchParams.set("prop", "imageinfo");
  url.searchParams.set("iiprop", "url|mime|size|extmetadata|dimensions");
  url.searchParams.set("iiextmetadatafilter", "Artist|LicenseShortName|LicenseUrl|UsageTerms");
  return url.href;
}

function resolveWikimediaCategories(query: string, shortcutId?: string): {
  categories: readonly string[];
  matchedTopic: boolean;
} {
  if (shortcutId) {
    const shortcut = MUSIC_SHORTCUTS.find((s) => s.id === shortcutId);
    if (shortcut) return { categories: shortcut.wikimediaCategories, matchedTopic: true };
  }
  for (const mapping of CATEGORY_KEYWORD_MAP) {
    if (mapping.pattern.test(query)) {
      return { categories: mapping.categories, matchedTopic: true };
    }
  }
  return { categories: ["Category:Audio_files_of_music"], matchedTopic: false };
}

function filterTracksByQuery(tracks: MusicTrack[], query: string, field: MusicSearchField): MusicTrack[] {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2 && token !== "music" && token !== "audio");
  if (tokens.length === 0) return tracks;
  return tracks.filter((track) => {
    const haystack =
      field === "title"
        ? track.title.toLowerCase()
        : field === "artist"
          ? track.artist.toLowerCase()
          : `${track.title} ${track.artist}`.toLowerCase();
    return tokens.some((token) => haystack.includes(token));
  });
}

async function fetchJson(url: string, signal?: AbortSignal): Promise<{ response: Response; data: unknown }> {
  const response = await fetch(url, {
    method: "GET",
    signal,
    credentials: "omit",
    referrerPolicy: "no-referrer",
    headers: { Accept: "application/json" },
  });
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { response, data };
}

async function searchOpenverse(
  query: string,
  field: MusicSearchField,
  now: number,
  signal?: AbortSignal,
): Promise<MusicTrack[]> {
  const { response, data } = await fetchJson(buildOpenverseUrl(query, field), signal);
  if (response.status === 429) {
    const retryAfterSeconds = saveOpenverseCooldown(now, response.headers.get("retry-after"));
    throw new MusicSearchError(
      "rate_limited",
      "Openverse search quota reached. Showing Wikimedia Commons instead.",
      retryAfterSeconds,
    );
  }
  if (!response.ok) {
    throw new MusicSearchError("network", `Openverse returned HTTP ${response.status}.`);
  }
  return parseOpenverseResponse(data);
}

async function searchWikimedia(
  query: string,
  field: MusicSearchField,
  shortcutId: string | undefined,
  signal?: AbortSignal,
): Promise<{ tracks: MusicTrack[]; usedCategoryFallback: boolean }> {
  let primaryError: MusicSearchError | null = null;
  try {
    const { response, data } = await fetchJson(buildWikimediaSearchUrl(query), signal);
    if (response.status === 429) {
      throw new MusicSearchError("rate_limited", "Wikimedia Commons rate limit reached.");
    }
    if (!response.ok) {
      throw new MusicSearchError("network", `Wikimedia Commons returned HTTP ${response.status}.`);
    }
    const tracks = parseWikimediaResponse(data);
    if (tracks.length > 0) return { tracks, usedCategoryFallback: false };
  } catch (err) {
    if (signal?.aborted) throw err;
    primaryError =
      err instanceof MusicSearchError
        ? err
        : new MusicSearchError("network", "Could not reach Wikimedia Commons search.");
  }

  // If CirrusSearch is busy or returned no direct match for a shortcut/genre query,
  // try Wikimedia Commons category browsing (which avoids CirrusSearch).
  const { categories, matchedTopic } = resolveWikimediaCategories(query, shortcutId);
  if (primaryError && !matchedTopic && field !== "genre") {
    throw primaryError;
  }
  if (!primaryError && !matchedTopic) {
    return { tracks: [], usedCategoryFallback: false };
  }

  const collected: MusicTrack[] = [];
  const seen = new Set<string>();
  let categoryError: MusicSearchError | null = null;

  for (const category of categories) {
    try {
      const { response, data } = await fetchJson(buildWikimediaCategoryUrl(category), signal);
      if (response.status === 429) {
        categoryError = new MusicSearchError("rate_limited", "Wikimedia Commons rate limit reached.");
        break;
      }
      if (!response.ok) {
        categoryError = new MusicSearchError("network", `Wikimedia Commons returned HTTP ${response.status}.`);
        continue;
      }
      for (const track of parseWikimediaResponse(data)) {
        if (!seen.has(track.audioUrl)) {
          seen.add(track.audioUrl);
          collected.push(track);
        }
      }
      if (collected.length >= 16) break;
    } catch (err) {
      if (signal?.aborted) throw err;
      categoryError =
        err instanceof MusicSearchError
          ? err
          : new MusicSearchError("network", "Could not load Wikimedia Commons categories.");
    }
  }

  if (collected.length === 0) {
    if (primaryError) throw primaryError;
    if (categoryError) throw categoryError;
    return { tracks: [], usedCategoryFallback: true };
  }

  const filtered = filterTracksByQuery(collected, query, field);
  // For curated genre/shortcut browsing, show the category tracks when strict title matching is empty.
  if (filtered.length > 0) {
    return { tracks: filtered.slice(0, 16), usedCategoryFallback: true };
  }
  if (matchedTopic) {
    return { tracks: collected.slice(0, 16), usedCategoryFallback: true };
  }
  return { tracks: [], usedCategoryFallback: true };
}

export interface SearchOpenMusicOptions {
  query: string;
  field?: MusicSearchField;
  shortcutId?: string;
  signal?: AbortSignal;
  now?: number;
}

export async function searchOpenMusic(options: SearchOpenMusicOptions): Promise<MusicSearchResult> {
  const query = normalizeMusicQuery(options.query);
  const field = options.field ?? "all";
  const now = options.now ?? Date.now();
  if (!query) {
    throw new MusicSearchError("invalid", "Enter a title, artist, or genre to search.");
  }

  const youtubeMusicUrl = buildYoutubeMusicSearchUrl(query);
  const cacheKey = `${field}:${options.shortcutId ?? ""}:${query.toLowerCase()}`;
  const cached = readCache(cacheKey, now);
  if (cached) return cached;

  let fallbackReason: MusicFallbackReason | null = null;
  let openverseErr: MusicSearchError | null = null;
  const cooldownUntil = loadOpenverseCooldown(now);

  if (cooldownUntil > now) {
    fallbackReason = "rate_limited";
  } else {
    try {
      const tracks = await searchOpenverse(query, field, now, options.signal);
      if (tracks.length > 0) {
        const result: MusicSearchResult = {
          tracks,
          provider: "openverse",
          fallbackReason: null,
          notice: null,
          youtubeMusicUrl,
          cached: false,
        };
        writeCache(cacheKey, result, now);
        return result;
      }
      fallbackReason = "no_results";
    } catch (err) {
      if (options.signal?.aborted) throw err;
      openverseErr =
        err instanceof MusicSearchError
          ? err
          : new MusicSearchError("network", "Could not reach Openverse.");
      fallbackReason = openverseErr.kind === "rate_limited" ? "rate_limited" : "unavailable";
    }
  }

  try {
    const wikimedia = await searchWikimedia(query, field, options.shortcutId, options.signal);
    const hasTracks = wikimedia.tracks.length > 0;
    const notice =
      fallbackReason === "rate_limited"
        ? wikimedia.usedCategoryFallback
          ? "Openverse daily search limit reached. Browsing related Wikimedia Commons audio categories."
          : "Openverse daily search limit reached. Showing Wikimedia Commons results."
        : fallbackReason === "unavailable"
          ? wikimedia.usedCategoryFallback
            ? "Openverse is unavailable right now. Browsing related Wikimedia Commons audio categories."
            : "Openverse is unavailable right now. Showing Wikimedia Commons results."
          : wikimedia.usedCategoryFallback && hasTracks
            ? "Showing related Wikimedia Commons audio category matches."
            : !hasTracks
              ? null
              : "No Openverse match found. Showing Wikimedia Commons results.";

    const result: MusicSearchResult = {
      tracks: wikimedia.tracks,
      provider: "wikimedia",
      fallbackReason: hasTracks ? (wikimedia.usedCategoryFallback && fallbackReason === "no_results" ? "busy" : fallbackReason) : "no_results",
      notice,
      youtubeMusicUrl,
      cached: false,
    };
    if (hasTracks || fallbackReason === "no_results") {
      writeCache(cacheKey, result, now);
    }
    return result;
  } catch (err) {
    if (options.signal?.aborted) throw err;
    const wmErr =
      err instanceof MusicSearchError
        ? err
        : new MusicSearchError("network", "Could not reach Wikimedia Commons.");
    if (openverseErr?.kind === "rate_limited" || fallbackReason === "rate_limited") {
      const detail =
        wmErr.kind === "busy"
          ? "Openverse’s free search limit is reached and Wikimedia Commons search is busy. Wait a moment and retry."
          : "Openverse’s free search limit is reached and Wikimedia Commons could not respond right now.";
      throw new MusicSearchError(wmErr.kind === "busy" ? "busy" : "rate_limited", detail, openverseErr?.retryAfterSeconds);
    }
    throw wmErr;
  }
}

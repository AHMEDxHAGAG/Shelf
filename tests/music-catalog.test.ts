import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALLOWED_AUDIO_HOSTS,
  ALLOWED_THUMB_HOSTS,
  MusicSearchError,
  buildYoutubeMusicSearchUrl,
  cleanWikimediaTitle,
  formatLicenseLabel,
  formatTrackTime,
  isAnimeQuery,
  parseOpenverseResponse,
  parseWikimediaResponse,
  resetMusicCatalogCache,
  sanitizeHttpsUrl,
  searchOpenMusic,
  stripWikimediaHtml,
} from "@/features/library/musicCatalog";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("musicCatalog helpers and strict host allowlists", () => {
  beforeEach(() => {
    resetMusicCatalogCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("allows only trusted credential-free HTTPS hosts for audio and thumbnails", () => {
    expect(sanitizeHttpsUrl("https://prod-1.storage.jamendo.com/?trackid=123&format=mp32", ALLOWED_AUDIO_HOSTS)).toBe(
      "https://prod-1.storage.jamendo.com/?trackid=123&format=mp32",
    );
    expect(sanitizeHttpsUrl("https://upload.wikimedia.org/wikipedia/commons/a/aa/Test.ogg", ALLOWED_AUDIO_HOSTS)).toBe(
      "https://upload.wikimedia.org/wikipedia/commons/a/aa/Test.ogg",
    );
    expect(sanitizeHttpsUrl("http://prod-1.storage.jamendo.com/?trackid=123&format=mp32", ALLOWED_AUDIO_HOSTS)).toBeNull();
    expect(sanitizeHttpsUrl("https://user:pass@prod-1.storage.jamendo.com/?trackid=123", ALLOWED_AUDIO_HOSTS)).toBeNull();
    expect(sanitizeHttpsUrl("https://evil.example.com/audio.mp3", ALLOWED_AUDIO_HOSTS)).toBeNull();
    expect(sanitizeHttpsUrl("javascript:alert(1)", ALLOWED_AUDIO_HOSTS)).toBeNull();
    expect(sanitizeHttpsUrl("https://api.openverse.org/v1/audio/abc/thumb/", ALLOWED_THUMB_HOSTS)).toBe(
      "https://api.openverse.org/v1/audio/abc/thumb/",
    );
    expect(sanitizeHttpsUrl("https://tracker.example.com/pixel.png", ALLOWED_THUMB_HOSTS)).toBeNull();
  });

  it("formats licenses, durations, titles, HTML metadata, anime hints, and YouTube Music URLs", () => {
    expect(formatLicenseLabel("by-nc-nd", "3.0")).toBe("CC BY-NC-ND 3.0");
    expect(formatLicenseLabel("pdm")).toBe("Public domain");
    expect(formatLicenseLabel("cc0", "1.0")).toBe("CC0 1.0");
    expect(formatLicenseLabel("", "")).toBe("Check source license");

    expect(formatTrackTime(null)).toBe("--:--");
    expect(formatTrackTime(149)).toBe("2:29");
    expect(formatTrackTime(3725)).toBe("1:02:05");

    expect(cleanWikimediaTitle("File:Blue_Danube_(piano).ogg")).toBe("Blue Danube (piano)");
    expect(stripWikimediaHtml('<a href="//commons.wikimedia.org/wiki/User:Ada">Ada &amp; Co.</a><script>alert(1)</script>')).toBe(
      "Ada & Co.",
    );

    expect(isAnimeQuery("anime ost")).toBe(true);
    expect(isAnimeQuery("Studio Ghibli piano")).toBe(true);
    expect(isAnimeQuery("chopin nocturne")).toBe(false);

    expect(buildYoutubeMusicSearchUrl("  Unravel anime  ")).toBe("https://music.youtube.com/search?q=Unravel+anime");
    expect(buildYoutubeMusicSearchUrl("   ")).toBe("https://music.youtube.com/search?q=anime+soundtrack");
  });

  it("parses Openverse results and drops untrusted audio/thumb/landing URLs", () => {
    const tracks = parseOpenverseResponse({
      results: [
        {
          id: "ov-1",
          title: "Autumn Wind",
          creator: "Epikton",
          source: "jamendo",
          license: "by-nc-nd",
          license_version: "3.0",
          license_url: "https://creativecommons.org/licenses/by-nc-nd/3.0/",
          foreign_landing_url: "https://www.jamendo.com/track/2037895",
          url: "https://prod-1.storage.jamendo.com/?trackid=2037895&format=mp32",
          thumbnail: "https://api.openverse.org/v1/audio/ov-1/thumb/",
          duration: 199000,
          filetype: "mp32",
        },
        {
          id: "ov-dup",
          title: "Duplicate URL",
          creator: "Nobody",
          source: "jamendo",
          license: "by",
          foreign_landing_url: "https://www.jamendo.com/track/2037895",
          url: "https://prod-1.storage.jamendo.com/?trackid=2037895&format=mp32",
        },
        {
          id: "ov-evil-audio",
          title: "Untrusted host",
          creator: "Mallory",
          source: "unknown",
          license: "by",
          foreign_landing_url: "https://example.org/track/1",
          url: "https://untrusted.example.org/song.mp3",
        },
        {
          id: "ov-bad-thumb",
          title: "Safe audio bad thumb",
          creator: "",
          source: "jamendo",
          license: "by-sa",
          license_version: "4.0",
          license_url: "http://creativecommons.org/licenses/by-sa/4.0/",
          foreign_landing_url: "https://www.jamendo.com/track/999",
          url: "https://prod-1.storage.jamendo.com/?trackid=999&format=mp32",
          thumbnail: "https://evil.example.org/thumb.jpg",
          duration: 120000,
        },
      ],
    });

    expect(tracks).toHaveLength(2);
    expect(tracks[0]).toMatchObject({
      id: "openverse:ov-1",
      title: "Autumn Wind",
      artist: "Epikton",
      sourceName: "Jamendo via Openverse",
      licenseLabel: "CC BY-NC-ND 3.0",
      durationSeconds: 199,
      provider: "openverse",
      mimeHint: "audio/mpeg",
    });
    expect(tracks[1]).toMatchObject({
      id: "openverse:ov-bad-thumb",
      artist: "Unknown artist",
      thumbnailUrl: null,
      licenseUrl: null,
    });
  });

  it("parses Wikimedia Commons audio, filters junk/MIDI/short clips, and detects CirrusSearch busy errors", () => {
    expect(() =>
      parseWikimediaResponse({
        error: { code: "cirrussearch-too-busy-error", info: "Search is currently too busy." },
      }),
    ).toThrowError(MusicSearchError);

    try {
      parseWikimediaResponse({ error: { code: "ratelimited", info: "Slow down." } });
    } catch (err) {
      expect(err).toBeInstanceOf(MusicSearchError);
      expect((err as MusicSearchError).kind).toBe("rate_limited");
    }

    const tracks = parseWikimediaResponse({
      query: {
        pages: {
          1: {
            pageid: 1,
            title: "File:Air (Bach).ogg",
            imageinfo: [
              {
                url: "https://upload.wikimedia.org/wikipedia/commons/1/11/Air_%28Bach%29.ogg",
                descriptionurl: "https://commons.wikimedia.org/wiki/File:Air_(Bach).ogg",
                mime: "application/ogg",
                duration: 259.9,
                extmetadata: {
                  Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Bach">J. S. Bach</a>' },
                  LicenseShortName: { value: "Public domain" },
                },
              },
            ],
          },
          2: {
            pageid: 2,
            title: "File:A Maiden's Prayer.mid",
            imageinfo: [
              {
                url: "https://upload.wikimedia.org/wikipedia/commons/2/22/Prayer.mid",
                mime: "audio/midi",
                duration: 186,
              },
            ],
          },
          3: {
            pageid: 3,
            title: "File:Nl-soundtracks.ogg",
            imageinfo: [
              {
                url: "https://upload.wikimedia.org/wikipedia/commons/3/33/Nl-soundtracks.ogg",
                mime: "application/ogg",
                duration: 1.3,
              },
            ],
          },
          4: {
            pageid: 4,
            title: "File:Short_clip.ogg",
            imageinfo: [
              {
                url: "https://upload.wikimedia.org/wikipedia/commons/4/44/Short_clip.ogg",
                mime: "application/ogg",
                duration: 4.5,
              },
            ],
          },
        },
      },
    });

    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({
      id: "wikimedia:1",
      title: "Air (Bach)",
      artist: "J. S. Bach",
      sourceName: "Wikimedia Commons",
      licenseLabel: "Public domain",
      licenseUrl: null,
      provider: "wikimedia",
    });
  });

  it("caches Openverse searches and maps title/artist query fields", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse({
        results: [
          {
            id: "lofi-1",
            title: "lo-fi sunday",
            creator: "Ton",
            source: "jamendo",
            license: "by-nc-nd",
            license_version: "3.0",
            license_url: "https://creativecommons.org/licenses/by-nc-nd/3.0/",
            foreign_landing_url: "https://www.jamendo.com/track/944925",
            url: "https://prod-1.storage.jamendo.com/?trackid=944925&format=mp32",
            duration: 180000,
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const first = await searchOpenMusic({ query: "lo-fi", field: "genre", now: 1_000 });
    const second = await searchOpenMusic({ query: "lo-fi", field: "genre", now: 2_000 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(first.provider).toBe("openverse");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("q=lo-fi");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("category=music");

    await searchOpenMusic({ query: "Autumn", field: "title", now: 3_000 });
    await searchOpenMusic({ query: "Epikton", field: "artist", now: 4_000 });
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("title=Autumn");
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("creator=Epikton");
  });

  it("falls back to Wikimedia Commons category browsing when Openverse returns 429 and CirrusSearch is busy", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.startsWith("https://api.openverse.org/")) {
          return jsonResponse({ detail: "Request was throttled." }, 429, { "Retry-After": "3600" });
        }
        if (url.includes("generator=search")) {
          return jsonResponse({
            error: { code: "cirrussearch-too-busy-error", info: "Search is currently too busy." },
          });
        }
        if (url.includes("Category%3ASoundtracks")) {
          return jsonResponse({
            query: {
              pages: {
                10: {
                  pageid: 10,
                  title: "File:01 Together.ogg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/a/af/01_Together.ogg",
                      descriptionurl: "https://commons.wikimedia.org/wiki/File:01_Together.ogg",
                      mime: "application/ogg",
                      duration: 84.8,
                      extmetadata: {
                        Artist: { value: "Composer A" },
                        LicenseShortName: { value: "CC BY-SA 3.0" },
                        LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/3.0" },
                      },
                    },
                  ],
                },
              },
            },
          });
        }
        return jsonResponse({});
      }),
    );

    const first = await searchOpenMusic({ query: "soundtrack", field: "genre", shortcutId: "soundtrack", now: 10_000 });
    expect(first.provider).toBe("wikimedia");
    expect(first.fallbackReason).toBe("rate_limited");
    expect(first.notice).toMatch(/Openverse daily search limit reached/i);
    expect(first.tracks).toHaveLength(1);
    expect(first.tracks[0]?.title).toBe("01 Together");

    // Second search during cooldown skips Openverse completely.
    calls.length = 0;
    const second = await searchOpenMusic({ query: "anime", field: "all", shortcutId: "anime", now: 20_000 });
    expect(calls.some((u) => u.startsWith("https://api.openverse.org/"))).toBe(false);
    expect(second.provider).toBe("wikimedia");
    expect(second.youtubeMusicUrl).toBe("https://music.youtube.com/search?q=anime");
  });

  it("throws a clear busy/rate-limit error when Openverse is throttled and Wikimedia search is busy for an unmatched query", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("https://api.openverse.org/")) {
          return jsonResponse({ detail: "Throttled" }, 429, { "Retry-After": "600" });
        }
        return jsonResponse({
          error: { code: "cirrussearch-too-busy-error", info: "Search is currently too busy." },
        });
      }),
    );

    await expect(searchOpenMusic({ query: "zzzzUnmatchedArtist99", field: "artist", now: 50_000 })).rejects.toMatchObject({
      name: "MusicSearchError",
      kind: "busy",
    });
  });

  it("returns no_results with YouTube Music URL when both catalogs succeed with zero matches", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("https://api.openverse.org/")) {
          return jsonResponse({ result_count: 0, results: [] });
        }
        return jsonResponse({ query: {} });
      }),
    );

    const res = await searchOpenMusic({ query: "Unravel Tokyo Ghoul", field: "title", now: 90_000 });
    expect(res.tracks).toEqual([]);
    expect(res.fallbackReason).toBe("no_results");
    expect(res.youtubeMusicUrl).toBe("https://music.youtube.com/search?q=Unravel+Tokyo+Ghoul");
  });
});

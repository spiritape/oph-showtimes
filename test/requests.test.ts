import { afterEach, describe, expect, it, vi } from "vitest";
import type { KVNamespace } from "@cloudflare/workers-types";
import {
  addRequest,
  addTypedRequest,
  filmDetails,
  filmFromTmdb,
  installRequests,
  parseMine,
  parseRequest,
  parseTypedRequest,
  rankFilms,
  renderRequestsPage,
  tmdbSource,
  topFilms,
  typedFilmId,
  type Film,
  type FilmSource,
} from "../worker/requests.ts";

describe("filmFromTmdb", () => {
  it("keeps what the app shows, with a sized poster", () => {
    expect(filmFromTmdb({ id: 603, title: "The Matrix", release_date: "1999-03-31", poster_path: "/abc.jpg" })).toEqual({
      tmdbId: 603,
      title: "The Matrix",
      year: "1999",
      posterUrl: "https://image.tmdb.org/t/p/w185/abc.jpg",
    });
  });

  it("copes with missing dates and posters, and keeps the IMDb ID from film details", () => {
    expect(filmFromTmdb({ id: 1, title: "Untitled", release_date: "", poster_path: null, imdb_id: "tt0133093" })).toEqual({
      tmdbId: 1,
      title: "Untitled",
      year: null,
      posterUrl: null,
      imdbId: "tt0133093",
    });
  });
});

describe("parseRequest", () => {
  it("accepts an install ID and a TMDB ID, and nothing else", () => {
    const installId = "0F8D5A4E-3C2B-4A1D-9E8F-7A6B5C4D3E2F";
    expect(parseRequest({ installId, tmdbId: 603 })).toEqual({ installId, tmdbId: 603 });
    expect(parseRequest({ installId, tmdbId: "603" })).toBeNull();
    expect(parseRequest({ installId: "me", tmdbId: 603 })).toBeNull();
    expect(parseRequest(null)).toBeNull();
  });
});

const film = (tmdbId: number, title: string): Film => ({ tmdbId, title, year: "1999", posterUrl: null, imdbId: "tt1" });

describe("rankFilms", () => {
  it("counts requests per film, most requested first, ties by most recent", () => {
    const films = new Map([
      [1, film(1, "Alpha")],
      [2, film(2, "Beta")],
      [3, film(3, "Gamma")],
    ]);
    const ranked = rankFilms(films, [
      { tmdbId: 1, at: "2026-10-01T00:00:00Z" },
      { tmdbId: 2, at: "2026-10-02T00:00:00Z" },
      { tmdbId: 2, at: "2026-10-03T00:00:00Z" },
      { tmdbId: 3, at: "2026-10-05T00:00:00Z" },
      { tmdbId: 9, at: "2026-10-05T00:00:00Z" }, // details missing: skipped
    ]);
    expect(ranked.map((f) => [f.title, f.requests, f.lastAt])).toEqual([
      ["Beta", 2, "2026-10-03T00:00:00Z"],
      ["Gamma", 1, "2026-10-05T00:00:00Z"],
      ["Alpha", 1, "2026-10-01T00:00:00Z"],
    ]);
  });
});

describe("renderRequestsPage", () => {
  it("escapes titles and links to IMDb", () => {
    const html = renderRequestsPage(
      [{ ...film(5, "<script>Tom & Jerry</script>"), requests: 3, lastAt: "2026-10-05T00:00:00Z" }],
      new Date("2026-10-14T17:00:00Z"),
    );
    expect(html).toContain("&lt;script&gt;Tom &amp; Jerry&lt;/script&gt;");
    expect(html).toContain('href="https://www.imdb.com/title/tt1/"');
    expect(html).toContain('<td class="count">3</td>');
    expect(html).toContain("not endorsed, certified, or otherwise approved by TMDB");
    expect(html).toContain('href="https://www.themoviedb.org"');
  });
});

describe("topFilms", () => {
  it("shares the five most requested in order, without counts, IMDb IDs or dates", () => {
    const ranked = Array.from({ length: 7 }, (_, i) => ({ ...film(i, `Film ${i}`), requests: 7 - i, lastAt: "2026-10-01T00:00:00Z" }));
    expect(topFilms(ranked)).toEqual(
      [0, 1, 2, 3, 4].map((i) => ({ tmdbId: i, title: `Film ${i}`, year: "1999", posterUrl: null })),
    );
  });
});


/** Just enough of KV for filmDetails: a map of JSON values, recording each put's options. */
function fakeKv(entries: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(entries).map(([k, v]) => [k, JSON.stringify(v)]));
  const puts: { key: string; value: unknown; options: unknown }[] = [];
  const kv = {
    get: async (key: string) => (store.has(key) ? JSON.parse(store.get(key)!) : null),
    put: async (key: string, value: string, options: unknown) => {
      store.set(key, value);
      puts.push({ key, value: value && JSON.parse(value), options });
    },
  };
  return { kv: kv as unknown as KVNamespace, puts };
}

const fresh = { tmdbId: 603, title: "The Matrix", year: "1999", posterUrl: null, imdbId: "tt0133093" };
const tmdbReplies = (body: unknown, ok = true) =>
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status: ok ? 200 : 500 }));

describe("filmDetails", () => {
  const now = new Date("2026-11-20T12:00:00Z");
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
  afterEach(() => vi.restoreAllMocks());

  it("serves stored details under five months old without asking TMDB", async () => {
    const fetch = tmdbReplies({});
    const { kv } = fakeKv({ "film:603": { ...fresh, fetchedAt: daysAgo(30) } });
    expect(await filmDetails(kv, tmdbSource("key"), 603, { now })).toEqual(fresh);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fetches details again after five months, storing them for six months at most", async () => {
    tmdbReplies({ id: 603, title: "The Matrix", release_date: "1999-03-31", poster_path: null, imdb_id: "tt0133093" });
    const { kv, puts } = fakeKv({ "film:603": { ...fresh, title: "Old title", fetchedAt: daysAgo(151) } });
    expect(await filmDetails(kv, tmdbSource("key"), 603, { now })).toEqual(fresh);
    expect(puts).toEqual([
      { key: "film:603", value: { ...fresh, fetchedAt: now.toISOString() }, options: { expirationTtl: 180 * 86_400 } },
    ]);
  });

  it("treats details saved before fetch times were kept as due a refresh", async () => {
    const fetch = tmdbReplies({ id: 603, title: "The Matrix", release_date: "1999-03-31", poster_path: null, imdb_id: "tt0133093" });
    const { kv } = fakeKv({ "film:603": fresh });
    expect(await filmDetails(kv, tmdbSource("key"), 603, { now })).toEqual(fresh);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("falls back to a copy under six months old when TMDB fails, and to nothing after", async () => {
    tmdbReplies({}, false);
    expect(await filmDetails(fakeKv({ "film:603": { ...fresh, fetchedAt: daysAgo(160) } }).kv, tmdbSource("key"), 603, { now })).toEqual(fresh);
    expect(await filmDetails(fakeKv({ "film:603": { ...fresh, fetchedAt: daysAgo(181) } }).kv, tmdbSource("key"), 603, { now })).toBeNull();
    expect(await filmDetails(fakeKv({ "film:603": fresh }).kv, tmdbSource("key"), 603, { now })).toBeNull();
  });

  it("won't look up a film that was never requested when asked only for stored ones", async () => {
    const fetch = tmdbReplies({});
    expect(await filmDetails(fakeKv().kv, tmdbSource("key"), 603, { now, onlyIfStored: true })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("installRequests", () => {
  const now = new Date("2026-11-20T12:00:00Z");
  const installId = "0F8D5A4E-3C2B-4A1D-9E8F-7A6B5C4D3E2F";
  const someoneElse = "1A2B3C4D-0000-4000-8000-000000000000";
  afterEach(() => vi.restoreAllMocks());

  /** KV with film details, and requests made through addRequest's own key scheme. */
  async function kvWith(films: Record<number, unknown>, requests: [string, number, string][]) {
    const store = new Map<string, { value: string; metadata?: unknown }>();
    for (const [id, film] of Object.entries(films)) store.set(`film:${id}`, { value: JSON.stringify(film) });
    const kv = {
      // No list: "Your requests" reads only the keys it's asked about.
      get: async (key: string, type?: string) => {
        const value = store.get(key)?.value;
        return value === undefined ? null : type === "json" ? JSON.parse(value) : value;
      },
      put: async (key: string, value: string, options?: { metadata?: unknown }) => void store.set(key, { value, metadata: options?.metadata }),
      delete: async (key: string) => void store.delete(key),
    } as unknown as KVNamespace;
    tmdbReplies({}, false); // Stored details only, unless a test says otherwise.
    for (const [install, tmdbId, at] of requests) {
      vi.useFakeTimers({ now: new Date(at), toFake: ["Date"] });
      await addRequest(kv, tmdbSource("key"), install, tmdbId);
      vi.useRealTimers();
    }
    return kv;
  }

  const stored = (tmdbId: number, title: string) => ({ tmdbId, title, year: "1999", posterUrl: null, imdbId: "tt1", fetchedAt: now.toISOString() });

  it("gives details for the films this install requested, in the app's order, without IMDb IDs", async () => {
    const kv = await kvWith({ 1: stored(1, "Alpha"), 2: stored(2, "Beta"), 3: stored(3, "Gamma") }, [
      [installId, 1, "2026-11-01T00:00:00Z"],
      [someoneElse, 2, "2026-11-02T00:00:00Z"],
      [installId, 3, "2026-11-03T00:00:00Z"],
    ]);
    // Film 2 was someone else's request, so it's left out.
    expect(await installRequests(kv, tmdbSource("key"), installId, [3, 2, 1], { now })).toEqual([
      { tmdbId: 3, title: "Gamma", year: "1999", posterUrl: null },
      { tmdbId: 1, title: "Alpha", year: "1999", posterUrl: null },
    ]);
    expect(await installRequests(kv, tmdbSource("key"), "FFFFFFFF-0000-4000-8000-000000000000", [1, 3], { now })).toEqual([]);
  });

  it("fetches details again once they're due, so the apps never hold TMDB's data too long", async () => {
    const kv = await kvWith({ 1: { ...stored(1, "Old title"), fetchedAt: "2026-06-01T00:00:00Z" } }, [
      [installId, 1, "2026-06-01T00:00:00Z"],
    ]);
    tmdbReplies({ id: 1, title: "New title", release_date: "1999-01-01", poster_path: null });
    expect((await installRequests(kv, tmdbSource("key"), installId, [1], { now })).map((f) => f.title)).toEqual(["New title"]);
  });

  it("reads the install and its films from the body", () => {
    expect(parseMine({ installId, tmdbIds: [3, 1, 3] })).toEqual({ installId, tmdbIds: [3, 1] });
    expect(parseMine({ installId: "me", tmdbIds: [1] })).toBeNull();
    expect(parseMine({ installId })).toBeNull();
    expect(parseMine({ installId, tmdbIds: ["1"] })).toBeNull();
    expect(parseMine({ installId, tmdbIds: Array.from({ length: 201 }, (_, i) => i + 1) })).toBeNull();
  });
});

describe("switching to Wikidata", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  const matrix: Film = {
    tmdbId: 603, title: "The Matrix", year: "1999", posterUrl: "https://commons/matrix.png", director: "Lana Wachowski",
    imageCredit: { text: "Public domain", url: "https://commons/page" },
  };
  const wikidata = (films: Film[]): FilmSource => ({
    name: "wikidata",
    search: async () => films,
    film: async (id) => films.find((f) => f.tmdbId === id) ?? null,
  });
  const fromTmdb = { ...fresh, posterUrl: "https://image.tmdb.org/t/p/w185/abc.jpg", fetchedAt: "2026-12-01T00:00:00Z" };

  it("replaces TMDB's stored details, however fresh, and keeps the new ones for good", async () => {
    const { kv, puts } = fakeKv({ "film:603": fromTmdb });
    expect(await filmDetails(kv, wikidata([matrix]), 603, { now })).toEqual(matrix);
    expect(puts).toEqual([{ key: "film:603", value: { ...matrix, source: "wikidata", fetchedAt: now.toISOString() }, options: undefined }]);
    // Stored now, so it isn't looked up again.
    expect(await filmDetails(kv, wikidata([]), 603, { now })).toEqual(matrix);
  });

  it("keeps a request for a film Wikidata lacks, without TMDB's poster", async () => {
    const { kv } = fakeKv({ "film:603": fromTmdb });
    expect(await filmDetails(kv, wikidata([]), 603, { now })).toEqual({ tmdbId: 603, title: "The Matrix", year: "1999", posterUrl: null });
  });

  it("still shows a Wikidata-only film after switching back", async () => {
    const own = { ...matrix, tmdbId: -42 };
    const { kv } = fakeKv({ "film:-42": { ...own, source: "wikidata", fetchedAt: now.toISOString() } });
    expect(await filmDetails(kv, tmdbSource("key"), -42, { now })).toEqual(own);
  });
});

describe("Typed Films", () => {
  const installId = "0F8D5A4E-3C2B-4A1D-9E8F-7A6B5C4D3E2F";

  it("accepts a tidied title, and nothing empty or endless", () => {
    expect(parseTypedRequest({ installId, title: "  Nuisance \n Bear " })).toEqual({ installId, title: "Nuisance Bear" });
    for (const title of ["", "x", "!!!", "a".repeat(101), 5]) expect(parseTypedRequest({ installId, title })).toBeNull();
    expect(parseTypedRequest({ installId: "me", title: "Nuisance Bear" })).toBeNull();
  });

  it("counts the same words together, under an ID that fits the apps", async () => {
    const { kv, puts } = fakeKv();
    const first = await addTypedRequest(kv, installId, "Nuisance Bear");
    expect(await addTypedRequest(kv, installId, "nuisance bear!")).toEqual(first);
    expect(first).toEqual({ tmdbId: await typedFilmId("Nuisance Bear"), title: "Nuisance Bear", year: null, posterUrl: null });
    expect(first.tmdbId).toBeGreaterThanOrEqual(-(2 ** 31));
    expect(puts.filter((p) => p.key.startsWith("film:"))).toHaveLength(1);
    expect(parseRequest({ installId, tmdbId: first.tmdbId })).not.toBeNull();
  });

  it("shows them to the Playhouse but never to everyone", async () => {
    const typed = { tmdbId: await typedFilmId("<b>Rude</b>"), title: "<b>Rude</b>", year: null, posterUrl: null, requests: 9, lastAt: "2026-12-24T00:00:00Z" };
    expect(topFilms([typed])).toEqual([]);
    const html = renderRequestsPage([typed], new Date("2026-12-24T12:00:00Z"), "wikidata");
    expect(html).toContain("&lt;b&gt;Rude&lt;/b&gt;");
    expect(html).toContain("Typed in by hand");
    expect(html).not.toContain("TMDB");
  });
});

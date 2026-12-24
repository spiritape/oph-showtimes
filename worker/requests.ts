// Film Requests (see CONTEXT.md): people search for films in the app and request
// the ones they'd like the Playhouse to show. Each app install counts once per
// film. The app shows everyone the most requested few, without their counts;
// the Playhouse sees the full list and totals on a page at a secret link.
//
// Films come from TMDB, or from our own copy of Wikidata's film list
// (worker/wikidata.ts, docs/adr/0005) when FILM_SOURCE is "wikidata". A film's
// ID (tmdbId, a name the apps already use) is its TMDB ID where there is one,
// from either source, so switching keeps everyone's requests. Other Wikidata films
// have minus their Wikidata number, and Typed Films have IDs below those.
//
// Stored in the watcher's KV:
//   film:<tmdbId>                  the film's details (JSON) and when they were fetched. TMDB's are kept at
//                                  most six months, as its terms require, and fetched again sooner
//   req:<tmdbId>:<hash of install> one install's request, with { at } as metadata

import type { KVNamespace } from "@cloudflare/workers-types";
import { words } from "../src/film-index.ts";
import { sha256 } from "./hash.ts";

const TMDB = "https://api.themoviedb.org/3";
export const POSTER = "https://image.tmdb.org/t/p/w185";
export const TMDB_CREDIT =
  "This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.";

/** TMDB's terms allow keeping its data for six months at most, so details are fetched again after five. */
const REFRESH_AFTER_DAYS = 150;
const KEEP_FOR_DAYS = 180;
const DAY = 86_400_000;

/** A film as the app shows it in search results and "Your requests". */
export type Film = {
  tmdbId: number;
  title: string;
  year: string | null;
  posterUrl: string | null;
  director?: string;
  /** The credit an openly licensed image needs, and the page with its full details. */
  imageCredit?: { text: string; url: string };
  imdbId?: string | null;
};

/** Where films are searched for and looked up. */
export interface FilmSource {
  name: "tmdb" | "wikidata";
  search(query: string): Promise<Film[]>;
  /** Null when the source doesn't have the film. */
  film(id: number): Promise<Film | null>;
}

/** A film's details as stored: where they came from (TMDB if it doesn't say) and when (missing on details saved before this was tracked). */
type StoredFilm = Film & { fetchedAt?: string; source?: FilmSource["name"] | "typed" };

type TmdbMovie = { id: number; title: string; release_date?: string; poster_path?: string | null; imdb_id?: string | null };

export function filmFromTmdb(m: TmdbMovie): Film {
  return {
    tmdbId: m.id,
    title: m.title,
    year: m.release_date?.slice(0, 4) || null,
    posterUrl: m.poster_path ? POSTER + m.poster_path : null,
    ...(m.imdb_id !== undefined ? { imdbId: m.imdb_id || null } : {}),
  };
}

/** TMDB accepts either a v3 API key or a v4 read access token (a long JWT). */
export async function tmdb(key: string, path: string, params: Record<string, string> = {}) {
  const url = new URL(TMDB + path);
  const bearer = key.length > 40;
  for (const [k, v] of Object.entries({ ...params, ...(bearer ? {} : { api_key: key }) })) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: bearer ? { Authorization: `Bearer ${key}` } : {} });
  if (!res.ok) throw new Error(`TMDB responded ${res.status} for ${path}`);
  return res.json();
}

export async function searchFilms(key: string, query: string): Promise<Film[]> {
  const data = (await tmdb(key, "/search/movie", { query, include_adult: "false", language: "en-US" })) as {
    results: TmdbMovie[];
  };
  return data.results.slice(0, 15).map(filmFromTmdb);
}

export const tmdbSource = (key: string): FilmSource => ({
  name: "tmdb",
  search: (query) => searchFilms(key, query),
  film: async (id) => (id > 0 ? filmFromTmdb((await tmdb(key, `/movie/${id}`, { language: "en-US" })) as TmdbMovie) : null),
});

/** Typed Films' IDs run down from here, clear of Wikidata's, and still fit the apps' 32-bit numbers. */
const TYPED_BELOW = -1_000_000_000;
export const isTyped = (id: number) => id <= TYPED_BELOW;

/** The same ID for the same words, however they're capitalized or punctuated, so requests for them count together. */
export async function typedFilmId(title: string): Promise<number> {
  // Titles with no Latin letters go by their exact text.
  const text = words(title).join(" ") || title.toLowerCase();
  return TYPED_BELOW - (parseInt((await sha256(text)).slice(0, 12), 16) % 1_000_000_000);
}

const isFilmId = (v: unknown): v is number => Number.isInteger(v) && v !== 0 && Math.abs(v as number) < 2 ** 31;
const isInstallId = (v: unknown): v is string => typeof v === "string" && /^[0-9A-F-]{36}$/i.test(v);

/** The most films one "Your requests" body may ask about. */
const MAX_MINE = 200;

/** Validates a "Your requests" body: { installId, tmdbIds }, the films this install remembers requesting. */
export function parseMine(body: unknown): { installId: string; tmdbIds: number[] } | null {
  const { installId, tmdbIds } = (body ?? {}) as { installId?: unknown; tmdbIds?: unknown };
  if (!isInstallId(installId) || !Array.isArray(tmdbIds) || tmdbIds.length > MAX_MINE || !tmdbIds.every(isFilmId)) return null;
  return { installId, tmdbIds: [...new Set(tmdbIds)] };
}

/** Validates a request body: { installId, tmdbId }. */
export function parseRequest(body: unknown): { installId: string; tmdbId: number } | null {
  const { installId, tmdbId } = (body ?? {}) as { installId?: unknown; tmdbId?: unknown };
  return isInstallId(installId) && isFilmId(tmdbId) ? { installId, tmdbId } : null;
}

/** Validates a request for a film typed in by hand: { installId, title }. */
export function parseTypedRequest(body: unknown): { installId: string; title: string } | null {
  const { installId, title } = (body ?? {}) as { installId?: unknown; title?: unknown };
  if (!isInstallId(installId) || typeof title !== "string") return null;
  const clean = title.replace(/[\p{C}\s]+/gu, " ").trim();
  return clean.length >= 2 && clean.length <= 100 && /[\p{L}\p{N}]/u.test(clean) ? { installId, title: clean } : null;
}

const requestKey = async (tmdbId: number, installId: string) => `req:${tmdbId}:${await sha256(installId)}`;

const ageInDays = (stored: StoredFilm, now: Date) =>
  stored.fetchedAt ? (now.getTime() - Date.parse(stored.fetchedAt)) / DAY : Infinity;

/** Whether stored details are due to be fetched again: they're old, or came from the other source. */
export const needsRefresh = (stored: StoredFilm, now: Date, source: FilmSource["name"] = "tmdb") =>
  stored.source !== "typed" && ((stored.source ?? "tmdb") !== source || ageInDays(stored, now) >= REFRESH_AFTER_DAYS);

const asFilm = ({ fetchedAt: _, source: __, ...film }: StoredFilm): Film => film;

/**
 * A film's details: the stored copy while it's under five months old, otherwise fetched again
 * and stored. If that fails, the stored copy still serves: TMDB's until it's six months old, and
 * without its poster once we've stopped using TMDB. Null when there are no usable details. With
 * `onlyIfStored`, a film that was never stored isn't looked up.
 */
export async function filmDetails(
  kv: KVNamespace,
  source: FilmSource | undefined,
  tmdbId: number,
  { now = new Date(), onlyIfStored = false } = {},
): Promise<Film | null> {
  const stored = await kv.get<StoredFilm>(`film:${tmdbId}`, "json");
  if (stored && !needsRefresh(stored, now, source?.name)) return asFilm(stored);
  if (!stored && onlyIfStored) return null;
  try {
    const film = await source?.film(tmdbId);
    if (source && film) {
      const fromTmdb = source.name === "tmdb";
      const record: StoredFilm = { ...film, fetchedAt: now.toISOString(), ...(fromTmdb ? {} : { source: source.name }) };
      await kv.put(`film:${tmdbId}`, JSON.stringify(record), fromTmdb ? { expirationTtl: KEEP_FOR_DAYS * 86_400 } : undefined);
      return film;
    }
  } catch {
    // Fall back to the stored copy below.
  }
  if (!stored) return null;
  if (stored.source) return asFilm(stored);
  if (ageInDays(stored, now) >= KEEP_FOR_DAYS) return null;
  return source?.name === "wikidata" ? { tmdbId, title: stored.title, year: stored.year, posterUrl: null } : asFilm(stored);
}

const saveRequest = async (kv: KVNamespace, installId: string, tmdbId: number) =>
  kv.put(await requestKey(tmdbId, installId), "", { metadata: { at: new Date().toISOString() } });

/** Records a Film Request, fetching the film's details if they aren't stored or are due a refresh. */
export async function addRequest(kv: KVNamespace, source: FilmSource | undefined, installId: string, tmdbId: number): Promise<Film> {
  const film = await filmDetails(kv, source, tmdbId);
  if (!film) throw new Error(`No details for film ${tmdbId}`);
  await saveRequest(kv, installId, tmdbId);
  return film;
}

/** Records a Film Request for a Typed Film. The first person's spelling is the one kept. */
export async function addTypedRequest(kv: KVNamespace, installId: string, title: string): Promise<Film> {
  const tmdbId = await typedFilmId(title);
  const stored = await kv.get<StoredFilm>(`film:${tmdbId}`, "json");
  const film: Film = stored ? asFilm(stored) : { tmdbId, title, year: null, posterUrl: null };
  if (!stored) await kv.put(`film:${tmdbId}`, JSON.stringify({ ...film, source: "typed" } satisfies StoredFilm));
  await saveRequest(kv, installId, tmdbId);
  return film;
}

export async function withdrawRequest(kv: KVNamespace, installId: string, tmdbId: number) {
  await kv.delete(await requestKey(tmdbId, installId));
}

/**
 * "Your requests": details for the films an install remembers requesting, in its order, leaving
 * out any it hasn't requested here. Each is one KV read, so opening "Your requests" doesn't list
 * every request. Details come through filmDetails, so TMDB's are never older than its terms
 * allow; the apps keep only the IDs.
 */
export async function installRequests(
  kv: KVNamespace,
  source: FilmSource | undefined,
  installId: string,
  tmdbIds: number[],
  { now = new Date() } = {},
): Promise<Film[]> {
  const films = await Promise.all(
    tmdbIds.map(async (tmdbId) =>
      (await kv.get(await requestKey(tmdbId, installId))) === null ? null : filmDetails(kv, source, tmdbId, { now }),
    ),
  );
  return films.filter((film): film is Film => film !== null).map(({ imdbId: _, ...film }) => film);
}

export type RankedFilm = Film & { requests: number; lastAt: string };

/** Counts requests per film, most requested first (ties: most recently requested). */
export function rankFilms(films: Map<number, Film>, requests: { tmdbId: number; at: string }[]): RankedFilm[] {
  const ranked = new Map<number, RankedFilm>();
  for (const { tmdbId, at } of requests) {
    const film = films.get(tmdbId);
    if (!film) continue;
    const entry = ranked.get(tmdbId) ?? { ...film, requests: 0, lastAt: at };
    entry.requests++;
    if (at > entry.lastAt) entry.lastAt = at;
    ranked.set(tmdbId, entry);
  }
  return [...ranked.values()].sort((a, b) => b.requests - a.requests || b.lastAt.localeCompare(a.lastAt));
}

async function listAll<M>(kv: KVNamespace, prefix: string) {
  const keys: { name: string; metadata?: M }[] = [];
  let cursor: string | undefined;
  do {
    const page = await kv.list<M>({ prefix, cursor });
    keys.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return keys;
}

export async function loadRanking(kv: KVNamespace, source: FilmSource | undefined): Promise<RankedFilm[]> {
  const requests = (await listAll<{ at: string }>(kv, "req:")).map(({ name, metadata }) => ({
    tmdbId: Number(name.split(":")[1]),
    at: metadata?.at ?? "",
  }));
  const ids = [...new Set(requests.map((r) => r.tmdbId))];
  const films = new Map<number, Film>();
  await Promise.all(
    ids.map(async (id) => {
      const film = await filmDetails(kv, source, id, { onlyIfStored: true });
      if (film) films.set(id, film);
    }),
  );
  return rankFilms(films, requests);
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const WIKIDATA_CREDIT = `Film details from <a href="https://www.wikidata.org">Wikidata</a>. Images from <a href="https://commons.wikimedia.org">Wikimedia Commons</a>.`;

/** The links and notes under a film's title on the Playhouse's page. */
function filmNotes(f: RankedFilm, date: string, source: FilmSource["name"]): string {
  const link = (url: string, text: string) => `<a href="${escape(url)}">${escape(text)}</a>`;
  return [
    isTyped(f.tmdbId) && "Typed in by hand",
    f.director && escape(f.director),
    f.imdbId && link(`https://www.imdb.com/title/${f.imdbId}/`, "IMDb"),
    source === "tmdb" && f.tmdbId > 0 && link(`https://www.themoviedb.org/movie/${f.tmdbId}`, "TMDB"),
    f.imageCredit && `Image: ${link(f.imageCredit.url, f.imageCredit.text)}`,
    `last requested ${date}`,
  ].filter(Boolean).join(" · ");
}

/** The Playhouse's private page: every requested film, most requested first. */
export function renderRequestsPage(films: RankedFilm[], now: Date, source: FilmSource["name"] = "tmdb"): string {
  const total = films.reduce((n, f) => n + f.requests, 0);
  const date = (iso: string) =>
    new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" });
  const rows = films
    .map(
      (f, i) => `<tr>
<td class="rank">${i + 1}</td>
<td class="poster">${f.posterUrl ? `<img src="${escape(f.posterUrl)}" alt="" width="46" height="69" loading="lazy">` : ""}</td>
<td><strong>${escape(f.title)}</strong>${f.year ? ` <span class="muted">(${escape(f.year)})</span>` : ""}<br>
<span class="links">${filmNotes(f, date(f.lastAt), source)}</span></td>
<td class="count">${f.requests}</td>
</tr>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Film Requests · Ojai Playhouse</title>
<style>
:root{color-scheme:light dark;--muted:#6b6b76;--line:#e4e2dc;--bg:#fbf9f4;--fg:#1d1b26}
@media (prefers-color-scheme:dark){:root{--muted:#a19fae;--line:#2c2a36;--bg:#111018;--fg:#ecebf3}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.4 system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:24px 16px 48px}
h1{margin:0 0 4px;font-size:1.6rem}.muted{color:var(--muted)}
table{width:100%;border-collapse:collapse;margin-top:20px}td{padding:10px 8px;border-bottom:1px solid var(--line);vertical-align:middle}
.rank{color:var(--muted);width:2ch;text-align:right}.poster{width:46px}.poster img{border-radius:4px;display:block;object-fit:contain;background:#888}
.count{font-size:1.4rem;font-weight:700;text-align:right;white-space:nowrap}.links{font-size:.85rem;color:var(--muted)}
a{color:inherit}footer{margin-top:28px;font-size:.8rem;color:var(--muted)}
</style></head><body><main>
<h1>Film Requests</h1>
<p class="muted">${films.length} films, ${total} requests from the app · as of ${escape(now.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Los_Angeles" }))}</p>
${films.length ? `<table>${rows}</table>` : "<p>No requests yet.</p>"}
<footer>Keep this link private: anyone with it can see the list. ${source === "wikidata" ? WIKIDATA_CREDIT : `Film details and posters from <a href="https://www.themoviedb.org">TMDB</a>. ${TMDB_CREDIT}`}</footer>
</main></body></html>`;
}

/** How many of the most requested films the app shows everyone. */
export const TOP_FILMS = 5;

/**
 * The most requested films, for everyone in the app, in order. Counts stay private to the
 * Playhouse, and so do Typed Films, since anyone can type anything.
 */
export function topFilms(ranked: RankedFilm[], limit = TOP_FILMS) {
  return ranked
    .filter((f) => !isTyped(f.tmdbId))
    .slice(0, limit)
    .map(({ tmdbId, title, year, posterUrl, director, imageCredit }) => ({
      tmdbId, title, year, posterUrl, ...(director ? { director } : {}), ...(imageCredit ? { imageCredit } : {}),
    }));
}

// Films from our own copy of Wikidata's film list (docs/adr/0005): static files written by
// src/build-films.ts. Searches never leave the watcher; only the lists they need are fetched.
import { idBucket, pickNode, rank, unpack, words, type IndexFilm, type Packed } from "../src/film-index.ts";
import type { Film, FilmSource } from "./requests.ts";

/** Workers' free plan allows 50 fetches per request; films past this wait for the next one. */
const MAX_FETCHES = 40;
const MANIFEST_FOR = 10 * 60_000;

type Manifest = { nodes: Record<string, number> };
/** Kept between requests while this copy of the watcher runs, as every search needs it. */
let manifest: { url: string; at: number; value: Manifest } | null = null;

/** A file from the film list, or null when there's no such file. */
async function read<T>(url: string): Promise<T | null> {
  // Cloudflare keeps a copy for an hour, so popular searches don't fetch it again.
  const res = await fetch(url, { cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 3600, "300-599": 0 } } } as RequestInit);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Film list responded ${res.status}`);
  return res.json() as Promise<T>;
}

async function readManifest(url: string): Promise<Manifest> {
  if (manifest?.url === url && Date.now() - manifest.at < MANIFEST_FOR) return manifest.value;
  const value = await read<Manifest>(`${url}/manifest.json`);
  if (!value) throw new Error("The film list hasn't been published");
  manifest = { url, at: Date.now(), value };
  return value;
}

export function filmFromIndex(f: IndexFilm): Film {
  return {
    tmdbId: f.id,
    title: f.title,
    year: f.year,
    posterUrl: f.image?.url ?? null,
    ...(f.director ? { director: f.director } : {}),
    ...(f.image ? { imageCredit: { text: f.image.credit, url: f.image.page } } : {}),
    ...(f.imdbId ? { imdbId: f.imdbId } : {}),
  };
}

/** One request's view of the film list: it remembers the files it read and stops before Workers' limit. */
export function wikidataSource(filmsUrl: string): FilmSource {
  const url = filmsUrl.replace(/\/$/, "");
  const buckets = new Map<number, Promise<Packed[] | null>>();
  return {
    name: "wikidata",
    async search(query) {
      const wanted = words(query);
      if (!wanted.length) return [];
      const { nodes } = await readManifest(url);
      const node = pickNode(nodes, wanted);
      const films = node && (await read<Packed[]>(`${url}/w/${node}.json`));
      return films ? rank(films.map(unpack), wanted, 15).map(filmFromIndex) : [];
    },
    async film(id) {
      const n = idBucket(id);
      if (!buckets.has(n)) {
        if (buckets.size >= MAX_FETCHES) return null;
        buckets.set(n, read<Packed[]>(`${url}/id/${n}.json`));
      }
      const found = (await buckets.get(n))?.find((f) => f[0] === id);
      return found ? filmFromIndex(unpack(found)) : null;
    },
  };
}

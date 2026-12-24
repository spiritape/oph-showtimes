// The film list behind Request a Movie when it runs on Wikidata instead of TMDB (docs/adr/0005).
// src/build-films.ts writes it as small static files, and the watcher (worker/wikidata.ts) reads
// only the few a search needs. This file is what both sides agree on.
//
//   manifest.json   { nodes: { <prefix>: how many films it lists } }
//   w/<prefix>.json films with a word starting with the prefix, best known first. A prefix with
//                   too many films lists the best known, and longer prefixes list the rest.
//   id/<n>.json     every film whose ID falls in bucket n, for looking films up by ID

/** An image's address and the credit its license asks for. */
export type IndexImage = { url: string; credit: string; page: string };

export type IndexFilm = {
  /** The film's TMDB ID where Wikidata records one, so requests made on either source count together; otherwise minus its Wikidata number. */
  id: number;
  title: string;
  year: string | null;
  director: string | null;
  /** How many Wikipedias and sister sites cover the film: how well known it is. */
  fame: number;
  /** Other titles people might search by. */
  also: string[];
  image: IndexImage | null;
  imdbId: string | null;
};

/** A film as stored: an array, since the files hold it hundreds of thousands of times. */
export type Packed = [
  number, string, string | 0, string | 0, number, string[] | 0, [string, string, string] | 0, (string | 0)?,
];

export const pack = (f: IndexFilm, { withImdb = false } = {}): Packed => [
  f.id, f.title, f.year ?? 0, f.director ?? 0, f.fame, f.also.length ? f.also : 0,
  f.image ? [f.image.url, f.image.credit, f.image.page] : 0,
  ...(withImdb ? ([f.imdbId ?? 0] as const) : ([] as const)),
];

export const unpack = ([id, title, year, director, fame, also, image, imdbId]: Packed): IndexFilm => ({
  id, title, year: year || null, director: director || null, fame, also: also || [],
  image: image ? { url: image[0], credit: image[1], page: image[2] } : null,
  imdbId: imdbId || null,
});

const LETTERS: Record<string, string> = { ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" };

/** A title's words as people type them: lowercase, without accents or apostrophes, "&" read as "and". */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f'’‘ʻ`´]/g, "")
    .replace(/[ßæœøłđðþı]/g, (c) => LETTERS[c]!)
    .replace(/&/g, " and ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** The words a film is found by: its titles', plus hyphenated words run together ("spiderman"). */
export function searchWords(film: Pick<IndexFilm, "title" | "also">): Set<string> {
  const found = new Set<string>();
  for (const title of [film.title, ...film.also]) {
    for (const word of words(title)) found.add(word);
    for (const joined of title.match(/[^\s-]+(?:-[^\s-]+)+/g) ?? []) {
      const [word, more] = words(joined.replace(/-/g, ""));
      if (word && !more) found.add(word);
    }
  }
  return found;
}

/** The most films one file lists, which keeps each search quick to read. */
export const NODE_SIZE = 1000;
const LONGEST_PREFIX = 12;

/**
 * Splits films, best known first, into the lists written as w/<prefix>.json. Prefixes start at
 * two letters; one-letter words ("M") get a list of their own.
 */
export function buildNodes(films: IndexFilm[], size = NODE_SIZE): Map<string, IndexFilm[]> {
  const nodes = new Map<string, IndexFilm[]>();
  type Entry = { film: IndexFilm; word: string };
  const add = (prefix: string, entries: Entry[]) => {
    const listed = [...new Set(entries.map((e) => e.film))];
    nodes.set(prefix, listed.slice(0, size));
    if (listed.length <= size || prefix.length === 1 || prefix.length >= LONGEST_PREFIX) return;
    split(entries.filter((e) => e.word.length > prefix.length), prefix.length + 1);
  };
  const split = (entries: Entry[], length: number) => {
    const groups = new Map<string, Entry[]>();
    for (const entry of entries) {
      const prefix = entry.word.slice(0, length);
      const group = groups.get(prefix);
      if (group) group.push(entry);
      else groups.set(prefix, [entry]);
    }
    for (const [prefix, group] of groups) add(prefix, group);
  };
  split(films.flatMap((film) => [...searchWords(film)].map((word) => ({ film, word }))), 2);
  return nodes;
}

/** The shortest list that has every film a search could mean, going by its most telling word. Null when nothing can match. */
export function pickNode(nodes: Record<string, number>, query: string[]): string | null {
  const isYear = (word: string) => query.length > 1 && /^(18|19|20)\d\d$/.test(word);
  let best: string | null = null;
  for (const word of query) {
    let prefix = word.slice(0, LONGEST_PREFIX);
    while (prefix.length > 1 && nodes[prefix] === undefined) prefix = prefix.slice(0, -1);
    if (nodes[prefix] === undefined || (word.length > 1 && prefix.length === 1)) {
      if (isYear(word)) continue;
      // No title has a word like this.
      return null;
    }
    // A year narrows a search, but "2001" in a title still beats having nothing to go on.
    if (isYear(word) && best !== null) continue;
    if (best === null || nodes[prefix]! < nodes[best]!) best = prefix;
  }
  return best;
}

const withoutArticle = (title: string[]) => (title.length > 1 && /^(the|an?)$/.test(title[0]!) ? title.slice(1) : title).join(" ");

/** The films matching every word of a search (each may be part-typed, or the film's year), best first. */
export function rank(films: IndexFilm[], query: string[], limit: number): IndexFilm[] {
  const text = query.join(" ");
  const bare = withoutArticle(query);
  const scored: { film: IndexFilm; score: number }[] = [];
  for (const film of films) {
    const own = [...searchWords(film)];
    if (!query.every((q) => (q.length === 4 && q === film.year) || own.some((w) => w.startsWith(q)))) continue;
    const closeness = Math.max(...[film.title, ...film.also].map((title) => {
      const full = words(title);
      if (withoutArticle(full) === bare) return 4;
      if (full.join(" ").startsWith(text) || withoutArticle(full).startsWith(bare)) return 2;
      return full.join(" ").includes(text) ? 1 : 0;
    }));
    scored.push({ film, score: Math.log2(film.fame + 1) + closeness });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.film);
}

const BUCKETS = 512;
/** Which id/<n>.json lists a film. */
export const idBucket = (id: number) => ((id % BUCKETS) + BUCKETS) % BUCKETS;

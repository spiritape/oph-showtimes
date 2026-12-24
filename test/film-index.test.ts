import { afterEach, describe, expect, it, vi } from "vitest";
import { filmImage, type CommonsFile } from "../src/film-images.ts";
import { buildNodes, idBucket, pack, pickNode, rank, searchWords, unpack, words, type IndexFilm } from "../src/film-index.ts";
import { wikidataSource } from "../worker/wikidata.ts";

const film = (id: number, title: string, extra: Partial<IndexFilm> = {}): IndexFilm => ({
  id, title, year: null, director: null, fame: 1, also: [], image: null, imdbId: null, ...extra,
});
/** Best known first, as the build lists them. */
const FILMS = [
  film(238, "The Godfather", { year: "1972", director: "Francis Ford Coppola", fame: 120, imdbId: "tt0068646" }),
  film(240, "The Godfather Part II", { year: "1974", fame: 90 }),
  film(557, "Spider-Man", { year: "2002", fame: 80 }),
  film(832, "M", { year: "1931", fame: 70 }),
  film(194, "Amélie", { year: "2001", fame: 60, also: ["Le Fabuleux Destin d'Amélie Poulain"] }),
  film(1585, "It's a Wonderful Life", { year: "1946", fame: 50 }),
  film(-42, "Godfather", { year: "2022", fame: 3 }),
];
const counts = (nodes: Map<string, IndexFilm[]>) => Object.fromEntries([...nodes].map(([k, v]) => [k, v.length]));
/** Searches the way the watcher does, with lists of at most `size` films. */
function search(query: string, size = 3): string[] {
  const nodes = buildNodes(FILMS, size);
  const node = pickNode(counts(nodes), words(query));
  return node ? rank(nodes.get(node)!, words(query), 15).map((f) => f.title) : [];
}

describe("words", () => {
  it("reads titles the way people type them", () => {
    expect(words("Amélie & the Søn's “Life”")).toEqual(["amelie", "and", "the", "sons", "life"]);
    expect([...searchWords(film(1, "Spider-Man"))]).toEqual(["spider", "man", "spiderman"]);
  });
});

describe("searching the film list", () => {
  it("finds part-typed titles, best match and best known first", () => {
    expect(search("godfat")).toEqual(["The Godfather", "The Godfather Part II", "Godfather"]);
    expect(search("the godfat")).toEqual(["The Godfather", "The Godfather Part II"]);
    expect(search("godfather part")).toEqual(["The Godfather Part II"]);
  });

  it("copes with missing apostrophes, hyphens and accents, and other titles", () => {
    expect(search("its a wonderful")).toEqual(["It's a Wonderful Life"]);
    expect(search("spiderman")).toEqual(["Spider-Man"]);
    expect(search("amelie")).toEqual(["Amélie"]);
    expect(search("fabuleux destin")).toEqual(["Amélie"]);
  });

  it("narrows by year, even for a one-letter title", () => {
    expect(search("godfather 2022")).toEqual(["Godfather"]);
    expect(search("m 1931")).toEqual(["M"]);
  });

  it("finds nothing when no title has the words", () => {
    expect(search("zzz")).toEqual([]);
    expect(search("godfather zzz")).toEqual([]);
  });

  it("keeps lists short, with longer prefixes reaching the films left out", () => {
    const many = Array.from({ length: 50 }, (_, i) => film(i + 1, `Love ${String.fromCharCode(97 + (i % 26))}${i}x`, { fame: 100 - i }));
    const nodes = buildNodes([...many, film(99, "Lovelace", { fame: 0 })], 10);
    expect(Math.max(...[...nodes.values()].map((n) => n.length))).toBe(10);
    expect(nodes.get("lo")!.some((f) => f.id === 99)).toBe(false);
    expect(nodes.get(pickNode(counts(nodes), ["lovela"])!)!.map((f) => f.id)).toEqual([99]);
  });
});

describe("pack", () => {
  it("survives a round trip", () => {
    const full = film(7, "Dune", { year: "1984", also: ["Dune: Part One"], image: { url: "u", credit: "c", page: "p" }, imdbId: "tt1" });
    expect(unpack(JSON.parse(JSON.stringify(pack(full, { withImdb: true }))))).toEqual(full);
    expect(unpack(JSON.parse(JSON.stringify(pack(full))))).toEqual({ ...full, imdbId: null });
  });
});

describe("filmImage", () => {
  const file = (license: string, extra: { title?: string; artist?: string; categories?: string[]; restrictions?: string } = {}): CommonsFile => ({
    title: extra.title ?? "File:Vertigo.jpg",
    categories: extra.categories?.map((title) => ({ title: `Category:${title}` })),
    imageinfo: [{
      thumburl: "https://thumb.wikimedia.org/250px-Vertigo.jpg?utm_source=x",
      descriptionurl: "https://commons.wikimedia.org/wiki/File:Vertigo.jpg",
      extmetadata: {
        LicenseShortName: { value: license },
        ...(extra.artist ? { Artist: { value: extra.artist } } : {}),
        ...(extra.restrictions ? { Restrictions: { value: extra.restrictions } } : {}),
      },
    }],
  });

  it("credits the author where the license asks for it", () => {
    expect(filmImage(file("CC BY-SA 4.0", { artist: '<a href="//x">Pix &amp; Co</a>' }), { isPoster: true })).toEqual({
      url: "https://thumb.wikimedia.org/250px-Vertigo.jpg",
      credit: "Pix & Co, CC BY-SA 4.0",
      page: "https://commons.wikimedia.org/wiki/File:Vertigo.jpg",
    });
    expect(filmImage(file("Public domain", { artist: "Saul Bass" }), { isPoster: true })?.credit).toBe("Public domain");
  });

  it("refuses licenses that aren't clearly open, or that need a credit we don't have", () => {
    for (const license of ["", "Fair use", "CC BY-NC 2.0", "CC BY-ND 2.0", "GFDL"]) {
      expect(filmImage(file(license, { artist: "Someone" }), { isPoster: true })).toBeNull();
    }
    expect(filmImage(file("CC BY 4.0"), { isPoster: true })).toBeNull();
    expect(filmImage({ title: "File:Gone.jpg" }, { isPoster: true })).toBeNull();
  });

  it("uses a plain image only when it's art from the film", () => {
    expect(filmImage(file("CC0", { title: "File:Exorcist steps.jpg" }), { isPoster: false })).toBeNull();
    expect(filmImage(file("CC0", { title: "File:Goonies letras.jpg", categories: ["1985 film logos"] }), { isPoster: false })).not.toBeNull();
  });
});

describe("wikidataSource", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("searches and looks films up from the published files, with image credits", async () => {
    const poster = film(500, "Vertigo", { year: "1958", director: "Alfred Hitchcock", fame: 99, image: { url: "https://i/v.jpg", credit: "Public domain", page: "https://c/v" }, imdbId: "tt0052357" });
    const nodes = buildNodes([poster, ...FILMS]);
    const files: Record<string, unknown> = { "manifest.json": { nodes: counts(nodes) }, [`id/${idBucket(500)}.json`]: [pack(poster, { withImdb: true })] };
    for (const [k, v] of nodes) files[`w/${k}.json`] = v.map((f) => pack(f));
    const fetch = vi.fn(async (url: string) => {
      const body = files[url.replace("https://films.test/", "")];
      return new Response(body ? JSON.stringify(body) : "Not found", { status: body ? 200 : 404 });
    });
    vi.stubGlobal("fetch", fetch);
    const source = wikidataSource("https://films.test/");
    const expected = {
      tmdbId: 500, title: "Vertigo", year: "1958", posterUrl: "https://i/v.jpg", director: "Alfred Hitchcock",
      imageCredit: { text: "Public domain", url: "https://c/v" },
    };
    expect(await source.search("vertig")).toEqual([expected]);
    expect(await source.film(500)).toEqual({ ...expected, imdbId: "tt0052357" });
    expect(await source.film(501)).toBeNull();
    // Looking many films up stays within the free plan's fetches per request.
    for (let id = 1000; id < 1200; id++) await source.film(id);
    expect(fetch.mock.calls.length).toBeLessThan(50);
  });
});

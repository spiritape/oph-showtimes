// Builds Request a Movie's film list from Wikidata into dist-films/ (docs/adr/0005): every film's
// title, year and director, and an openly licensed image where there is one. Run weekly by
// .github/workflows/films.yml. Wikimedia limits how fast its image details can be read, so those
// are carried over from the last published list (FILMS_URL) and only new images are looked up,
// best-known films first, for up to FILMS_IMAGE_MINUTES.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { filmImage, type CommonsFile } from "./film-images.ts";
import { buildNodes, idBucket, pack, type IndexFilm, type IndexImage } from "./film-index.ts";

const OUT = "dist-films";
const FILMS_URL = process.env.FILMS_URL?.replace(/\/$/, "");
const IMAGE_MINUTES = Number(process.env.FILMS_IMAGE_MINUTES || 240);
/** For trying the build out: only films covered by at least this many sites. */
const MIN_FAME = Number(process.env.FILMS_MIN_FAME || 0);
// Wikimedia asks automated clients to say who they are, with somewhere to read about them.
const USER_AGENT = `PlayhouseFilmList/1.0 (${process.env.SITE_URL || "local test build"})`;
const DAY = 86_400_000;
/** Look at an image's license again after this long, in case Commons corrected or removed it. */
const RECHECK_AFTER_DAYS = 180;

/** Fetches from Wikimedia, waiting as long as it asks when it's had enough requests. */
async function wikimedia(url: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      ...init,
      headers: { "User-Agent": USER_AGENT, ...init.headers },
      signal: AbortSignal.timeout(90_000),
    }).catch((err: unknown) => (err instanceof Error ? err : new Error(String(err))));
    if (!(res instanceof Error) && res.ok) return res;
    const problem = res instanceof Error ? res.message : `${res.status}`;
    if (attempt >= 6) throw new Error(`${new URL(url).host} failed ${attempt} times: ${problem}`);
    const asked = res instanceof Error ? 0 : Number(res.headers.get("retry-after")) || 0;
    await sleep((Math.max(asked, 5 * attempt) + 1) * 1000);
  }
}

type Row = Record<string, string>;

async function sparql(query: string): Promise<Row[]> {
  const res = await wikimedia("https://query.wikidata.org/sparql", {
    method: "POST",
    headers: { Accept: "application/sparql-results+json" },
    body: new URLSearchParams({ query }),
  });
  // A query that runs out of time ends with an error in the middle of the JSON, which fails here.
  const { results } = (await res.json()) as { results: { bindings: Record<string, { value: string }>[] } };
  return results.bindings.map((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.value])));
}

const qid = (uri: string) => uri.slice(uri.lastIndexOf("/") + 1);

// Film, television film, animated film, silent film, anime film, documentary film. Not shorts.
const KINDS = ["Q11424", "Q506240", "Q202866", "Q226730", "Q20650540", "Q93204"];
const PORNOGRAPHIC = "Q185529";

/** Films worth listing, best known first: known to TMDB or covered by at least one site. */
async function listFilms(): Promise<{ q: string; fame: number; tmdbId: number | null }[]> {
  const excluded = new Set(
    (await sparql(`SELECT DISTINCT ?i WHERE { ?g wdt:P279* wd:${PORNOGRAPHIC} . { ?i wdt:P136 ?g } UNION { ?i wdt:P31 ?g } }`)).map((r) => qid(r.i!)),
  );
  const films = new Map<string, { q: string; fame: number; tmdbId: number | null }>();
  for (const kind of KINDS) {
    for (const { i, s, t } of await sparql(
      `SELECT ?i ?s ?t WHERE { ?i wdt:P31 wd:${kind} ; wikibase:sitelinks ?s . OPTIONAL { ?i wdt:P4947 ?t } }`,
    )) {
      const q = qid(i!);
      const tmdbId = t && /^\d{1,9}$/.test(t) ? Number(t) : null;
      if (excluded.has(q) || Number(s) < MIN_FAME || (!tmdbId && s === "0")) continue;
      films.set(q, { q, fame: Number(s), tmdbId: tmdbId ?? films.get(q)?.tmdbId ?? null });
    }
  }
  const sorted = [...films.values()].sort((a, b) => b.fame - a.fame || a.q.localeCompare(b.q));
  // Two Wikidata entries can name the same TMDB film; the better-known one keeps the ID.
  const taken = new Set<number>();
  for (const film of sorted) {
    if (film.tmdbId === null) continue;
    if (taken.has(film.tmdbId)) film.tmdbId = null;
    else taken.add(film.tmdbId);
  }
  return sorted;
}

type Details = Omit<IndexFilm, "id" | "fame" | "image"> & { posterFile: string | null; imageFile: string | null };

const fileName = (url: string) => decodeURIComponent(url.slice(url.lastIndexOf("/") + 1)).replace(/_/g, " ");

async function describe(qids: string[]): Promise<Map<string, Details>> {
  const rows = await sparql(`SELECT ?i ?k ?v WHERE { VALUES ?i { ${qids.map((q) => `wd:${q}`).join(" ")} }
    { ?i rdfs:label ?v FILTER(LANG(?v) = "en") BIND("label" AS ?k) }
    UNION { ?i rdfs:label ?v FILTER(LANG(?v) = "mul") BIND("mul" AS ?k) }
    UNION { ?i wdt:P1476 ?v BIND("original" AS ?k) }
    UNION { ?i skos:altLabel ?v FILTER(LANG(?v) = "en") BIND("also" AS ?k) }
    UNION { ?i wdt:P577 ?d BIND(STR(YEAR(?d)) AS ?v) BIND("year" AS ?k) }
    UNION { ?i wdt:P57 ?d . ?d rdfs:label ?v FILTER(LANG(?v) = "en") BIND("director" AS ?k) }
    UNION { ?i wdt:P57 ?d . ?d rdfs:label ?v FILTER(LANG(?v) = "mul") FILTER NOT EXISTS { ?d rdfs:label ?e FILTER(LANG(?e) = "en") } BIND("director" AS ?k) }
    UNION { ?i wdt:P345 ?v BIND("imdb" AS ?k) }
    UNION { ?i wdt:P3383 ?v BIND("poster" AS ?k) }
    UNION { ?i wdt:P18 ?v BIND("image" AS ?k) } }`);
  const facts = new Map<string, Map<string, string[]>>();
  for (const { i, k, v } of rows) {
    if (!v) continue;
    const film = facts.get(qid(i!)) ?? new Map<string, string[]>();
    facts.set(qid(i!), film);
    film.set(k!, [...(film.get(k!) ?? []), v]);
  }
  const details = new Map<string, Details>();
  for (const [q, fact] of facts) {
    const all = (k: string) => [...new Set(fact.get(k) ?? [])];
    const title = all("label")[0] ?? all("mul")[0] ?? all("original")[0];
    if (!title) continue;
    const poster = all("poster")[0];
    const image = all("image")[0];
    details.set(q, {
      title,
      year: all("year").sort()[0] ?? null,
      director: all("director").slice(0, 2).join(", ") || null,
      also: [...new Set([...all("original"), ...all("also")])].filter((t) => t !== title && t.length <= 100).slice(0, 10),
      imdbId: all("imdb").find((id) => /^tt\d+$/.test(id)) ?? null,
      posterFile: poster ? fileName(poster) : null,
      imageFile: image ? fileName(image) : null,
    });
  }
  return details;
}

/** What we know of a Commons file: the image to show, or null when it can't or shouldn't be shown. */
type CheckedImage = { image: IndexImage | null; checked: string };
type Images = Record<string, CheckedImage>;

type CommonsReply = {
  query?: { pages: CommonsFile[]; normalized?: { from: string; to: string }[] };
  continue?: Record<string, string>;
  error?: { info?: string };
};

/** Checks the wanted files' licenses, in order, until time runs out. Keys say whether the file is used as a poster. */
async function checkImages(wanted: string[], known: Images): Promise<Images> {
  const now = Date.now();
  const deadline = now + IMAGE_MINUTES * 60_000;
  const images: Images = {};
  for (const key of wanted) if (known[key]) images[key] = known[key];
  const stale = (key: string) => !known[key] || (now - Date.parse(known[key].checked)) / DAY > RECHECK_AFTER_DAYS;
  // New images first, then ones due another look.
  const due = [...wanted.filter((key) => !known[key]), ...wanted.filter((key) => known[key] && stale(key))];
  let done = 0;
  let failures = 0;
  for (; done < due.length && Date.now() < deadline; done += 50) {
    const batch = due.slice(done, done + 50);
    const params = new URLSearchParams({
      action: "query", format: "json", formatversion: "2",
      prop: "imageinfo|categories", cllimit: "max", clshow: "!hidden", iiprop: "url|extmetadata", iiurlwidth: "250",
      iiextmetadatafilter: "LicenseShortName|Artist|Attribution|Restrictions",
      titles: [...new Set(batch.map((key) => `File:${key.slice(2)}`))].join("|"),
    });
    const files = new Map<string, CommonsFile>();
    const renamed = new Map<string, string>();
    try {
      // Commons lists a limited number of categories at a time, so a batch can take a few replies.
      for (let more: Record<string, string> | undefined = {}; more; ) {
        const res = await wikimedia(`https://commons.wikimedia.org/w/api.php?${new URLSearchParams([...params, ...Object.entries(more)])}`);
        const reply = (await res.json()) as CommonsReply;
        // Busy servers can answer with an error instead of files.
        if (!reply.query) throw new Error(reply.error?.info ?? "no files in Commons' reply");
        for (const { from, to } of reply.query.normalized ?? []) renamed.set(from, to);
        for (const page of reply.query.pages) {
          const known = files.get(page.title);
          files.set(page.title, { ...known, ...page, categories: [...(known?.categories ?? []), ...(page.categories ?? [])] });
        }
        more = reply.continue;
      }
    } catch (err) {
      // The film list is still worth publishing, and the next run picks up the files this one missed.
      console.warn(`::warning::Couldn't check some images: ${err instanceof Error ? err.message : err}`);
      if (++failures >= 3) break;
      continue;
    }
    failures = 0;
    for (const key of batch) {
      const name = `File:${key.slice(2)}`;
      const file = files.get(renamed.get(name) ?? name);
      images[key] = { image: file ? filmImage(file, { isPoster: key.startsWith("p:") }) : null, checked: new Date(now).toISOString() };
    }
    await sleep(1000);
  }
  console.log(`Checked ${Math.min(done, due.length)} of ${due.length} images due; ${wanted.length} wanted.`);
  return images;
}

async function publishedImages(): Promise<Images> {
  if (!FILMS_URL) return {};
  const res = await fetch(`${FILMS_URL}/images.json`).catch(() => null);
  return res?.ok ? ((await res.json()) as Images) : {};
}

const listed = await listFilms();
console.log(`${listed.length} films`);
const BATCH = 4000;
const details = new Map<string, Details>();
const batches = Array.from({ length: Math.ceil(listed.length / BATCH) }, (_, i) => listed.slice(i * BATCH, (i + 1) * BATCH));
await Promise.all(
  [0, 1, 2].map(async () => {
    for (let batch = batches.shift(); batch; batch = batches.shift()) {
      for (const [q, d] of await describe(batch.map((f) => f.q))) details.set(q, d);
    }
  }),
);

const imageKeys = (d: Details) => [d.posterFile && `p:${d.posterFile}`, d.imageFile && `i:${d.imageFile}`].filter((k): k is string => !!k);
const wanted = [...new Set(listed.flatMap(({ q }) => (details.has(q) ? imageKeys(details.get(q)!) : [])))];
const images = await checkImages(wanted, await publishedImages());

const films: IndexFilm[] = listed.flatMap(({ q, fame, tmdbId }) => {
  const d = details.get(q);
  if (!d) return [];
  const image = imageKeys(d).map((key) => images[key]?.image).find((i) => !!i) ?? null;
  return [{ id: tmdbId ?? -Number(q.slice(1)), title: d.title, year: d.year, director: d.director, fame, also: d.also, image, imdbId: d.imdbId }];
});
// A bad day at Wikidata shouldn't replace a good list.
if (!MIN_FAME && films.length < 200_000) throw new Error(`Only ${films.length} films found; keeping the published list`);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(`${OUT}/w`, { recursive: true });
mkdirSync(`${OUT}/id`);
const write = (path: string, data: unknown) => writeFileSync(`${OUT}/${path}`, JSON.stringify(data));
const nodes = buildNodes(films);
for (const [prefix, list] of nodes) write(`w/${prefix}.json`, list.map((f) => pack(f)));
write("manifest.json", { nodes: Object.fromEntries([...nodes].map(([prefix, list]) => [prefix, list.length])) });
const buckets = new Map<number, unknown[]>();
for (const film of films) {
  const n = idBucket(film.id);
  if (!buckets.has(n)) buckets.set(n, []);
  buckets.get(n)!.push(pack(film, { withImdb: true }));
}
for (const [n, list] of buckets) write(`id/${n}.json`, list);
write("images.json", images);
// Without this page, Cloudflare Pages answers a missing file with the home page.
writeFileSync(`${OUT}/404.html`, "Not found");
writeFileSync(`${OUT}/index.html`, "Film list for the Ojai Playhouse app, from Wikidata (CC0) and Wikimedia Commons.");
console.log(`Wrote ${films.length} films in ${nodes.size} lists, ${films.filter((f) => f.image).length} with an image.`);

// The v1 feed contract (docs/adr/0003), shared with the apps. This test writes
// test/fixtures/feed/schedule.v1.json from src/feed.ts, and the iOS and Android
// tests decode that same file and check it against the same cases.json, so the
// three can't quietly drift apart. After changing the feed on purpose, run
// `npx vitest run -u` to rewrite the file, and commit it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderFeed } from "../src/feed.ts";
import { isListed, isSoldOut, LISTED_AFTER_START_MINUTES } from "../src/showtime.ts";
import type { Showtime, Title } from "../src/types.ts";

const cases = JSON.parse(readFileSync(new URL("./fixtures/feed/cases.json", import.meta.url), "utf8"));

const showtime = (id: string, startsAt: string, extra: Partial<Showtime> = {}): Showtime => ({
  id,
  title: "x",
  subtitle: null,
  startsAt,
  category: "film",
  ticketUrl: null,
  rsvpUrl: null,
  livestreamUrl: null,
  price: null,
  imageUrl: null,
  infoHtml: null,
  sourceUrl: null,
  ...extra,
});

const title = (name: string, slug: string, showtimes: Showtime[], extra: Partial<Title> = {}): Title => ({
  key: name.toLowerCase(),
  slug,
  name,
  subtitle: null,
  category: "film",
  isFilm: true,
  year: null,
  director: null,
  runtime: null,
  rating: null,
  starring: null,
  synopsis: null,
  about: [],
  sourceUrl: `https://www.ojaiplayhouse.com/event/${slug}`,
  imageUrl: null,
  livestreamUrl: null,
  showtimes,
  ...extra,
});

const tickets = (id: string) => `https://tickets.example/${id}`;
const rsvp = (id: string) => `https://rsvp.example/${id}`;

/** One of everything the apps treat differently: films and Live Shows, paid, free, sold out, no booking, played. */
const digger = title(
  "Digger",
  "digger",
  [
    showtime("d1", "2026-10-14T02:00:00Z", { price: "$15", ticketUrl: tickets("d1") }),
    showtime("d2", "2026-10-15T06:30:00Z", { price: "$20\nSOLD OUT!", ticketUrl: tickets("d2") }),
  ],
  {
    year: "2026",
    director: "Ann Director",
    runtime: "1hr 30min",
    rating: "R",
    starring: "Ann Dowd",
    synopsis: "A dig.",
    about: [
      { text: "Q&A with the director", highlight: true },
      { text: "A dig.", highlight: false },
    ],
    imageUrl: "https://us-west-2.graphassets.com/abc123/digger",
  },
);
const drBrown = title(
  "Dr. Brown",
  "dr-brown",
  [
    showtime("c1", "2026-10-14T03:00:00Z"),
    showtime("c2", "2026-10-18T03:00:00Z", {
      price: "$150 + fees\nLIMITED TICKETS AVAILABLE AT THE DOOR",
      ticketUrl: tickets("c2"),
    }),
  ],
  { isFilm: false, category: "comedy", synopsis: "A clown." },
);
const amelie = title("Amélie", "amelie", [showtime("f1", "2026-10-16T02:00:00Z", { price: "Free", rsvpUrl: rsvp("f1") })], {
  year: "2001",
  runtime: "2hr 2min",
});
const folkTrio = title("Folk Trio", "folk-trio", [showtime("m1", "2026-10-17T03:00:00Z", { rsvpUrl: rsvp("m1") })], {
  isFilm: false,
  category: "music",
});
const earlier = title("Earlier Film", "earlier-film", [showtime("p1", "2026-10-10T03:00:00Z", { price: "$15", ticketUrl: tickets("p1") })]);

const generatedAt = new Date("2026-10-13T20:00:00Z");
const feed = renderFeed(
  [digger, drBrown, amelie, folkTrio],
  [{ title: earlier, showtime: earlier.showtimes[0]! }],
  "https://ojaishowtimes.com",
  generatedAt,
  new Map([["digger", "https://image.tmdb.org/t/p/w185/digger.jpg"]]),
);

describe("the v1 feed contract", () => {
  it("writes the shared sample feed exactly as src/feed.ts does", async () => {
    await expect(JSON.stringify(feed, null, 2) + "\n").toMatchFileSnapshot("./fixtures/feed/schedule.v1.json");
  });

  it("drops a Showtime from the list as long after it starts as the apps do", () => {
    expect(LISTED_AFTER_START_MINUTES).toBe(cases.rules.listedMinutesAfterStart);
    const all = [...digger.showtimes, ...drBrown.showtimes, ...amelie.showtimes, ...folkTrio.showtimes];
    for (const moment of cases.moments) {
      const now = new Date(moment.now);
      const listed = all
        .filter((s) => isListed(s, now))
        .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
        .map((s) => s.id);
      expect(listed, moment.about).toEqual(moment.listed.everything);
    }
  });

  it("reads sold out from the price text as the apps do", () => {
    for (const c of cases.prices.filter((c: { soldOut: boolean | null }) => c.soldOut === null)) {
      expect(isSoldOut(showtime("x", "2026-10-14T02:00:00Z", { price: c.price })), JSON.stringify(c.price)).toBe(c.isSoldOut);
    }
  });
});

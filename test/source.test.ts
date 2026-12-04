import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readSource } from "../src/source.ts";

const home = readFileSync(new URL("./fixtures/home.html", import.meta.url), "utf8");

describe("readSource", () => {
  it("reads every Showtime from the Source's homepage", () => {
    const showtimes = readSource(home);
    expect(showtimes).toHaveLength(40);
    expect(showtimes[0]).toMatchObject({
      id: "cmsw2r1tm0s9l07mxkhvpyvih",
      title: "The Oldest Person in the World",
      startsAt: "2026-09-27T23:15:00.000Z",
      category: "film",
      ticketUrl: "https://ticketing.uswest.veezi.com/purchase/1071?siteToken=0zv2d2xep31txszrx28cn3r0t4",
      rsvpUrl: null,
      price: "$15/$13.50 (senior 60+)",
      imageUrl: "https://us-west-2.graphassets.com/AjQ6YhqDQQuKSCpFHmA5az/cmsw2og5j0vn207lo6x68u02z",
    });
  });

  it("treats a free screening link as an RSVP", () => {
    const collateral = readSource(home).find((s) => s.title === "Collateral (4k restored)");
    expect(collateral).toMatchObject({
      ticketUrl: null,
      rsvpUrl: "https://www.eventbrite.com/e/1998266653352?aff=oddtdtcreator",
      price: "REGISTRATION REQUIRED",
    });
  });

  it("keeps the Category of non-film Events", () => {
    const comedy = readSource(home).find((s) => s.title === "Melissa Villaseñor - Live!");
    expect(comedy).toMatchObject({ category: "comedy", price: "$35" });
  });

  /** A Source page with one Showtime whose subtitle is `subtitle`, serialized as Nuxt does (devalue). */
  function pageWithSubtitle(subtitle: unknown) {
    const table: unknown[] = [{ data: 1 }, { home: 2 }, { events: 3 }, [4]];
    table.push({ __typename: 5, id: 6, title: 7, eventDate: 8, subtitle: 9 }, "Event", "e1", "Behemoth!", "2026-12-05T00:30:00Z");
    if (subtitle && typeof subtitle === "object") table.push({ __typename: 10, html: 11 }, "RichText", (subtitle as { html: string }).html);
    else table.push(subtitle);
    return `<script type="application/json" id="__NUXT_DATA__">${JSON.stringify(table)}</script>`;
  }

  it("reads a subtitle written as plain text or as rich text", () => {
    expect(readSource(pageWithSubtitle("  With a live score  "))[0]!.subtitle).toBe("With a live score");
    expect(readSource(pageWithSubtitle({ html: "<p>With a live score &amp; Q&amp;A</p>" }))[0]!.subtitle).toBe("With a live score & Q&A");
    expect(readSource(pageWithSubtitle(null))[0]!.subtitle).toBeNull();
  });

  it("leaves out a subtitle that's really a film's write-up, rather than failing", () => {
    const writeUp = {
      html: "<p>Year: 2026<br>Director: Tony Gilroy<br>Running Time: 2hr 4min</p><p>A gifted cellist returns home.</p>",
    };
    expect(readSource(pageWithSubtitle(writeUp))[0]!.subtitle).toBeNull();
    expect(readSource(pageWithSubtitle({ html: `<p>${"A very long line. ".repeat(10)}</p>` }))[0]!.subtitle).toBeNull();
  });

  it("throws when the page has no schedule data", () => {
    expect(() => readSource("<html><body>Maintenance</body></html>")).toThrow(/schedule data/);
  });
});

# Request a Movie can run on our own copy of Wikidata's film list

TMDB's API is free only for non-commercial use, and the theater's official app may not qualify. We asked TMDB for a license and prepared a fallback in case the answer is no. The watcher's `FILM_SOURCE` setting picks the source: `tmdb` (the default) or `wikidata`. Wikidata's data is CC0, so it can be used commercially without a license.

We don't search Wikidata live. It turned away most of our test searches from a shared address with "too many requests", and the watcher shares its addresses with other Cloudflare customers. Instead a weekly GitHub workflow (`src/build-films.ts`) downloads the film list and publishes it as small static files on a second Cloudflare Pages project. The watcher reads one or two of those files per search (`src/film-index.ts`), which stays within the free plan and keeps people's searches on our own service.

Images are only ones Wikidata links on Wikimedia Commons that are public domain, CC0, CC BY or CC BY-SA (`src/film-images.ts`). Posters on Wikipedia itself are there under fair use, so we don't use them. Wikidata's plain "image" is often a photo of the cast or a filming location, so those are used only when their name or categories say they're a poster, logo, still or trailer frame. The apps show each image whole, with its author, license and a link to its Commons page.

## Consequences

- Most films have no image, and the apps show an empty frame for them.
- A film keeps its TMDB ID as its ID when Wikidata records one, so Film Requests made before a switch still count. Other Wikidata films use minus their Wikidata number.
- If a Wikidata film gains a TMDB ID later, its earlier requests stay under the old ID and count separately.
- New and very small films can be missing, so the apps offer to request a title typed in by hand (a Typed Film). Only the Playhouse sees those, since anyone can type anything.
- After a switch, the watcher shows only the title and year of a TMDB film it can't find in the list, until TMDB's six months run out.
- Short films and pornographic films are left out of the list, as are films without an English, default-language or original title.

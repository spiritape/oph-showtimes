// The watcher (docs/adr/0002): reads the Source every 2 minutes and starts the
// GitHub build when the schedule changes; stores Subscribers (browsers and app
// installs, docs/adr/0003) and sends New Title Notifications when the build asks.
import { buildPushHTTPRequest } from "@pushforge/builder";
import type { NewTitleNotification } from "../src/notification.ts";
import {
  addRequest,
  addTypedRequest,
  filmDetails,
  installRequests,
  loadRanking,
  parseMine,
  parseRequest,
  parseTypedRequest,
  renderRequestsPage,
  tmdb,
  tmdbSource,
  topFilms,
  withdrawRequest,
  type FilmSource,
} from "./requests.ts";
import { wikidataSource } from "./wikidata.ts";
import { parsePosterFilms, posters } from "./posters.ts";
import { apnsToken, sendToApp, type ApnsConfig } from "./apns.ts";
import { sha256 } from "./hash.ts";
import {
  addSubscriber,
  parseSubscriber,
  parseUnsubscribe,
  removeSubscriber,
  sendPage,
  type BrowserSubscription,
  type Transports,
} from "./subscribers.ts";
import { fetchSource, readSource } from "../src/source.ts";

export interface Env {
  /** Subscribers under "sub:<hash of endpoint>", plus the last schedule fingerprint. */
  WATCHER: KVNamespace;
  /** Space-separated origins the site is served from; the first is its own domain. */
  SITE_ORIGINS: string;
  GITHUB_REPO: string;
  GITHUB_WORKFLOW: string;
  CONTACT_EMAIL: string;
  GITHUB_TOKEN: string;
  NOTIFY_SECRET: string;
  VAPID_PRIVATE_JWK: string;
  /** The app's bundle ID. */
  APNS_TOPIC: string;
  /** The team's APNs key; until it's set, app installs are skipped. */
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  /** Where Film Requests' films come from: "tmdb" or "wikidata" (docs/adr/0005). */
  FILM_SOURCE?: string;
  /** For FILM_SOURCE "tmdb": searching films, saving their details, and the schedule's posters. */
  TMDB_API_KEY?: string;
  /** For FILM_SOURCE "wikidata": where our film list is published. */
  FILMS_URL?: string;
  /** The private part of the Film Requests page's link: /requests/<secret>. */
  REQUESTS_SECRET?: string;
}

const SCHEDULE_HASH_KEY = "schedule-hash";

/** Where films come from now, or undefined when it isn't set up. */
function filmSource(env: Env): FilmSource | undefined {
  if (env.FILM_SOURCE === "wikidata") return env.FILMS_URL ? wikidataSource(env.FILMS_URL) : undefined;
  return env.TMDB_API_KEY ? tmdbSource(env.TMDB_API_KEY) : undefined;
}

type PushTarget = Parameters<typeof buildPushHTTPRequest>[0]["subscription"];

async function watch(env: Env): Promise<void> {
  const showtimes = readSource(await fetchSource(env.CONTACT_EMAIL));
  // An empty or broken read is the build's problem to report; don't start it for nothing.
  if (showtimes.length === 0) return;
  const hash = await sha256(JSON.stringify(showtimes));
  if (hash === (await env.WATCHER.get(SCHEDULE_HASH_KEY))) return;

  const res = await fetch(
    `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${env.GITHUB_WORKFLOW}/dispatches`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "oph-showtimes-watcher",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ ref: "main", inputs: { force: false } }),
    },
  );
  if (!res.ok) throw new Error(`GitHub responded ${res.status}: ${await res.text()}`);
  await env.WATCHER.put(SCHEDULE_HASH_KEY, hash);
  console.log("Schedule changed; started the build.");
}

function apnsConfig(env: Env): ApnsConfig | null {
  const { APNS_KEY: key, APNS_KEY_ID: keyId, APNS_TEAM_ID: teamId, APNS_TOPIC: topic } = env;
  return key && keyId && teamId ? { key, keyId, teamId, topic } : null;
}

async function sendToBrowser(env: Env, subscription: BrowserSubscription, notification: NewTitleNotification) {
  const request = await buildPushHTTPRequest({
    privateJWK: env.VAPID_PRIVATE_JWK,
    subscription: subscription as unknown as PushTarget,
    message: { payload: notification, adminContact: `mailto:${env.CONTACT_EMAIL}`, options: { ttl: 86_400 } },
  });
  const res = await fetch(request.endpoint, { method: "POST", headers: request.headers, body: request.body });
  // 404 and 410 mean the browser dropped this subscription.
  if (res.status === 404 || res.status === 410) return "gone";
  if (res.ok) return "sent";
  console.error(`Push to ${new URL(request.endpoint).host} failed: ${res.status}`);
  return "failed";
}

/** "app" sends only to app installs, for testing app builds without bothering browser Subscribers. */
type Audience = "everyone" | "app";

/** How to reach each kind of Subscriber for this notification (worker/subscribers.ts). */
async function transports(env: Env, notification: NewTitleNotification, audience: Audience): Promise<Transports> {
  const apns = apnsConfig(env);
  const token = apns && (await apnsToken(apns, Math.floor(Date.now() / 1000)));
  return {
    // Until the APNs key is set, app installs are skipped.
    app: apns && token ? (s) => sendToApp(s, notification, apns, token) : undefined,
    browser: audience === "everyone" ? (s) => sendToBrowser(env, s, notification) : undefined,
  };
}

export default {
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(watch(env));
  },

  async fetch(request, env) {
    const origins = env.SITE_ORIGINS.split(/\s+/);
    const origin = request.headers.get("Origin") ?? "";
    const cors = {
      "Access-Control-Allow-Origin": origins.includes(origin) ? origin : origins[0]!,
      Vary: "Origin",
      "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    const path = url.pathname;
    const source = filmSource(env);
    /** Tells the apps whose credit to show, and whether to offer typing a film in. */
    const sourceName = env.FILM_SOURCE === "wikidata" ? "wikidata" : "tmdb";

    if (request.method === "GET") {
      if (path === "/films/search") {
        const query = url.searchParams.get("q")?.trim() ?? "";
        if (!source) return json({ error: "Film search isn't set up" }, 503);
        if (query.length < 2 || query.length > 100) return json({ films: [], source: sourceName });
        return json({ films: await source.search(query), source: sourceName });
      }
      const filmId = path.match(/^\/films\/(\d{1,10})$/)?.[1];
      if (filmId) {
        // Refreshed details for a requested film. Apps from before /requests/mine use this to keep
        // "Your requests" within TMDB's six months; keep it for them.
        const film = await filmDetails(env.WATCHER, source, Number(filmId), { onlyIfStored: true });
        return film ? json({ film }) : json({ error: "Not found" }, 404);
      }
      if (path === "/requests/top") {
        const films = topFilms(await loadRanking(env.WATCHER, source));
        // A minute's caching keeps busy moments cheap; a new request shows soon after.
        return new Response(JSON.stringify({ films }), {
          headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "public, max-age=60" },
        });
      }
      if (env.REQUESTS_SECRET && path === `/requests/${env.REQUESTS_SECRET}`) {
        const page = renderRequestsPage(await loadRanking(env.WATCHER, source), new Date(), sourceName);
        return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
      }
      return json({ error: "Not found" }, 404);
    }
    if (request.method !== "POST") return json({ error: "Not found" }, 404);

    const body = await request.json().catch(() => null);

    if (path === "/requests/mine") {
      // "Your requests": the apps keep only the films' IDs, so details stay within TMDB's terms here.
      const mine = parseMine(body);
      if (!mine) return json({ error: "Expected { installId, tmdbIds }" }, 400);
      return json({ films: await installRequests(env.WATCHER, source, mine.installId, mine.tmdbIds), source: sourceName });
    }
    if (path === "/requests" || path === "/requests/withdraw") {
      const typed = path === "/requests" ? parseTypedRequest(body) : null;
      if (typed) return json({ film: await addTypedRequest(env.WATCHER, typed.installId, typed.title) });
      const parsed = parseRequest(body);
      if (!parsed) return json({ error: "Expected { installId, tmdbId }" }, 400);
      if (path === "/requests/withdraw") {
        await withdrawRequest(env.WATCHER, parsed.installId, parsed.tmdbId);
        return json({ ok: true });
      }
      if (!source) return json({ error: "Film Requests aren't set up" }, 503);
      return json({ film: await addRequest(env.WATCHER, source, parsed.installId, parsed.tmdbId) });
    }

    if (path === "/subscribe") {
      const subscriber = parseSubscriber(body);
      if (!subscriber) return json({ error: "Not a push subscription" }, 400);
      await addSubscriber(env.WATCHER, subscriber);
      return json({ ok: true });
    }
    if (path === "/unsubscribe") {
      const who = parseUnsubscribe(body);
      if (!who) return json({ error: "Missing endpoint or token" }, 400);
      await removeSubscriber(env.WATCHER, who);
      return json({ ok: true });
    }
    if (path === "/posters") {
      // The build asks for the schedule's posters (worker/posters.ts).
      if (request.headers.get("Authorization") !== `Bearer ${env.NOTIFY_SECRET}`) {
        return json({ error: "Unauthorized" }, 401);
      }
      const films = parsePosterFilms(body);
      if (!films) return json({ error: "Expected { films: [{ key, name, year, director }] }" }, 400);
      // Without TMDB the app shows the Playhouse's own images.
      const key = sourceName === "tmdb" ? env.TMDB_API_KEY : undefined;
      if (!key) return json({ posters: {} });
      return json({ posters: await posters(env.WATCHER, films, (path, params) => tmdb(key, path, params)) });
    }
    if (path === "/notify") {
      if (request.headers.get("Authorization") !== `Bearer ${env.NOTIFY_SECRET}`) {
        return json({ error: "Unauthorized" }, 401);
      }
      const { notification, cursor, audience } = (body ?? {}) as {
        notification?: NewTitleNotification;
        cursor?: string | null;
        audience?: Audience;
      };
      if (!notification?.title || !notification.url) return json({ error: "Missing notification" }, 400);
      const send = await transports(env, notification, audience === "app" ? "app" : "everyone");
      return json(await sendPage(env.WATCHER, send, cursor ?? null));
    }
    return json({ error: "Not found" }, 404);
  },
} satisfies ExportedHandler<Env>;

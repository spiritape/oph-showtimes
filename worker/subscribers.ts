// Subscribers (see CONTEXT.md): browsers and app installs that turned on New
// Title Notifications, kept in the watcher's KV, and sending one notification
// to a page of them at a time.
//
// Stored in KV as "sub:<hash>" with the subscription as metadata (so a page of
// them comes from one list call). Browsers are hashed by their push endpoint,
// app installs by "apns:<token>". These keys are what's already stored: don't
// change them.
//
// How each kind is sent is passed in (Transports), so the watcher's routes and
// the tests choose: Web Push for browsers, APNs for app installs, and later FCM
// for Android. The silent-engine plan drops browsers by deleting their transport.
import type { KVNamespace } from "@cloudflare/workers-types";
import { isAppSubscription, type AppSubscription } from "./apns.ts";
import { sha256 } from "./hash.ts";

const PREFIX = "sub:";
/** Workers' free plan allows 50 outbound requests per invocation. */
export const SUBSCRIBERS_PER_PAGE = 40;

/** A browser's Web Push subscription. */
export type BrowserSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };

/** What's stored for each Subscriber. */
export type Subscriber = BrowserSubscription | { apns: AppSubscription };

export type SendResult = "sent" | "gone" | "failed";

/** How to reach each kind of Subscriber. A kind with no transport is skipped (not configured, or not this audience). */
export type Transports = {
  browser?: (subscription: BrowserSubscription) => Promise<SendResult>;
  app?: (subscription: AppSubscription) => Promise<SendResult>;
};

function isBrowserSubscription(value: unknown): value is BrowserSubscription {
  const s = value as BrowserSubscription;
  return (
    typeof s?.endpoint === "string" &&
    s.endpoint.startsWith("https://") &&
    s.endpoint.length < 1000 &&
    typeof s.keys?.p256dh === "string" &&
    typeof s.keys?.auth === "string"
  );
}

/** A /subscribe body: the app sends { apns: { token, environment } }; browsers send their push subscription. */
export function parseSubscriber(body: unknown): Subscriber | null {
  const app = (body as { apns?: unknown })?.apns;
  if (isAppSubscription(app)) return { apns: { token: app.token, environment: app.environment } };
  if (isBrowserSubscription(body)) return { endpoint: body.endpoint, keys: { p256dh: body.keys.p256dh, auth: body.keys.auth } };
  return null;
}

/** Who to forget, from an /unsubscribe body: { apns: { token } } or { endpoint }. */
export function parseUnsubscribe(body: unknown): { apnsToken: string } | { endpoint: string } | null {
  const { endpoint, apns } = (body ?? {}) as { endpoint?: unknown; apns?: { token?: unknown } };
  if (typeof apns?.token === "string") return { apnsToken: apns.token };
  if (typeof endpoint === "string") return { endpoint };
  return null;
}

const key = async (who: { apnsToken: string } | { endpoint: string }) =>
  PREFIX + (await sha256("apnsToken" in who ? `apns:${who.apnsToken}` : who.endpoint));

const keyOf = (subscriber: Subscriber) =>
  key("apns" in subscriber ? { apnsToken: subscriber.apns.token } : { endpoint: subscriber.endpoint });

/** Adds a Subscriber, or refreshes one that's already there. */
export async function addSubscriber(kv: KVNamespace, subscriber: Subscriber): Promise<void> {
  await kv.put(await keyOf(subscriber), "", { metadata: subscriber });
}

export async function removeSubscriber(kv: KVNamespace, who: { apnsToken: string } | { endpoint: string }): Promise<void> {
  await kv.delete(await key(who));
}

/**
 * Sends to one page of Subscribers, removing the ones their service says are gone for good.
 * Returns a cursor for the next page, or null after the last; the build calls again with it.
 */
export async function sendPage(
  kv: KVNamespace,
  transports: Transports,
  cursor: string | null,
): Promise<{ sent: number; removed: number; failed: number; cursor: string | null }> {
  const page = await kv.list<Subscriber>({ prefix: PREFIX, limit: SUBSCRIBERS_PER_PAGE, cursor: cursor ?? undefined });
  const counts = { sent: 0, removed: 0, failed: 0 };
  await Promise.all(
    page.keys.map(async ({ name, metadata }) => {
      if (!metadata) return;
      const result =
        "apns" in metadata
          ? await transports.app?.(metadata.apns)
          : await transports.browser?.(metadata);
      if (!result) return;
      if (result === "gone") {
        await kv.delete(name);
        counts.removed++;
      } else {
        counts[result]++;
      }
    }),
  );
  return { ...counts, cursor: page.list_complete ? null : page.cursor };
}

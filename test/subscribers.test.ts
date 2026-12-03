import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { KVNamespace } from "@cloudflare/workers-types";
import {
  addSubscriber,
  parseSubscriber,
  parseUnsubscribe,
  removeSubscriber,
  sendPage,
  SUBSCRIBERS_PER_PAGE,
  type BrowserSubscription,
  type SendResult,
  type Subscriber,
} from "../worker/subscribers.ts";

/** Just enough of KV for Subscribers: keys with metadata, listed in order a page at a time. */
function fakeKv() {
  const store = new Map<string, unknown>();
  const kv = {
    put: async (key: string, _value: string, options?: { metadata?: unknown }) => void store.set(key, options?.metadata),
    delete: async (key: string) => void store.delete(key),
    list: async ({ prefix, limit, cursor }: { prefix: string; limit: number; cursor?: string }) => {
      const names = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const keys = names.slice(start, start + limit).map((name) => ({ name, metadata: store.get(name) }));
      const end = start + keys.length;
      return end < names.length ? { keys, list_complete: false, cursor: String(end) } : { keys, list_complete: true };
    },
  };
  return { kv: kv as unknown as KVNamespace, store };
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const token = (n: number) => n.toString(16).padStart(64, "0");
const app = (n: number): Subscriber => ({ apns: { token: token(n), environment: "production" } });
const browser = (n: number): BrowserSubscription => ({
  endpoint: `https://push.example/${n}`,
  keys: { p256dh: "p", auth: "a" },
});

describe("parseSubscriber", () => {
  it("reads an app install's token or a browser's push subscription, and nothing else", () => {
    expect(parseSubscriber({ apns: { token: token(1), environment: "sandbox" } })).toEqual({
      apns: { token: token(1), environment: "sandbox" },
    });
    expect(parseSubscriber({ ...browser(1), extra: true })).toEqual(browser(1));
    expect(parseSubscriber({ apns: { token: "not hex", environment: "production" } })).toBeNull();
    expect(parseSubscriber({ endpoint: "http://insecure.example", keys: { p256dh: "p", auth: "a" } })).toBeNull();
    expect(parseSubscriber(null)).toBeNull();
  });

  it("reads who to forget", () => {
    expect(parseUnsubscribe({ apns: { token: "abc" } })).toEqual({ apnsToken: "abc" });
    expect(parseUnsubscribe({ endpoint: "https://push.example/1" })).toEqual({ endpoint: "https://push.example/1" });
    expect(parseUnsubscribe({})).toBeNull();
  });
});

describe("adding and removing Subscribers", () => {
  it("keeps the keys already stored: browsers by endpoint, app installs by token", async () => {
    const { kv, store } = fakeKv();
    await addSubscriber(kv, app(1));
    await addSubscriber(kv, browser(2));
    expect([...store.keys()].sort()).toEqual(
      [`sub:${sha(`apns:${token(1)}`)}`, `sub:${sha("https://push.example/2")}`].sort(),
    );
    expect(store.get(`sub:${sha(`apns:${token(1)}`)}`)).toEqual(app(1));
  });

  it("removes either kind with only what /unsubscribe is given", async () => {
    const { kv, store } = fakeKv();
    await addSubscriber(kv, { apns: { token: token(1), environment: "sandbox" } });
    await addSubscriber(kv, browser(2));
    await removeSubscriber(kv, { apnsToken: token(1) });
    await removeSubscriber(kv, { endpoint: "https://push.example/2" });
    expect(store.size).toBe(0);
  });
});

describe("sendPage", () => {
  const always = (result: SendResult) => async () => result;

  it("sends to a page at a time, handing back a cursor until the last", async () => {
    const { kv } = fakeKv();
    for (let n = 0; n < SUBSCRIBERS_PER_PAGE + 5; n++) await addSubscriber(kv, app(n));
    const first = await sendPage(kv, { app: always("sent") }, null);
    expect(first).toEqual({ sent: SUBSCRIBERS_PER_PAGE, removed: 0, failed: 0, cursor: String(SUBSCRIBERS_PER_PAGE) });
    expect(await sendPage(kv, { app: always("sent") }, first.cursor)).toEqual({ sent: 5, removed: 0, failed: 0, cursor: null });
  });

  it("removes Subscribers whose service says they're gone, and counts failures", async () => {
    const { kv, store } = fakeKv();
    await addSubscriber(kv, app(1));
    await addSubscriber(kv, app(2));
    await addSubscriber(kv, browser(3));
    const results: Record<string, SendResult> = { [token(1)]: "gone", [token(2)]: "failed" };
    const counts = await sendPage(kv, { app: async (s) => results[s.token]!, browser: always("sent") }, null);
    expect(counts).toEqual({ sent: 1, removed: 1, failed: 1, cursor: null });
    expect(store.has(`sub:${sha(`apns:${token(1)}`)}`)).toBe(false);
    expect(store.size).toBe(2);
  });

  it("skips a kind with no transport: app installs before APNs is set up, browsers when testing an app build", async () => {
    const { kv } = fakeKv();
    await addSubscriber(kv, app(1));
    await addSubscriber(kv, browser(2));
    const reached: string[] = [];
    await sendPage(kv, { browser: async (s) => (reached.push(s.endpoint), "sent") }, null);
    await sendPage(kv, { app: async (s) => (reached.push(s.token), "sent") }, null);
    expect(reached).toEqual(["https://push.example/2", token(1)]);
  });
});

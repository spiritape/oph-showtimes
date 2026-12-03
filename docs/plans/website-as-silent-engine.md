# Plan: the website becomes the silent engine behind the apps

**Goal:** stop running ojaishowtimes.com as a site people browse. It keeps running behind the iPhone and Android apps: it reads the Playhouse schedule, publishes the feed, and sends notifications.

**Status:** saved for later (Dec 2026). Not started.

## Before starting

- **The Android app must be live on Google Play first.** Until then, Android users can see the schedule only on the website.
- Check how many browser Subscribers there are (KV keys `sub:` that aren't APNs). Consider one last notification that points them to the apps.
- Pick the store links for "Get the app" (App Store, Google Play).

## What must keep working (the apps depend on it)

- **`/api/v1/schedule.json`.** Installed apps, widgets and the Watch read this address for years (ADR 0003).
  - Its **`past` list** comes from `pastShowtimes` in `src/build.ts`, the same list the Past page uses. Keep passing it to `renderFeed` after the Past page goes, or the apps lose the played Showtimes at the top of their schedules. The shared feed tests won't catch this: they hand `renderFeed` its past list themselves.
  - **`src/feed.ts` and `src/showtime.ts` stay.** The feed uses the showtime rules (`isListed`, `bookingLink`, `isSoldOut`, `calendarEntry`, `thumbnailUrl`, `categoryLabel`, `titlePath`). Only `googleCalendarUrl` and `calendarStamp` are page-only.
  - **The shared feed tests must still pass** after the build changes: `npx vitest run test/feed-contract.test.ts`. They check the feed against the answer sheet the iOS and Android tests use (`test/fixtures/feed/README.md`).
- **The GitHub build (`update.yml`) and the Cloudflare watcher.** Together they read the Source, detect New Titles and send app notifications (APNs).
- **The Title page addresses `/t/<slug>/`.** These places link to them:
  - Share buttons on iOS (`TitleView.swift`) and Android (`TitleScreen.kt`).
  - Calendar events (`AddToCalendarSheet.swift`, `Links.kt`).
  - Watch Handoff (`WatchShowtimeView.swift`).
  - Notification links (`src/notification.ts`).
- The domain itself.

## Changes

### Build (`src/`)

| File | Change |
|---|---|
| `src/build.ts` | Stop writing the schedule pages, the Past page and the 404 page. Keep reading the Source, the feed, the seen titles, notifications and the state file. Write a simple Title page for each Title and a simple home page. |
| `src/render.ts` | Replace it with one small template: poster, name, showtimes, "Get the app" buttons and an "Open in the app" link (`ojaiplayhouse://title/<slug>`). |
| `src/page-assets.ts`, `src/header-style.ts` | Cut down to the minimal styles for that page, or delete them. |
| `src/notification.ts` | No change. Its links still go to `/t/<slug>/`. |
| `test/render.test.ts`, `test/header-style.test.ts` | Replace with a test for the simple page. |

### Browser-only files (`public/`)

- Delete `sw.js` (browser push) and `manifest.webmanifest` (add to home screen).
- Keep the icons.

### Watcher (`worker/index.ts`)

- Remove browser sign-ups and Web Push sending. App notifications (APNs, and later FCM) stay.
- Remove the `VAPID_*` secrets afterwards.
- Good moment to also do the architecture review's watcher cleanup: move Subscribers into their own module.

### Docs

- ADR 0003: replace "The website stays the primary product" with a new ADR that records this decision.
- `CONTEXT.md`: update the opening description.

## Apps

No code changes needed in iOS or Android.

## Size

About a day of work.

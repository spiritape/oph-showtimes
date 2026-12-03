# The shared feed fixtures

The build (`src/`, the engine behind the apps) writes `api/v1/schedule.json`. The iOS app, the Watch and the Android app all read it (docs/adr/0003). Each one re-implements the same schedule rules in its own language: when a Showtime drops off the list, what counts as sold out, and what the row pill and booking button say. The files in this folder keep those copies in step.

- **schedule.v1.json** is a sample Feed. `test/feed-contract.test.ts` writes it with the real `src/feed.ts`, so it's always the exact shape the build publishes. Never edit it by hand. After changing the feed on purpose, run `npx vitest run -u` and commit the new file.
- **schedule.v1.older.json** is a Feed from an earlier build, without `past`, `posterUrl` or `soldOut`, plus a field the apps don't know yet. Apps keep reading Feeds they saved long ago, so they must still decode it.
- **cases.json** is the answer sheet. At a few moments it says what's listed, how the days group, when the list next changes, and how each Showtime is labelled. It also covers search results and how prices read.

These files are checked by:

- `test/feed-contract.test.ts` (the build)
- `ios/PlayhouseTests/FeedContractTests.swift` (iOS)
- `android/app/src/test/.../FeedContractTest.kt` (Android)

To change a rule, change it in `cases.json` first, then make all three pass.

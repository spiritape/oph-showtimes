import Foundation
import Testing
@testable import Playhouse

// The v1 feed contract, shared with the website build and the Android app: the
// sample Feed src/feed.ts writes, checked against the same answer sheet
// (test/fixtures/feed/README.md). If one of these fails after changing a rule,
// change it in cases.json and in the other two apps as well.

/// A file in test/fixtures/feed at the top of the repo.
func feedFixture(_ name: String) -> URL {
    URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent() // PlayhouseTests
        .deletingLastPathComponent() // ios
        .deletingLastPathComponent() // the repo
        .appending(path: "test/fixtures/feed/\(name)")
}

private let feed = try! Feed.decode(Data(contentsOf: feedFixture("schedule.v1.json")))
nonisolated(unsafe) private let cases = try! JSONSerialization.jsonObject(with: Data(contentsOf: feedFixture("cases.json"))) as! [String: Any]
nonisolated(unsafe) private let moments = cases["moments"] as! [[String: Any]]

private func date(_ text: Any?) -> Date { try! Date(text as! String, strategy: .iso8601) }
private func stamp(_ date: Date) -> String { date.formatted(.iso8601) }

private func ids(_ days: [ScheduleDay]) -> [[String]] {
    days.map { day in
        [String(format: "%04d-%02d-%02d", day.day.year!, day.day.month!, day.day.day!)] + day.showtimes.map(\.id)
    }
}

/// cases.json's `[["2026-10-13", ["d1", "c1"]], …]` in the shape `ids` gives.
private func expectedDays(_ value: Any?) -> [[String]] {
    (value as! [[Any]]).map { [$0[0] as! String] + ($0[1] as! [String]) }
}

private let filters: [String: ScheduleFilter] = [
    "everything": .everything, "films": .films, "liveShows": .liveShows, "free": .free,
]

/// Every Showtime in the Feed, upcoming and past, by ID.
private let everyShowtime: [String: ScheduledShowtime] = Dictionary(
    uniqueKeysWithValues: (feed.titles + (feed.past ?? [])).flatMap { title in
        title.showtimes.map { ($0.id, ScheduledShowtime(title: title, showtime: $0)) }
    }
)

@Test func dropsShowtimesAsLongAfterTheyStartAsTheWebsite() {
    let rules = cases["rules"] as! [String: Any]
    #expect(Showtime.listedAfterStart == TimeInterval(rules["listedMinutesAfterStart"] as! Int * 60))
}

@Test(arguments: moments.indices)
func listsWhatTheWebsiteLists(moment: Int) {
    let moment = moments[moment]
    let now = date(moment["now"])
    for (name, expected) in moment["listed"] as! [String: [String]] {
        #expect(feed.listed(filters[name]!, now: now).map(\.id) == expected, "\(moment["about"]!): \(name)")
    }
    #expect(ids(feed.days(.everything, now: now)) == expectedDays(moment["days"]))
    #expect(feed.listChanges(after: now, within: 24 * 60 * 60).map(stamp) == moment["listChangesWithin24h"] as! [String])
}

@Test(arguments: moments.indices)
func labelsEachShowtimeAsAndroidDoes(moment: Int) {
    let moment = moments[moment]
    let now = date(moment["now"])
    for (id, expected) in moment["showtimes"] as! [String: [String: Any]] {
        let item = everyShowtime[id]!
        let showtime = item.showtime
        let played = showtime.hasPlayed(now: now)
        let context: Comment = "\(moment["about"]!): \(id)"
        #expect(played == expected["played"] as! Bool, context)
        #expect(showtime.rowLabel(played: played) == expected["row"] as! String, context)
        #expect(showtime.isTicketed(played: played) == expected["ticketed"] as! Bool, context)
        #expect(showtime.isFreeRSVP(played: played) == expected["freeRsvp"] as! Bool, context)
        #expect(showtime.booking?.buttonLabel(soldOut: showtime.isSoldOut) == expected["button"] as? String, context)
        #expect(showtime.badge(kind: item.title.kind)?.rawValue == expected["badge"] as? String, context)
    }
}

@Test func runsTheTimelineFromWhatPlayedToWhatsComingUp() {
    for (name, expected) in cases["timeline"] as! [String: Any] {
        #expect(ids(feed.timeline(filters[name]!)) == expectedDays(expected), "\(name)")
    }
}

@Test func opensTheCurrentTitleOrAFinishedOne() {
    for expected in cases["titleToOpen"] as! [[String: Any]] {
        let key = expected["key"] as! String
        let title = (feed.titles + (feed.past ?? [])).first { $0.key == key }!
        #expect(feed.titleToOpen(title).showtimes.map(\.id) == expected["showtimes"] as! [String], "\(key)")
    }
}

@Test func searchesAsAndroidDoes() {
    let search = cases["search"] as! [String: Any]
    let days = feed.days(.everything, now: date(search["now"]))
    for expected in search["cases"] as! [[String: Any]] {
        let query = expected["query"] as! String
        #expect(days.matching(query).flatMap(\.showtimes).map(\.id) == expected["ids"] as! [String], "\(query)")
    }
}

@Test func readsPricesAsTheWebsiteDoes() {
    for expected in cases["prices"] as! [[String: Any]] {
        let showtime = Showtime(id: "x", startsAt: .now, endsAt: .now,
                                price: expected["price"] as? String, soldOut: expected["soldOut"] as? Bool)
        let context: Comment = "\(String(describing: expected["price"]))"
        #expect(showtime.isSoldOut == expected["isSoldOut"] as! Bool, context)
        #expect(showtime.displayPrice == expected["displayPrice"] as? String, context)
    }
}

@Test func readsAKindAddedLaterAsALiveShow() throws {
    var json = try JSONSerialization.jsonObject(with: Data(contentsOf: feedFixture("schedule.v1.json"))) as! [String: Any]
    var titles = json["titles"] as! [[String: Any]]
    titles[0]["kind"] = "somethingNew"
    json["titles"] = titles
    let decoded = try Feed.decode(JSONSerialization.data(withJSONObject: json))
    let rules = cases["rules"] as! [String: Any]
    #expect(decoded.titles[0].kind.rawValue == rules["unknownKindReadsAs"] as! String)
}

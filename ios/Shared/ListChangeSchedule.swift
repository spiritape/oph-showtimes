import SwiftUI

/// For a `TimelineView` showing the schedule: redraws it at each moment what's
/// listed (or how it's labelled) changes, as each Showtime drops off and at
/// midnight in the theater's time zone. Without it, a schedule left open keeps
/// the moment it was drawn and goes stale.
struct ListChangeSchedule: TimelineSchedule {
    let feed: Feed

    func entries(from startDate: Date, mode: TimelineScheduleMode) -> UnfoldFirstSequence<Date> {
        // There's always a midnight within a day, so the sequence never ends.
        sequence(first: startDate) { feed.listChanges(after: $0, within: 24 * 60 * 60).first }
    }
}

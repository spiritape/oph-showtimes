import SwiftUI

/// Shows at a glance whether a Showtime is sold out, free (an RSVP) or needs
/// a ticket. Showtimes with no booking link and not sold out show nothing.
struct BookingBadge: View {
    let showtime: Showtime
    /// Free films are "Free Screening"; free live shows are "Free Event".
    let kind: Title.Kind
    /// For the schedule rows: Sold out and Free Screening, but no ticket icon, since
    /// the row's Tickets pill says that.
    var short = false

    var body: some View {
        switch showtime.badge(kind: kind) {
        case .soldOut:
            Label("Sold out", systemImage: "ticket.fill")
                .font(.caption.weight(.semibold))
                .labelStyle(.titleAndIcon)
                .foregroundStyle(Color.red)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(Color.red.opacity(0.15), in: .capsule)
                .fixedSize()
                .accessibilityLabel("Sold out")
        case .freeScreening:
            free("Free Screening")
        case .freeEvent:
            free("Free Event")
        case .ticketed where !short:
            Image(systemName: "ticket.fill")
                .font(.caption)
                .foregroundStyle(Color.accentColor)
                .accessibilityLabel("Ticketed")
        case .ticketed, nil:
            EmptyView()
        }
    }

    private func free(_ label: String) -> some View {
        Text(label)
            .font(.caption.weight(.semibold))
            .foregroundStyle(Color.softGreen)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Color.softGreen.opacity(0.18), in: .capsule)
            .fixedSize()
            .accessibilityLabel(label)
            .accessibilityHint("RSVP required")
    }
}

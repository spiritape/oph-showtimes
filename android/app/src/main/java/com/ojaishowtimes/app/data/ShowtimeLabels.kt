package com.ojaishowtimes.app.data

import androidx.annotation.StringRes
import com.ojaishowtimes.app.R

// The words the schedule rows and Title pages show for a Showtime, kept out of the screens so
// tests can check them against the iOS app's (ios/Playhouse/ShowtimeLabels.swift) through the
// shared test/fixtures/feed/cases.json.

/** The pill on a schedule row. Says what's behind the row: the Title's page, with its ticket or RSVP buttons when there are any. */
enum class RowLabel(@StringRes val text: Int) {
    Tickets(R.string.row_tickets),
    Rsvp(R.string.row_rsvp),
    Details(R.string.row_details),
}

fun Showtime.rowLabel(played: Boolean): RowLabel = when {
    played || isSoldOut || booking == null -> RowLabel.Details
    // Free ones RSVP; the Free Screening (or Free Event) badge sits by the year.
    booking.free -> RowLabel.Rsvp
    else -> RowLabel.Tickets
}

/** Needs a ticket and can still get one. */
fun Showtime.isTicketed(played: Boolean): Boolean = !played && !isSoldOut && booking != null && !booking.free

/** Free and can still RSVP. */
fun Showtime.isFreeRsvp(played: Boolean): Boolean = !played && !isSoldOut && booking?.free == true

/** The Tickets/RSVP button on a Title page: a string resource, or null to show the booking's own label ("Tickets"). */
@StringRes
fun Showtime.Booking.buttonLabel(soldOut: Boolean): Int? = when {
    soldOut -> R.string.title_soldOut
    free -> R.string.title_rsvpFree
    else -> null
}

/** The badge beside the time (ui/Components.kt BookingBadge, and the widget's mark). */
enum class Badge { SoldOut, FreeScreening, FreeEvent, Ticketed }

/**
 * Sold out wins; free films are a Free Screening and free Live Shows a Free Event; anything else
 * with a booking link needs a ticket. No booking: no badge.
 */
fun Showtime.badge(kind: Title.Kind): Badge? = when {
    isSoldOut -> Badge.SoldOut
    booking == null -> null
    booking.free -> if (kind == Title.Kind.Film) Badge.FreeScreening else Badge.FreeEvent
    else -> Badge.Ticketed
}

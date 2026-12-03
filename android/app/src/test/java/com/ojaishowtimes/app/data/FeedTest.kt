package com.ojaishowtimes.app.data

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File
import java.time.Instant

class FeedTest {
    private val feed = Feed.decode(File(System.getProperty("feedFixtures")!!, "schedule.v1.json").readText())

    @Test
    fun findsTheNextMidnightTheNightTheClocksGoBack() {
        // Midnight to midnight on Sunday, November 1, 2026 is 25 hours in Ojai.
        assertEquals(Instant.parse("2026-11-02T08:00:00Z"), feed.nextChange(Instant.parse("2026-11-01T07:00:00Z")))
    }
}

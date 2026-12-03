package com.ojaishowtimes.app.data

import com.ojaishowtimes.app.R
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File
import java.time.Duration
import java.time.Instant
import javax.xml.parsers.DocumentBuilderFactory

/**
 * The v1 feed contract, shared with the website build and the iOS app: the sample Feed src/feed.ts
 * writes, checked against the same answer sheet (test/fixtures/feed/README.md). If one of these
 * fails after changing a rule, change it in cases.json and in the other two apps as well.
 */
class FeedContractTest {
    private fun fixture(name: String) = File(System.getProperty("feedFixtures")!!, name).readText()

    private val feed = Feed.decode(fixture("schedule.v1.json"))
    private val cases = JSONObject(fixture("cases.json"))

    /** The app's own English words, by string resource: what the screens would show. */
    private val words: Map<String, String> by lazy {
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File(System.getProperty("strings")!!))
        val nodes = doc.getElementsByTagName("string")
        (0 until nodes.length).associate { i ->
            val node = nodes.item(i)
            node.attributes.getNamedItem("name").nodeValue.replace('.', '_') to node.textContent.replace("\\'", "'")
        }
    }

    private fun text(id: Int): String {
        val name = R.string::class.java.fields.first { it.getInt(null) == id }.name
        return words.getValue(name)
    }

    private val filters = mapOf(
        "everything" to ScheduleFilter.Everything,
        "films" to ScheduleFilter.Films,
        "liveShows" to ScheduleFilter.LiveShows,
        "free" to ScheduleFilter.Free,
    )

    private val everyShowtime: Map<String, ScheduledShowtime> =
        (feed.titles + feed.past).flatMap { title -> title.showtimes.map { it.id to ScheduledShowtime(title, it) } }.toMap()

    private fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }
    private fun JSONObject.stringOrNull(key: String): String? = if (isNull(key)) null else getString(key)

    private fun ids(days: List<ScheduleDay>): List<List<String>> = days.map { listOf(it.day.toString()) + it.showtimes.map { s -> s.id } }

    /** cases.json's `[["2026-10-13", ["d1", "c1"]], …]` in the shape [ids] gives. */
    private fun expectedDays(json: JSONArray): List<List<String>> =
        (0 until json.length()).map { json.getJSONArray(it).let { day -> listOf(day.getString(0)) + day.getJSONArray(1).strings() } }

    private fun moments() = cases.getJSONArray("moments").let { all -> (0 until all.length()).map { all.getJSONObject(it) } }

    @Test fun dropsShowtimesAsLongAfterTheyStartAsTheWebsite() {
        assertEquals(cases.getJSONObject("rules").getLong("listedMinutesAfterStart") * 60, Showtime.LISTED_AFTER_START_SECONDS)
    }

    @Test fun listsWhatTheWebsiteLists() {
        for (moment in moments()) {
            val now = Instant.parse(moment.getString("now"))
            val about = moment.getString("about")
            val listed = moment.getJSONObject("listed")
            for (name in listed.keys()) {
                assertEquals("$about: $name", listed.getJSONArray(name).strings(), feed.listed(filters.getValue(name), now).map { it.id })
            }
            assertEquals(about, expectedDays(moment.getJSONArray("days")), ids(feed.grouped(feed.listed(now = now))))
            assertEquals(
                about,
                moment.getJSONArray("listChangesWithin24h").strings(),
                feed.listChanges(now, Duration.ofDays(1)).map { it.toString() },
            )
        }
    }

    @Test fun labelsEachShowtimeAsIosDoes() {
        for (moment in moments()) {
            val now = Instant.parse(moment.getString("now"))
            val showtimes = moment.getJSONObject("showtimes")
            for (id in showtimes.keys()) {
                val expected = showtimes.getJSONObject(id)
                val item = everyShowtime.getValue(id)
                val showtime = item.showtime
                val played = showtime.hasPlayed(now)
                val context = "${moment.getString("about")}: $id"
                assertEquals(context, expected.getBoolean("played"), played)
                assertEquals(context, expected.getString("row"), text(showtime.rowLabel(played).text))
                assertEquals(context, expected.getBoolean("ticketed"), showtime.isTicketed(played))
                assertEquals(context, expected.getBoolean("freeRsvp"), showtime.isFreeRsvp(played))
                val button = showtime.booking?.let { booking -> booking.buttonLabel(showtime.isSoldOut)?.let(::text) ?: booking.label }
                assertEquals(context, expected.stringOrNull("button"), button)
                val badge = showtime.badge(item.title.kind)?.name?.replaceFirstChar { it.lowercase() }
                assertEquals(context, expected.stringOrNull("badge"), badge)
            }
        }
    }

    @Test fun runsTheTimelineFromWhatPlayedToWhatsComingUp() {
        val timeline = cases.getJSONObject("timeline")
        for (name in timeline.keys()) {
            assertEquals(name, expectedDays(timeline.getJSONArray(name)), ids(feed.timeline(filters.getValue(name))))
        }
    }

    @Test fun opensTheCurrentTitleOrAFinishedOne() {
        val all = cases.getJSONArray("titleToOpen")
        for (i in 0 until all.length()) {
            val expected = all.getJSONObject(i)
            val title = feed.title(expected.getString("key"))!!
            assertEquals(expected.getString("key"), expected.getJSONArray("showtimes").strings(), feed.titleToOpen(title).showtimes.map { it.id })
        }
    }

    @Test fun searchesAsIosDoes() {
        val search = cases.getJSONObject("search")
        val days = feed.grouped(feed.listed(now = Instant.parse(search.getString("now"))))
        val all = search.getJSONArray("cases")
        for (i in 0 until all.length()) {
            val expected = all.getJSONObject(i)
            val query = expected.getString("query")
            assertEquals(query, expected.getJSONArray("ids").strings(), days.matching(query).flatMap { it.showtimes }.map { it.id })
        }
    }

    @Test fun readsPricesAsTheWebsiteDoes() {
        val all = cases.getJSONArray("prices")
        for (i in 0 until all.length()) {
            val expected = all.getJSONObject(i)
            val price = expected.stringOrNull("price")
            val soldOut = if (expected.isNull("soldOut")) null else expected.getBoolean("soldOut")
            val showtime = Showtime("x", Instant.EPOCH, Instant.EPOCH, price, null, soldOut)
            assertEquals(price, expected.getBoolean("isSoldOut"), showtime.isSoldOut)
            assertEquals(price, expected.stringOrNull("displayPrice"), showtime.displayPrice)
        }
    }

    @Test fun readsAKindAddedLaterAsALiveShow() {
        val json = JSONObject(fixture("schedule.v1.json"))
        json.getJSONArray("titles").getJSONObject(0).put("kind", "somethingNew")
        val expected = cases.getJSONObject("rules").getString("unknownKindReadsAs")
        assertEquals(expected, Feed.decode(json.toString()).titles[0].kind.name.replaceFirstChar { it.lowercase() })
    }

    @Test fun readsFeedsSavedByAnEarlierBuild() {
        val older = Feed.decode(fixture("schedule.v1.older.json"))
        assertEquals(listOf("Digger", "Dr. Brown"), older.titles.map { it.name })
        assertEquals(Title.Kind.LiveShow, older.titles[1].kind)
        assertEquals(emptyList<Title>(), older.past)
        assertNull(older.titles[0].posterUrl)
        assertNull(older.titles[0].showtimes[0].soldOut)
        assertEquals(listOf(AboutParagraph("A clown.", false)), older.titles[1].aboutParagraphs)
        assertEquals(Instant.parse("2026-10-15T06:30:00Z"), older.titles[0].showtimes[1].startsAt)
    }
}

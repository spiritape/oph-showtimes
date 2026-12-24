package com.ojaishowtimes.app.data

import android.content.Context
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ojaishowtimes.app.R
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Where film search results come from. The watcher decides (docs/adr/0005) and says so in its replies. */
enum class FilmSource { TMDB, WIKIDATA }

/** The credit an openly licensed image needs, and the page with its full details. */
data class ImageCredit(val text: String, val url: String)

/**
 * A film as found by search or remembered in "Your requests". [tmdbId] is its ID with the
 * watcher: TMDB's where there is one, otherwise a negative number.
 */
data class Film(
    val tmdbId: Int,
    val title: String,
    val year: String?,
    val posterUrl: String?,
    val director: String? = null,
    val imageCredit: ImageCredit? = null,
) {
    companion object {
        fun decode(json: JSONObject) = Film(
            json.getInt("tmdbId"), json.getString("title"), json.str("year"), json.str("posterUrl"), json.str("director"),
            json.optJSONObject("imageCredit")?.let { ImageCredit(it.getString("text"), it.getString("url")) },
        )
    }
}

/**
 * Film Requests (see CONTEXT.md; ios/Playhouse/FilmRequests.swift): searching films and
 * requesting the ones someone would like the Playhouse to show. Only the Playhouse sees
 * what others asked for. This install remembers which films it requested, and that list is the
 * record; "Your requests" gets their details from the watcher, which keeps TMDB's details within
 * its terms.
 */
class FilmRequests(private val context: Context) {
    private val prefs = context.getSharedPreferences("filmRequests", Context.MODE_PRIVATE)

    var results by mutableStateOf<List<Film>>(emptyList())
        private set
    var isSearching by mutableStateOf(false)
        private set
    /** This install's requests with their details, most recent first. Not saved: TMDB's details stay with the watcher. */
    var mine by mutableStateOf<List<Film>>(emptyList())
        private set
    /** Which films this install requested, most recent first: enough to mark search results. */
    var requestedIds by mutableStateOf(loadRequestedIds())
        private set
    var isLoadingMine by mutableStateOf(false)
        private set
    /** The last try at loading "Your requests" didn't reach the watcher. */
    var couldntLoadMine by mutableStateOf(false)
        private set
    /** Films with a request or withdrawal on its way to the watcher. */
    var pending by mutableStateOf<Set<Int>>(emptySet())
        private set
    var isSendingTyped by mutableStateOf(false)
        private set
    /**
     * Whose films these are, as the watcher last said: decides the credit shown, and whether
     * someone can type in a film the search doesn't have.
     */
    var source by mutableStateOf(if (prefs.getString("source", null) == "wikidata") FilmSource.WIKIDATA else FilmSource.TMDB)
        private set
    var message by mutableStateOf<String?>(null)

    /** Counts this install once per film; random, and not tied to the person. */
    private val installId: String = prefs.getString("installId", null)
        ?: UUID.randomUUID().toString().uppercase().also { prefs.edit().putString("installId", it).apply() }

    fun isRequested(film: Film) = film.tmdbId in requestedIds

    /** Asks the watcher whose films it's using, for the credits. Keeps the last answer if it can't be reached. */
    suspend fun loadSource() {
        try {
            updateSource(JSONObject(Http.get("$WATCHER/films/search")))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // The last answer stands.
        }
    }

    private fun updateSource(reply: JSONObject) {
        val name = reply.str("source") ?: "tmdb"
        source = if (name == "wikidata") FilmSource.WIKIDATA else FilmSource.TMDB
        prefs.edit().putString("source", name).apply()
    }

    /**
     * "Your requests" with fresh details from the watcher (worker/requests.ts installRequests).
     */
    suspend fun loadMine() {
        // Nothing requested: nothing to ask for.
        if (requestedIds.isEmpty()) {
            mine = emptyList()
            loadSource()
            return
        }
        isLoadingMine = true
        try {
            val body = JSONObject().put("installId", installId).put("tmdbIds", JSONArray(requestedIds))
            val reply = JSONObject(Http.postJson("$WATCHER/requests/mine", body.toString()))
            updateSource(reply)
            val fetched = reply.getJSONArray("films").objects().map(Film::decode)
            // The saved IDs decide what's listed, as they stand now: the watcher can take a minute
            // to see a request or withdrawal, and one may have been made while this loaded. Fresh
            // details win; a film the watcher left out keeps the details it already had here.
            val details = (mine + fetched).associateBy { it.tmdbId }
            mine = requestedIds.mapNotNull { details[it] }
            couldntLoadMine = false
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            couldntLoadMine = true
        } finally {
            isLoadingMine = false
        }
    }

    suspend fun search(query: String) {
        val trimmed = query.trim()
        if (trimmed.length < 2) {
            results = emptyList()
            return
        }
        isSearching = true
        try {
            val url = Uri.parse("$WATCHER/films/search").buildUpon().appendQueryParameter("q", trimmed).build().toString()
            val reply = JSONObject(Http.get(url))
            updateSource(reply)
            results = reply.getJSONArray("films").objects().map(Film::decode)
        } catch (e: CancellationException) {
            // A newer search replaced this one.
            throw e
        } catch (e: Exception) {
            message = context.getString(R.string.request_searchError)
        } finally {
            isSearching = false
        }
    }

    suspend fun request(film: Film) {
        if (isRequested(film) || film.tmdbId in pending) return
        pending = pending + film.tmdbId
        try {
            post("requests", film)
            mine = listOf(film) + mine
            requestedIds = listOf(film.tmdbId) + requestedIds
            save()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            message = context.getString(R.string.request_sendError)
        } finally {
            pending = pending - film.tmdbId
        }
    }

    /** Requests a film the search doesn't have, by the title someone typed. True once it's sent. */
    suspend fun requestTyped(title: String): Boolean {
        if (isSendingTyped) return false
        isSendingTyped = true
        try {
            val reply = Http.postJson("$WATCHER/requests", JSONObject().put("installId", installId).put("title", title).toString())
            val film = Film.decode(JSONObject(reply).getJSONObject("film"))
            if (!isRequested(film)) {
                mine = listOf(film) + mine
                requestedIds = listOf(film.tmdbId) + requestedIds
                save()
            }
            return true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            message = context.getString(R.string.request_sendError)
            return false
        } finally {
            isSendingTyped = false
        }
    }

    suspend fun withdraw(film: Film) {
        pending = pending + film.tmdbId
        try {
            post("requests/withdraw", film)
            mine = mine.filterNot { it.tmdbId == film.tmdbId }
            requestedIds = requestedIds - film.tmdbId
            save()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            message = context.getString(R.string.request_withdrawError)
        } finally {
            pending = pending - film.tmdbId
        }
    }

    /** What a friend reads when someone shares a film they requested, above a link to ojaiplayhouse.com. */
    fun shareMessage(film: Film): String =
        context.getString(R.string.request_shareMessage, film.title, film.year?.let { " ($it)" } ?: "")

    private suspend fun post(path: String, film: Film) {
        Http.postJson("$WATCHER/$path", JSONObject().put("installId", installId).put("tmdbId", film.tmdbId).toString())
    }

    private fun loadRequestedIds(): List<Int> {
        prefs.getString("requestedIds", null)?.let { saved ->
            return runCatching { JSONArray(saved).let { ids -> (0 until ids.length()).map { ids.getInt(it) } } }.getOrDefault(emptyList())
        }
        // The first build saved the films themselves; keep their IDs and drop TMDB's details.
        val old = runCatching { JSONArray(prefs.getString("mine", "[]")).objects().map { it.getInt("tmdbId") } }.getOrDefault(emptyList())
        prefs.edit().remove("mine").remove("fetchedAt").putString("requestedIds", JSONArray(old).toString()).apply()
        return old
    }

    private fun save() {
        prefs.edit().putString("requestedIds", JSONArray(requestedIds).toString()).apply()
    }

    companion object {
        const val WATCHER = "https://oph-showtimes-watcher.spiritapes.workers.dev"
        const val TMDB_URL = "https://www.themoviedb.org"
    }
}

import Foundation
import Observation

/// TMDB, where film search results and posters come from.
enum TMDB {
    /// The notice TMDB's API terms ask for, alongside its logo.
    static let credit = "This app uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB."
    static let website = URL(string: "https://www.themoviedb.org")!
}

/// A film from TMDB, as found by search or remembered in "Your requests".
struct Film: Codable, Hashable, Identifiable, Sendable {
    var tmdbId: Int
    var title: String
    var year: String?
    var posterUrl: URL?
    var id: Int { tmdbId }
}

extension Film {
    /// What a friend reads when someone shares a film they requested, above a link to ojaiplayhouse.com.
    var shareMessage: String {
        "I requested that the Ojai Playhouse screens \(title)\(year.map { " (\($0))" } ?? ""). Make your requests on the Playhouse App!"
    }
}

/// Film Requests (see CONTEXT.md): searching films and requesting the ones
/// someone would like the Playhouse to show. Only the Playhouse sees what others
/// asked for. "Your requests" comes from the watcher, which keeps TMDB's details
/// within its terms; this install remembers only which films it requested.
@MainActor @Observable
final class FilmRequests {
    static let shared = FilmRequests()

    private(set) var results: [Film] = []
    private(set) var isSearching = false
    /// This install's requests, most recent first, as the watcher last sent them. Not saved:
    /// TMDB's details stay with the watcher (worker/requests.ts installRequests).
    private(set) var mine: [Film] = []
    /// Which films this install requested, most recent first: enough to mark search results.
    private(set) var requestedIds: [Int] {
        didSet { UserDefaults.standard.set(requestedIds, forKey: "filmRequestIds") }
    }
    private(set) var isLoadingMine = false
    /// The last try at loading "Your requests" didn't reach the watcher.
    private(set) var couldntLoadMine = false
    /// Films with a request or withdrawal on its way to the watcher.
    private(set) var pending: Set<Int> = []
    var message: String?

    /// Counts this install once per film; random, and not tied to the person.
    private let installId: String

    init() {
        let defaults = UserDefaults.standard
        if let id = defaults.string(forKey: "installId") {
            installId = id
        } else {
            installId = UUID().uuidString
            defaults.set(installId, forKey: "installId")
        }
        if let saved = defaults.array(forKey: "filmRequestIds") as? [Int] {
            requestedIds = saved
        } else {
            // Builds before 17 saved the films themselves; keep their IDs and drop TMDB's details.
            let old = defaults.data(forKey: "filmRequests").flatMap { try? JSONDecoder().decode([Film].self, from: $0) } ?? []
            requestedIds = old.map(\.tmdbId)
            defaults.removeObject(forKey: "filmRequests")
            defaults.removeObject(forKey: "filmRequestsFetchedAt")
        }
    }

    func isRequested(_ film: Film) -> Bool { requestedIds.contains(film.tmdbId) }

    /// "Your requests" from the watcher, with fresh details. The watcher is the record of what
    /// this install asked for, so its answer replaces the saved IDs.
    func loadMine() async {
        // Nothing requested: nothing to ask for.
        guard !requestedIds.isEmpty else { mine = []; return }
        isLoadingMine = true
        defer { isLoadingMine = false }
        do {
            let data = try await Watcher.post("requests/mine", json: JSONEncoder().encode(InstallBody(installId: installId)))
            mine = try JSONDecoder().decode(SearchResponse.self, from: data).films
            requestedIds = mine.map(\.tmdbId)
            couldntLoadMine = false
        } catch {
            couldntLoadMine = true
        }
    }

    func search(_ query: String) async {
        let query = query.trimmingCharacters(in: .whitespaces)
        guard query.count >= 2 else { results = []; return }
        isSearching = true
        defer { isSearching = false }
        var url = Watcher.url.appending(path: "films/search")
        url.append(queryItems: [URLQueryItem(name: "q", value: query)])
        do {
            let (data, response) = try await URLSession.shared.data(from: url)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
            results = try JSONDecoder().decode(SearchResponse.self, from: data).films
        } catch is CancellationError {
            // A newer search replaced this one.
        } catch {
            if !Task.isCancelled { message = "Couldn't search right now. Please try again." }
        }
    }

    func request(_ film: Film) async {
        guard !isRequested(film), !pending.contains(film.tmdbId) else { return }
        pending.insert(film.tmdbId)
        defer { pending.remove(film.tmdbId) }
        do {
            try await post("requests", film)
            mine.insert(film, at: 0)
            requestedIds.insert(film.tmdbId, at: 0)
        } catch {
            message = "Couldn't send your request. Please try again."
        }
    }

    func withdraw(_ film: Film) async {
        pending.insert(film.tmdbId)
        defer { pending.remove(film.tmdbId) }
        do {
            try await post("requests/withdraw", film)
            mine.removeAll { $0.tmdbId == film.tmdbId }
            requestedIds.removeAll { $0 == film.tmdbId }
        } catch {
            message = "Couldn't withdraw your request. Please try again."
        }
    }

    private struct SearchResponse: Decodable { var films: [Film] }
    private struct InstallBody: Encodable { var installId: String }
    private struct RequestBody: Encodable { var installId: String; var tmdbId: Int }

    private func post(_ path: String, _ film: Film) async throws {
        try await Watcher.post(path, json: JSONEncoder().encode(RequestBody(installId: installId, tmdbId: film.tmdbId)))
    }
}

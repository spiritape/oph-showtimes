import Foundation
import Observation

/// Where film search results come from. The watcher decides (docs/adr/0005) and says so in its replies.
enum FilmSource: String, Codable {
    case tmdb, wikidata
}

/// TMDB, where film search results and posters come from unless the watcher says otherwise.
enum TMDB {
    /// The notice TMDB's API terms ask for, alongside its logo.
    static let credit = "This app uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB."
    static let website = URL(string: "https://www.themoviedb.org")!
}

/// Wikidata and Wikimedia Commons, where films and their images come from when TMDB isn't used.
enum Wikidata {
    static let credit = "Film details from Wikidata. Images from Wikimedia Commons."
}

/// A film as found by search or remembered in "Your requests".
struct Film: Codable, Hashable, Identifiable, Sendable {
    /// The film's ID with the watcher: TMDB's where there is one, otherwise a negative number.
    var tmdbId: Int
    var title: String
    var year: String?
    var posterUrl: URL?
    var director: String?
    var imageCredit: ImageCredit?
    var id: Int { tmdbId }
    /// Openly licensed images come in any shape, and are shown whole. TMDB's posters fill their frame.
    var showsWholeImage: Bool { imageCredit != nil }

    /// The credit an openly licensed image needs, and the page with its full details.
    struct ImageCredit: Codable, Hashable, Sendable {
        var text: String
        var url: URL
    }
}

extension Film {
    /// What a friend reads when someone shares a film they requested, above a link to ojaiplayhouse.com.
    var shareMessage: String {
        "I requested that the Ojai Playhouse screens \(title)\(year.map { " (\($0))" } ?? ""). Make your requests on the Playhouse App!"
    }
}

/// Film Requests (see CONTEXT.md): searching films and requesting the ones
/// someone would like the Playhouse to show. Only the Playhouse sees what others
/// asked for. This install remembers which films it requested, and that list is
/// the record; "Your requests" gets their details from the watcher, which keeps
/// TMDB's details within its terms.
@MainActor @Observable
final class FilmRequests {
    static let shared = FilmRequests()

    private(set) var results: [Film] = []
    private(set) var isSearching = false
    /// Whose films these are, as the watcher last said: decides the credit shown, and whether
    /// someone can type in a film the search doesn't have.
    private(set) var source: FilmSource {
        didSet { UserDefaults.standard.set(source.rawValue, forKey: "filmSource") }
    }
    /// This install's requests with their details, most recent first. Not saved: TMDB's
    /// details stay with the watcher (worker/requests.ts installRequests).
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
    private(set) var isSendingTyped = false
    var message: String?

    /// Counts this install once per film; random, and not tied to the person.
    private let installId: String

    init() {
        let defaults = UserDefaults.standard
        source = defaults.string(forKey: "filmSource").flatMap(FilmSource.init) ?? .tmdb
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
            // didSet doesn't run in init, so save them here.
            defaults.set(requestedIds, forKey: "filmRequestIds")
            defaults.removeObject(forKey: "filmRequests")
            defaults.removeObject(forKey: "filmRequestsFetchedAt")
        }
    }

    func isRequested(_ film: Film) -> Bool { requestedIds.contains(film.tmdbId) }

    /// Asks the watcher whose films it's using, for the credits. Keeps the last answer if it can't be reached.
    func loadSource() async {
        guard let (data, _) = try? await URLSession.shared.data(from: Watcher.url.appending(path: "films/search")),
              let reply = try? JSONDecoder().decode(SearchResponse.self, from: data) else { return }
        update(from: reply)
    }

    private func update(from reply: SearchResponse) {
        let latest = reply.source ?? .tmdb
        if latest != source { source = latest }
    }

    /// "Your requests" with fresh details from the watcher.
    func loadMine() async {
        // Nothing requested: nothing to ask for.
        guard !requestedIds.isEmpty else {
            mine = []
            await loadSource()
            return
        }
        isLoadingMine = true
        defer { isLoadingMine = false }
        do {
            let body = MineBody(installId: installId, tmdbIds: requestedIds)
            let data = try await Watcher.post("requests/mine", json: JSONEncoder().encode(body))
            let reply = try JSONDecoder().decode(SearchResponse.self, from: data)
            update(from: reply)
            let fetched = reply.films
            // The saved IDs decide what's listed, as they stand now: the watcher can take a minute
            // to see a request or withdrawal, and one may have been made while this loaded. Fresh
            // details win; a film the watcher left out keeps the details it already had here.
            let details = Dictionary((fetched + mine).map { ($0.tmdbId, $0) }, uniquingKeysWith: { fresh, _ in fresh })
            mine = requestedIds.compactMap { details[$0] }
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
            let reply = try JSONDecoder().decode(SearchResponse.self, from: data)
            update(from: reply)
            results = reply.films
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

    /// Requests a film the search doesn't have, by the title someone typed. True once it's sent.
    func requestTyped(_ title: String) async -> Bool {
        guard !isSendingTyped else { return false }
        isSendingTyped = true
        defer { isSendingTyped = false }
        do {
            let data = try await Watcher.post("requests", json: JSONEncoder().encode(TypedBody(installId: installId, title: title)))
            let film = try JSONDecoder().decode(TypedResponse.self, from: data).film
            if !isRequested(film) {
                mine.insert(film, at: 0)
                requestedIds.insert(film.tmdbId, at: 0)
            }
            return true
        } catch {
            message = "Couldn't send your request. Please try again."
            return false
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

    private struct SearchResponse: Decodable { var films: [Film]; var source: FilmSource? }
    private struct TypedBody: Encodable { var installId: String; var title: String }
    private struct TypedResponse: Decodable { var film: Film }
    private struct MineBody: Encodable { var installId: String; var tmdbIds: [Int] }
    private struct RequestBody: Encodable { var installId: String; var tmdbId: Int }

    private func post(_ path: String, _ film: Film) async throws {
        try await Watcher.post(path, json: JSONEncoder().encode(RequestBody(installId: installId, tmdbId: film.tmdbId)))
    }
}

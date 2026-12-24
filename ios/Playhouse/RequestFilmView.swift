import SwiftUI

/// "Request a Movie": search for a film and request it. Shows this install's
/// own requests when the search is empty, each with a button to share it by
/// text; nobody sees anyone else's.
struct RequestFilmView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var requests = FilmRequests.shared
    @State private var query = ""
    @FocusState private var searchFocused: Bool
    /// A film whose checkmark was tapped, waiting for "Withdraw" to be confirmed.
    @State private var confirmingWithdraw: Film?
    @State private var editMode = EditMode.inactive

    var body: some View {
        NavigationStack {
            List {
                Group {
                    // Out of the way while searching, so results show above the keyboard.
                    if !searchFocused && query.isEmpty { intro }
                    Section { searchField }
                    if query.trimmingCharacters(in: .whitespaces).count < 2 {
                        if !requests.mine.isEmpty || !requests.requestedIds.isEmpty {
                            Section {
                                if requests.mine.isEmpty {
                                    // Coming from the watcher, which keeps the films' details.
                                    if requests.isLoadingMine {
                                        ProgressView().frame(maxWidth: .infinity)
                                    } else if requests.couldntLoadMine {
                                        Text("Couldn't load your requests right now.").foregroundStyle(.secondary)
                                    }
                                }
                                ForEach(requests.mine) { film in
                                    CompactFilmRow(film: film) { confirmingWithdraw = film }
                                }
                                // Swipe left, or tap Edit for the red minus buttons.
                                .onDelete { offsets in
                                    let films = offsets.map { requests.mine[$0] }
                                    Task { for film in films { await requests.withdraw(film) } }
                                }
                            } header: {
                                HStack {
                                    Text("Your requests")
                                    Spacer()
                                    if !requests.mine.isEmpty {
                                        Button(editMode.isEditing ? "Done" : "Edit") {
                                            withAnimation { editMode = editMode.isEditing ? .inactive : .active }
                                        }
                                        .font(.subheadline.weight(.semibold))
                                        .textCase(nil)
                                    }
                                }
                            }
                        }
                    } else if requests.results.isEmpty {
                        Section {
                            if requests.isSearching {
                                ProgressView().frame(maxWidth: .infinity)
                            } else {
                                Text("No films found.").foregroundStyle(.secondary)
                            }
                        }
                    } else {
                        Section {
                            ForEach(requests.results) { film in
                                FilmRow(film: film) { requestButton(film) }
                            }
                        }
                    }
                    if canType { typedSection }
                    Section {
                    } footer: {
                        credits
                    }
                }
                .listRowBackground(Color.appGroupedSurface)
            }
            .appGroupedBackground()
            .scrollDismissesKeyboard(.immediately)
            .animation(.default, value: searchFocused)
            // "Your requests", fresh from the watcher each time.
            .task { await requests.loadMine() }
            .task(id: query) {
                // Wait for a pause in typing before searching.
                try? await Task.sleep(for: .milliseconds(350))
                guard !Task.isCancelled else { return }
                await requests.search(query)
            }
            .navigationTitle("Request a Movie")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .environment(\.editMode, $editMode)
            // Leave Edit when there's nothing left to edit.
            .onChange(of: requests.mine.isEmpty) { _, empty in if empty { editMode = .inactive } }
            .confirmationDialog(
                confirmingWithdraw.map { "Withdraw your request for \($0.title)?" } ?? "",
                isPresented: Binding(get: { confirmingWithdraw != nil }, set: { if !$0 { confirmingWithdraw = nil } }),
                titleVisibility: .visible,
                presenting: confirmingWithdraw
            ) { film in
                Button("Withdraw Request", role: .destructive) { Task { await requests.withdraw(film) } }
            }
            .alert(
                requests.message ?? "",
                isPresented: Binding(get: { requests.message != nil }, set: { if !$0 { requests.message = nil } })
            ) {}
        }
    }

    /// The search field, under the header so it reads as the answer to its question.
    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField("Search films", text: $query)
                .focused($searchFocused)
                .submitLabel(.search)
                .autocorrectionDisabled()
            if !query.isEmpty {
                Button("Clear search", systemImage: "xmark.circle.fill") { query = "" }
                    .labelStyle(.iconOnly)
                    .foregroundStyle(.secondary)
                    .buttonStyle(.borderless)
            }
        }
    }

    private var typedTitle: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Offered under finished searches when films come from Wikidata, which lacks some new and small films.
    private var canType: Bool {
        requests.source == .wikidata && (2...100).contains(typedTitle.count) && !requests.isSearching
    }

    private var typedSection: some View {
        Section {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Can't find it?").font(.subheadline).foregroundStyle(.secondary)
                    Text("Request “\(typedTitle)”").font(.headline).lineLimit(2)
                }
                Spacer(minLength: 8)
                if requests.isSendingTyped {
                    ProgressView()
                } else {
                    Button("Request") {
                        // Back to "Your requests", where the film now is.
                        Task { if await requests.requestTyped(typedTitle) { query = ""; searchFocused = false } }
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.softBlue)
                    .buttonBorderShape(.capsule)
                    .font(.subheadline.weight(.semibold))
                }
            }
            .padding(.vertical, 2)
        }
    }

    /// The films on screen: search results, or "Your requests".
    private var shownFilms: [Film] {
        query.trimmingCharacters(in: .whitespaces).count < 2 ? requests.mine : requests.results
    }

    /// Whose films these are, and the credit each openly licensed image needs.
    private var credits: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(requests.source == .wikidata ? Wikidata.credit : TMDB.credit)
            ForEach(shownFilms) { film in
                if let credit = film.imageCredit {
                    Link("\(film.title): \(credit.text)", destination: credit.url)
                        .multilineTextAlignment(.leading)
                }
            }
        }
        .font(.caption2)
    }

    private var intro: some View {
        Section {
            VStack(spacing: 8) {
                Image(systemName: "popcorn").font(.largeTitle).foregroundStyle(Color.accentColor)
                Text("A movie you'd like to see on the big screen?").font(.headline).multilineTextAlignment(.center)
                Text("Search for a film and request it. The Playhouse sees how many people asked for each film.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 12)
        }
    }

    @ViewBuilder private func requestButton(_ film: Film) -> some View {
        if requests.isRequested(film) {
            Button { confirmingWithdraw = film } label: {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title2)
                    .foregroundStyle(Color.accentColor)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Requested")
            .accessibilityHint("Withdraws your request")
        } else if requests.pending.contains(film.tmdbId) {
            ProgressView()
        } else {
            Button("Request") { Task { await requests.request(film) } }
                .buttonStyle(.borderedProminent)
                .tint(.softBlue)
                .buttonBorderShape(.capsule)
                .font(.subheadline.weight(.semibold))
        }
    }
}

/// A film's poster or image in its 2:3 frame.
private struct FilmImage: View {
    let film: Film
    let image: Image

    var body: some View {
        if film.showsWholeImage {
            image.resizable().scaledToFit()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                // Mid-gray, because many are logos on a clear background, some black and some white.
                .background(Color.gray)
        } else {
            image.resizable().aspectRatio(2 / 3, contentMode: .fill)
        }
    }
}

/// A tighter row for "Your requests": small poster, title and year on one line.
private struct CompactFilmRow: View {
    let film: Film
    /// Tapping the checkmark asks to withdraw the request.
    let onWithdraw: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            AsyncImage(url: film.posterUrl) { image in
                FilmImage(film: film, image: image)
            } placeholder: {
                Rectangle().fill(.quaternary)
            }
            .frame(width: 32, height: 48)
            .clipShape(.rect(cornerRadius: 4))
            let title = Text(film.title).font(.subheadline.weight(.semibold))
            let year = Text(film.year.map { "  \($0)" } ?? "").font(.footnote).foregroundStyle(.secondary)
            Text("\(title)\(year)")
                .lineLimit(1)
            Spacer(minLength: 6)
            ShareLink(
                item: PlayhouseInfo.website,
                subject: Text(film.title),
                message: Text(film.shareMessage),
                preview: SharePreview(film.title)
            ) {
                Image(systemName: "square.and.arrow.up")
                    .font(.title3)
                    .foregroundStyle(Color.accentColor)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Share \(film.title)")
            .accessibilityHint("Sends this film to a friend by text or another app")
            Button(action: onWithdraw) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title3)
                    .foregroundStyle(Color.accentColor)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Requested")
            .accessibilityHint("Withdraws your request")
        }
    }
}

private struct FilmRow<Trailing: View>: View {
    let film: Film
    @ViewBuilder let trailing: Trailing

    var body: some View {
        HStack(spacing: 12) {
            AsyncImage(url: film.posterUrl) { image in
                FilmImage(film: film, image: image)
            } placeholder: {
                Rectangle().fill(.quaternary)
            }
            .frame(width: 46, height: 69)
            .clipShape(.rect(cornerRadius: 4))
            VStack(alignment: .leading, spacing: 2) {
                Text(film.title).font(.headline).lineLimit(2)
                let details = [film.year, film.director].compactMap(\.self).joined(separator: " · ")
                if !details.isEmpty { Text(details).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
            }
            Spacer(minLength: 8)
            trailing
        }
        .padding(.vertical, 2)
    }
}

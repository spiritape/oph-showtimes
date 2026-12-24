# OPH Showtimes

An unofficial, fast, minimal schedule of everything playing at the Ojai Playhouse, with one-tap links to add a Showtime to Google Calendar, and optional notifications when New Titles are announced. The Playhouse's own website is the source of truth.

## Language

### Schedule

**Showtime**:
One scheduled occurrence of a Film or Live Show at a specific date and time, with its own ticket link.
_Avoid_: Screening, session, performance

**Film**:
A title shown as a movie, grouped from every Showtime with the same title, ignoring case and spacing. For example, *Digger* is one Film with ten Showtimes.
_Avoid_: Movie, feature

**Live Show**:
A non-film title the Playhouse hosts: comedy, music, talks. Like a Film, it has one or more Showtimes.
_Avoid_: Event, show, gig

**Title**:
A Film or Live Show, i.e. anything that has Showtimes. Used when the distinction doesn't matter.
_Avoid_: Listing, item, program

**Category**:
The kind of title a Film or Live Show is, as labeled by the Playhouse (e.g. film, comedy).
_Avoid_: Genre, type

**Source**:
The official Ojai Playhouse website that we read the schedule from.
_Avoid_: Feed, API

### Notifications

**New Title**:
A Title that appears on the schedule and wasn't there at any point in the previous 60 days. Extra Showtimes for a Title already listed don't make it new.
_Avoid_: New screening, new film (a New Title can be a Live Show)

**New Title Notification**:
The one notification sent to every Subscriber when a check finds one or more New Titles.
_Avoid_: Alert, push, email

**Subscriber**:
A browser or app install that has turned on New Title Notifications.
_Avoid_: User, member, follower

### Requests

**Film Request**:
A film someone would like the Playhouse to show, asked for from the app. Requests for the same film are counted together, one per app install. Everyone sees which five films are most requested, but only the Playhouse sees how many requests each has, or the full list.
_Avoid_: Movie request, vote, suggestion, wishlist

**Typed Film**:
A film someone requested by typing its title because the search didn't have it. Only offered when films come from Wikidata. Requests for the same words count together. Only the Playhouse sees Typed Films; they're never among the five shown to everyone.
_Avoid_: Custom film, manual request

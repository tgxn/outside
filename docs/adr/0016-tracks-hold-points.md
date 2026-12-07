# ADR 0016: A track holds points; imports don't create tracks without them

- **Status:** accepted (amends [ADR 0015](0015-import-source-grouping.md))
- **Date:** 2026-12-05

## Context

Google Semantic History brings visits (a place and a time span) and trips (a travel mode, a distance, sometimes a few waypoints). They are not location fixes. ADR 0015 attaches the ones Google didn't tag with a device to the track that was recording at the time. The ones with no such track went to a fallback "default track". On the reference export that left 25 trips from 2014–2015, about half without any geometry, in a track called "Google Timeline" with 0 points. The Tracks page showed it as empty, and it has nothing to process, nothing to draw as a line and nothing to find by day. A track with no points isn't worth keeping.

## Decision

- **A track is a series of points.** Visits and trips are attached to a track's points; they don't make a track on their own.
- **Imports never create a track that would get no points.** When a visit or trip has no device and no track this import touched was recording within an hour of it, it is **skipped** and counted in the import's result ("25 trips skipped: no track was recording"). The fallback default track is gone.
- An import that has only Semantic History (no Records.json) offers **an existing track or skip** for its unattributed visits and trips, never a new track.
- Existing point-less tracks are deleted by hand (deleting a track deletes its visits and trips).

## Alternatives considered

- **Keep the default track** and explain it better on the Tracks page: keeps every record, but leaves you with a track you can't look at, for data that is mostly travel-mode labels without coordinates.
- **Turn trip waypoints into points**: gives the track something to draw, but a few interpolated vertices per trip would pass for real fixes in processing, stats and the heatmap.

## Consequences

- Every track on the Tracks page and the map has points to show, so "0 points" no longer appears.
- A little Semantic History is dropped on purpose; the import result says how much.
- The import sink loses its "default track" path for unattributed segments. `needsDefaultTrack` (set only by the Semantic History importer) becomes a choice of an existing track or skip, with skip the default when attach-by-time finds nothing.

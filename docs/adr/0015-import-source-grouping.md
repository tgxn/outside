# ADR 0015: Imports may group sources that hand off into one track

- **Status:** accepted (amends [ADR 0007](0007-separate-tracks-no-merging.md))
- **Date:** 2026-12-02

## Context

ADR 0007 made every device or source its own track. A real Google export then produced 39 tracks for one person: Google issues a new `deviceTag` for each phone, reinstall or reset, and records nothing else about devices before 2019. The tags mostly hand off (one ends the day the next starts), with a few devices recording in parallel. Thirty-nine fragments of one history are unusable, and nothing in the data says which tags are the same phone.

## Decision

- An import **suggests groups** of its sources: sources that follow each other without overlapping (at most `max(2 days, 2%)` of shared days) form one group. The suggestion is shown on the Imports page as a timeline, and the user can move, split or skip sources.
- Each group becomes **one track**. A track can have several origin keys (`track_origins`), so re-imports land on the same track.
- Sources that overlap are not grouped by default; the user can still force it, with a warning about interleaving.
- Unattributed records (Semantic History visits without a device) attach to the track that was recording at the time.

## Alternatives considered

- **Keep one track per source** and group them only for display ("timelines"): no data movement, but every view, stat and processing run would have to understand groups, and the user preferred merging on import since new data will come from one phone.
- **Merge everything** into one track: simplest, but parallel devices would interleave into zig-zags that processing can't untangle.

## Consequences

- The rule "tracks are never merged" now reads: **existing tracks are never merged**; an import decides where its own sources land. Undo still removes exactly what the import wrote.
- Points remember their source device in `extra`, so a merged track can still be split or questioned later.
- Processing (step 4) sees one track per group, so its stay detection and speed gates work across a phone change.

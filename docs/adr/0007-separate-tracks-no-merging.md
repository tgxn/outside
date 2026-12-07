# ADR 0007: One track per device or source, no merging

- **Status:** accepted; amended by [ADR 0015](0015-import-source-grouping.md) (imports may group sources that hand off into one track); reconfirmed 2026-12-05: devices stay separate tracks (the five OwnTracks phones are kept apart, and there is no "merge tracks" feature)
- **Date:** 2026-12-01

## Context

We considered fusing several sources (two phones, an HA entity, Google history) into "one true track" per person or vehicle. Devices can disagree badly (a phone left at home, a car parked elsewhere), and the fusion rules add a lot of complexity. Imports often contain several devices: Google `deviceTag`s, OwnTracks `user/device`.

## Decision

- **Every device or source is its own track.** Imports create one track per detected source (`origin_key`). There are no merged tracks and no fusion stage.
- **A device owns exactly one track** (decided 2026-12-01, during build step 1):
  - Creating a device creates its track, with the same name. There's no "pick a track for this phone" step, and a device can't be moved to another track.
  - Re-pairing a device to a new phone keeps its track, so history isn't split.
  - Deleting a device keeps the track; deleting the track deletes the device.
  - Tracks without a device (imports, manual) are normal, editable tracks.
  - Sharing is per track; devices aren't shared.
- Each track has its own processing config, versions and colour. The map shows any combination of tracks side by side.
- Overlap between sources (for example the OwnTracks recorder history, which already contains imported Google points) is handled by keeping them as separate tracks. You hide one, or use the importer's `from`/`to` filters.

## Alternatives considered

- **Merged tracks or "subjects"** with priorities and divergence handling: powerful, but complex. It also hides which device actually recorded what. It can be revisited later, built on top of separate tracks.

## Consequences

- A simpler data model and pipeline.
- Home Assistant publishes per track (`ha_publish`). Choose the phone track you trust for presence.
- Stats across devices ("all my travel in 2019") are computed per track and summed or chosen in the UI. Overlapping sources must not both be counted. The stats page lets you pick tracks.

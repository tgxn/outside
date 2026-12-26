# ADR 0023: Shares are read-only, and each shows what its owner chose

- **Status:** accepted
- **Date:** 2026-12-26

## Context

Sharing a track gave the other person all of it: battery, network, accuracy, activity, and an import's leftovers such as a Wi-Fi name. With air pressure and other phone readings on the way ([ADR 0022](0022-fixes-readings-and-health.md)), that's more than someone who wants to see where you are needs. Shares also came in two levels, `read` and `write`; nobody needs to edit another person's track, since everyone manages their own data.

## Decision

- **A share is read-only.** The `write` level is gone. Renaming, processing (its config, versions and overrides, reading them included), importing into a track, exporting, sharing and deleting are the owner's.
- **Position, time, speed, altitude and heading are always shared,** with the visits and trips made from them. Those are what a track is.
- **Everything else is opt-in:** accuracy & fix source, activity, battery & charging, network, air pressure, temperature, other imported details. The list is `SHARE_OPTIONS`, derived from the `METRICS` registry. A key the registry doesn't know is never shared, and neither is health data.
- **One default per account, followed live.** `users.share_fields` starts empty. `track_access.fields` is NULL for a share that follows the default, so changing the default changes it too; a list, even an empty one, is that share's own choice.
- **Stripped in one place.** `requireTrackAccess` and `readableTracks` say what the caller sees of a track (`null` for the owner), and `modules/tracks/visibility.ts` takes out the rest before it's sent: from points in every form, point details, readings, segments, a track's contents, the live position and the live stream.
- **A change applies at once.** Sharing, unsharing or changing the default ends the live streams of the people affected; their browsers reconnect with the new access and refetch.

What some choices cover beyond their name:

| Choice                 | Also covers                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Accuracy & fix source  | Vertical accuracy                                                                                                               |
| Activity               | How a trip was made (walking, driving). Without it a viewer sees the trip, not its mode                                         |
| Other imported details | `extra`, a workout's distance counter, which import a point came from and when it was uploaded, and the track's list of imports |

Why cleaning dropped a point is shown to viewers as the flag only: its details quote the accuracy and the upload time.

## Alternatives considered

- **A default per track:** more settings to keep in step, for a difference that a share's own choice already covers.
- **Copying the default into each new share:** a later change of mind would mean editing every share.
- **Filtering in each query:** the SQL would differ per viewer, and each new endpoint would be a chance to forget it.
- **Leaving out the key instead of sending null:** the typed point fields are already nullable, so the apps need no change. Readings are keyed, so there an unshared key is left out.

## Consequences

- Migration `0005_share_fields` turns every existing share into one that follows the default, which shows nothing more. People you already share with stop seeing battery, accuracy and activity until you tick them.
- Sharing the battery or air pressure includes readings taken while the phone was still.
- A new endpoint that serves a track's data must pass it through `visibility.ts`; `apps/server/test/sharing.test.ts` compares the owner's and a viewer's answers for each one.
- A new sensor in the registry gets its checkbox by itself, unticked everywhere.

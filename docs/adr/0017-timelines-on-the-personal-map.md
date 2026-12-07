# ADR 0017: Timelines belong to the personal map and show every track you can read

- **Status:** superseded by [ADR 0018](0018-tracks-and-collections.md) (2026-12-07: tracks are on the one main map; own on and shared off by default, as here)
- **Date:** 2026-12-05

## Context

ADR 0014 made tracks ordinary map items: each one had to be added to a map before it showed up. In use, your location history is the thing you look at most, and it went missing in two ways. Switching to an imported map (a My Maps trip) left no timeline at all, and a track had to be added by hand to the personal map, or wasn't there. You expect the personal map to show all your devices by default, with other people's shared tracks available.

## Decision

- **The personal map has a Timelines section listing every track you can read**: your own first, then "Shared with you". Your own tracks are on by default and shared ones are off. Turning one on or off is a per-browser preference (local storage), not map data.
- **Other maps don't show timelines.** With the personal map off there's no Timelines section, no tracks are drawn and the timeline bar is hidden. Visits & trips items stay ordinary map items and are listed under Map data.
- **Tracks are no longer added to maps.** The library doesn't offer them, and `track` items already stored on maps are ignored by the map page. The server still accepts and stores them; removing the item kind waits until shared maps are designed.
- Track colour comes from the track itself (edited on the Tracks page), not from a map item's style.

## Alternatives considered

- **A timelines layer above every map**: tracks stay visible whichever maps are on. Rejected: an imported trip map should show just that trip's layers, without years of history over it.
- **Keep tracks as map items and add each new one automatically**: that already happened for phones and imports, but a track still disappeared whenever the personal map wasn't the only one on, and shared tracks needed adding by hand.

## Consequences

- A new device, import or shared track shows up on the personal map with no extra step.
- Per-item track styles (width, opacity) set on maps no longer apply to tracks.
- The phone's map follows the same idea: it shows every track you can read for the day.

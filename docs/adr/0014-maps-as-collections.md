# ADR 0014: Maps are collections of references

- **Status:** superseded by [ADR 0018](0018-tracks-and-collections.md) (2026-12-07, step 3f: `maps` and `map_items` were dropped)
- **Date:** 2026-12-02

## Context

Imports produce overlay layers (one per My Maps file), saved lists (tags), thousands of visited places and many tracks, and none of it can be organised or viewed. The user wants separate, later shareable "maps": a personal map by default where their own markers and notes live, maps that came from imports, and the freedom to pull things (a saved list, a layer, some history) into any map. (Designed in doc 16, removed in 0.4 once collections replaced maps; it lives on in git history.)

## Decision

- A **map** is its own entity (`maps`) holding an ordered list of **items** (`map_items`) that **reference** library content: tracks, layers, tags or tag groups, single places, your own content, and a track's visits and trips. Nothing is copied into a map.
- Every user has exactly one **personal map**, created automatically, which is the default view. Imports that bring a map (My Maps KMZ) create a map for it.
- A **library** page lists everything a user can see, with "add to map".
- Sharing comes later, through a `map_access` table like `track_access`.

## Alternatives considered

- **Maps own their contents** (each layer or place belongs to one map, like Google My Maps): a simpler mental model, but pulling a saved list into your personal map would copy it, and copies drift apart.
- **No maps, just a layers panel** on the single map page: the smallest change, but no way to keep a trip's map separate, and nothing to share later.

## Consequences

- One piece of content can appear on many maps; editing it updates them all.
- `map_items.ref_id` is polymorphic, so referential integrity is kept by the services: deleting a track, layer, tag or place deletes its items.
- Sharing a map later must decide what the viewer may read; tracks keep their own sharing ([05](../05-auth-and-permissions.md)).

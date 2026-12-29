# ADR 0012: Offline-first, last-write-wins sync for user content

- **Status:** accepted
- **Date:** 2026-12-01

## Context

The phone app must create and edit notes and places offline (for example off-VPN, or with no signal), then sync later. The web edits the same data. Location fixes have their own append-only upload path. This decision covers user-authored content only.

## Decision

- **Entities:** `place`, `note`, `collection`, `folder` (`tag` and `tag_group` until 0.4, [ADR 0021](0021-fresh-start.md)). Each row has:
  - a client-generated UUIDv7;
  - `updated_at` (the client's edit time);
  - `deleted_at` (soft delete);
  - a server `seq` from the global `sync_seq` sequence, assigned on every write.
- **Push** (`POST /sync`): apply a change if its `updatedAt` is newer than the stored row's (**last write wins**). Otherwise reply `stale` with the server row.
- **Pull** (`GET /sync?since=<seq>`): returns every row of the user's with `seq > since`, deletions included. The client keeps a cursor.
- **Collection membership** is stored as `collection_ids uuid[]` on places and notes, so each sync change is one row with no join-table rows.
- The web uses ordinary CRUD endpoints that go through the same service, so they follow the same rules.

## Alternatives considered

- **CRDTs or field-level merge:** overkill for single-user notes, which are rarely edited at the same time on two devices.
- **Server-time LWW:** an edit made offline earlier could overwrite a newer edit made online. Client time is better here, and phone clocks are network-synced.
- **Timestamp pull cursors:** clock skew can skip rows. A server sequence can't.

## Consequences

- Simple to implement on both sides. Conflicts are rare and visible (a `stale` result shows a toast).
- Soft-deleted rows stay in the database (small). They can be purged after, say, 90 days once every device's cursor has passed them.
- Sharing places or notes between users would need the pull query to include shared rows. That's left for later.

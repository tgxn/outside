# ADR 0021: A fresh start in 0.4: one baseline migration, and collections named as collections

- **Status:** accepted
- **Date:** 2026-12-08

## Context

By 0.3 the schema had been reshaped several times on the way to tracks and collections ([ADR 0018](0018-tracks-and-collections.md)). Eleven migrations, one of them a large data migration, built tables whose names no longer said what they held: collections lived in `tags`, folders in `tag_groups`, a collection's lines and areas in `layer_features`, and imported visits and trips were marked `source = 'google'` whatever imported them. The same names ran through the API (`/tags`, `/tag-groups`, `tagIds`, `groupId`), the phone sync contract (`tag`, `tag_group`) and the code, so every reader had to translate. Three tables (`cell_months`, `integrations`, `integration_mappings`) and a column (`imports.importer_id`) existed for features not built yet, or never used.

Nobody depended on keeping a 0.3 database: the one real installation could re-import its data, and the phone app could be reinstalled.

## Decision

- **0.4 starts from a fresh database.** The migrations are two: `0000_extensions` (by hand: drizzle-kit can't create extensions) and `0001_init`, generated from the schema. Anything a migration needs is expressed in the Drizzle schema, not in hand-written SQL. There is no upgrade path from 0.3 and no code that checks for one: a server pointed at a 0.3 database fails its migration and exits 1 ("database migration failed"), leaving the database as it was.
- **Collections are named as collections everywhere:** tables `collections`, `folders`, `collection_features`; columns `collection_ids`, `folder_id`, `collection_id`; endpoints `/collections`, `/folders`, `/places/collections`, `/notes/collections`; query parameters `collection` and `folder`; fields `collectionIds`, `folderId`, `folderName`, `collectionCount`; sync entities `collection` and `folder`; the importer contract `collections: [{ folder, collection }]` and `CollectionTarget { folder, collection }`; the importer option `as: "collection"`.
- **Imported segments are `source = 'import'`.** `'manual'` is gone: nothing wrote it.
- **Tables for unbuilt features go** until their step adds them back as a generated migration (listed in [04](../04-data-model.md#planned-tables)). `tracks.ha_publish` and `tracks.origin_key` stay: the track DTO and the track export file carry them.
- **The phone app keeps its data in a new file,** `outside.db` instead of `outside-app.db`, so an install over 0.3 starts clean instead of meeting tables with the old column names. The tracker's FixStore is a separate database and is untouched.

## Alternatives considered

- **Rename with forward migrations, keep 0.3 databases.** Possible (table and column renames plus a data update), but it keeps eleven migrations of history that only describe how the schema got here, for an installed base of one.
- **Rename only the code and docs, keep the table names.** Less churn, but the database, the SQL in every module and the sync payload would keep saying `tag` for something everyone calls a collection.

## Consequences

- Upgrading from 0.3 means a new database ([14 Deployment](../14-deployment.md#upgrading-from-03)): export the tracks worth keeping on 0.3 (Tracks → Export) and import the files on 0.4; re-import collections and places from their source files; uninstall and reinstall the phone app and pair it again.
- The phone's sync contract changed, so a 0.3 app can't sync notes and places with a 0.4 server (its GPS uploads still work). Phones must move to 0.4 with the server.
- Track export files from 0.3 still import: their segments say `"google"`, which the importer doesn't read.
- The history of the old schema lives in git and in ADRs 0014–0018, not in the migrations folder.

## Amendment (2026-12-29)

`tracks.ha_publish` went after all (migration `0003_true_up`), with the `ha`, `vehicle` and `manual` track types, a track's `icon` and a note's `place_id`: nothing used them, and carrying them in the DTO and the export file was the only reason to keep them. Step 6 adds `ha_publish` and the `ha` type back with the feature. `tracks.origin_key` stays, as metadata about where a track came from.

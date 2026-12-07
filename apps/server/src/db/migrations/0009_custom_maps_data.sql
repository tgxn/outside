-- Step 3f (docs/adr/0018-tracks-and-custom-maps.md): layers become custom maps, everyone gets "My places".
-- Rows made here get UUIDv7 ids (CLAUDE.md rule 4) from a session-only function.
CREATE FUNCTION pg_temp.uuidv7() RETURNS uuid LANGUAGE sql VOLATILE AS $fn$
  SELECT encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid())
    PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6),
    52, 1), 53, 1), 'hex')::uuid
$fn$;--> statement-breakpoint
-- 1. My places: one per user, holding every manual place and every note (what "My places & notes" showed).
INSERT INTO "tags" ("id", "owner_id", "updated_at", "name", "system")
SELECT pg_temp.uuidv7(), u."id", now(), 'My places', 'my-places' FROM "users" u;--> statement-breakpoint
UPDATE "places" p SET "tag_ids" = p."tag_ids" || t."id", "updated_at" = now(), "seq" = nextval('sync_seq')
  FROM "tags" t
 WHERE t."owner_id" = p."owner_id" AND t."system" = 'my-places' AND t."deleted_at" IS NULL
   AND p."source" = 'manual' AND p."deleted_at" IS NULL AND NOT p."tag_ids" @> ARRAY[t."id"];--> statement-breakpoint
UPDATE "notes" n SET "tag_ids" = n."tag_ids" || t."id", "updated_at" = now(), "seq" = nextval('sync_seq')
  FROM "tags" t
 WHERE t."owner_id" = n."owner_id" AND t."system" = 'my-places' AND t."deleted_at" IS NULL
   AND n."deleted_at" IS NULL AND NOT n."tag_ids" @> ARRAY[t."id"];--> statement-breakpoint
-- 2. The custom maps to find or make: one per layer (in a folder per importer), and one per place
--    source that came without a list (OwnTracks regions, labelled places from the phone's Timeline).
CREATE TEMP TABLE "m3f_lists" (
  "owner_id" uuid NOT NULL, "folder" text NOT NULL, "name" text NOT NULL, "import_id" uuid,
  "layer_id" uuid, "layer_created" timestamptz, "source" text NOT NULL,
  "group_id" uuid, "tag_id" uuid, "is_new" boolean NOT NULL DEFAULT false
) ON COMMIT DROP;--> statement-breakpoint
INSERT INTO "m3f_lists" ("owner_id", "folder", "name", "import_id", "layer_id", "layer_created", "source")
SELECT l."owner_id",
       CASE x.importer WHEN 'geojson' THEN 'GeoJSON' WHEN 'gpx' THEN 'GPX' ELSE 'My Maps' END,
       l."name", l."import_id", l."id", l."created_at", x.importer
  FROM "layers" l
  CROSS JOIN LATERAL (
    SELECT COALESCE((
      SELECT s->>'importerId'
        FROM "imports" i,
             jsonb_array_elements(CASE WHEN jsonb_typeof(i."analysis"->'sections') = 'array'
                                       THEN i."analysis"->'sections' ELSE '[]'::jsonb END) s
       WHERE i."id" = l."import_id" AND s->>'importerId' IN ('kml', 'geojson', 'gpx')
       LIMIT 1), 'kml') AS importer
  ) x
 WHERE l."kind" = 'geojson';--> statement-breakpoint
INSERT INTO "m3f_lists" ("owner_id", "folder", "name", "source")
SELECT DISTINCT p."owner_id", s.folder, s.name, s.source
  FROM "places" p
  JOIN (VALUES ('owntracks-waypoint', 'OwnTracks', 'Regions'),
               ('google-labeled', 'Google Maps', 'Labeled places')) s(source, folder, name) ON s.source = p."source"
 WHERE p."deleted_at" IS NULL;--> statement-breakpoint
INSERT INTO "tag_groups" ("id", "owner_id", "updated_at", "name")
SELECT pg_temp.uuidv7(), x."owner_id", now(), x."folder"
  FROM (SELECT DISTINCT "owner_id", "folder" FROM "m3f_lists") x
 WHERE NOT EXISTS (SELECT 1 FROM "tag_groups" g
                    WHERE g."owner_id" = x."owner_id" AND g."name" = x."folder" AND g."deleted_at" IS NULL);--> statement-breakpoint
UPDATE "m3f_lists" w SET "group_id" = (
  SELECT g."id" FROM "tag_groups" g
   WHERE g."owner_id" = w."owner_id" AND g."name" = w."folder" AND g."deleted_at" IS NULL
   ORDER BY g."created_at", g."id" LIMIT 1);--> statement-breakpoint
-- A My Maps import in "places" mode already made the pin list: the layer's lines and areas join it.
UPDATE "m3f_lists" w SET "tag_id" = (
  SELECT t."id" FROM "tags" t
   WHERE t."owner_id" = w."owner_id" AND t."group_id" = w."group_id" AND t."name" = w."name" AND t."deleted_at" IS NULL
   ORDER BY t."created_at", t."id" LIMIT 1);--> statement-breakpoint
UPDATE "m3f_lists" SET "tag_id" = pg_temp.uuidv7(), "is_new" = true WHERE "tag_id" IS NULL;--> statement-breakpoint
INSERT INTO "tags" ("id", "owner_id", "created_at", "updated_at", "name", "group_id", "import_id")
SELECT "tag_id", "owner_id", COALESCE("layer_created", now()), now(), "name", "group_id", "import_id"
  FROM "m3f_lists" WHERE "is_new";--> statement-breakpoint
UPDATE "places" p SET "tag_ids" = p."tag_ids" || w."tag_id", "updated_at" = now(), "seq" = nextval('sync_seq')
  FROM "m3f_lists" w
 WHERE w."layer_id" IS NULL AND w."source" = p."source" AND w."owner_id" = p."owner_id"
   AND p."deleted_at" IS NULL AND NOT p."tag_ids" @> ARRAY[w."tag_id"];--> statement-breakpoint
-- 3. A layer's pins become places in its custom map, as a re-import would make them (same source, name
--    and place key, so the import sink finds them again). A pin in several files is one place in each of
--    their custom maps (points are shared). Its whole record stays in details (rule 12), and the pin's own
--    colour becomes its style.
CREATE TEMP TABLE "m3f_pins" ON COMMIT DROP AS
SELECT f."id" AS feature_id, w."owner_id", w."source", w."tag_id", w."import_id", w."layer_created",
       f."geom", f."properties", COALESCE(NULLIF(f."properties"->>'name', ''), 'Pin') AS name,
       round(ST_Y(f."geom")::numeric, 5) AS lat5, round(ST_X(f."geom")::numeric, 5) AS lon5
  FROM "layer_features" f JOIN "m3f_lists" w ON w."layer_id" = f."layer_id"
 WHERE ST_GeometryType(f."geom") = 'ST_Point';--> statement-breakpoint
UPDATE "places" p SET "tag_ids" = p."tag_ids" || k."tag_id", "updated_at" = now(), "seq" = nextval('sync_seq')
  FROM "m3f_pins" k
 WHERE p."owner_id" = k."owner_id" AND p."deleted_at" IS NULL AND p."source" = k."source"
   AND lower(p."name") = lower(k.name)
   AND round(ST_Y(ST_PointOnSurface(p."geom"))::numeric, 5) = k.lat5
   AND round(ST_X(ST_PointOnSurface(p."geom"))::numeric, 5) = k.lon5
   AND NOT p."tag_ids" @> ARRAY[k."tag_id"];--> statement-breakpoint
INSERT INTO "places" ("id", "owner_id", "created_at", "updated_at", "name", "notes", "geom", "radius_m", "source",
                      "details", "tag_ids", "import_id", "style")
SELECT pg_temp.uuidv7(), k."owner_id", COALESCE(k."layer_created", now()), now(), left(k.name, 200),
       NULLIF(k."properties"->>'description', ''), ST_Force2D(k."geom"), 75, k."source", k."properties",
       t.tag_ids, k."import_id",
       CASE WHEN k."properties"->>'color' ~ '^#[0-9a-fA-F]{6}$'
            THEN jsonb_build_object('color', k."properties"->>'color') END
  FROM (SELECT DISTINCT ON ("owner_id", "source", lower(name), lat5, lon5) *
          FROM "m3f_pins"
         ORDER BY "owner_id", "source", lower(name), lat5, lon5, "layer_created", feature_id) k
 CROSS JOIN LATERAL (
   SELECT array_agg(DISTINCT q."tag_id") AS tag_ids FROM "m3f_pins" q
    WHERE q."owner_id" = k."owner_id" AND q."source" = k."source" AND lower(q.name) = lower(k.name)
      AND q.lat5 = k.lat5 AND q.lon5 = k.lon5
 ) t
 WHERE NOT EXISTS (
   SELECT 1 FROM "places" p
    WHERE p."owner_id" = k."owner_id" AND p."deleted_at" IS NULL AND p."source" = k."source"
      AND lower(p."name") = lower(k.name)
      AND round(ST_Y(ST_PointOnSurface(p."geom"))::numeric, 5) = k.lat5
      AND round(ST_X(ST_PointOnSurface(p."geom"))::numeric, 5) = k.lon5);--> statement-breakpoint
DELETE FROM "layer_features" WHERE "id" IN (SELECT feature_id FROM "m3f_pins");--> statement-breakpoint
-- Lines and areas belong to the custom map now (and to the import that brought them, for undo).
UPDATE "layer_features" f
   SET "owner_id" = w."owner_id", "tag_id" = w."tag_id", "import_id" = w."import_id",
       "created_at" = COALESCE(w."layer_created", f."created_at"),
       "style" = CASE WHEN f."properties"->>'color' ~ '^#[0-9a-fA-F]{6}$'
                      THEN jsonb_build_object('color', f."properties"->>'color') END
  FROM "m3f_lists" w
 WHERE f."layer_id" = w."layer_id";--> statement-breakpoint
-- Raster layers (never built) and anything left over have no custom map: they go with the layers table.
DELETE FROM "layer_features" WHERE "tag_id" IS NULL;--> statement-breakpoint
-- 4. Styles set on map items move to what they styled. A list's item fills its custom map's colour and
--    marker where it has none, and the rest becomes the map's default style (the personal map's item wins).
UPDATE "tags" t
   SET "color" = COALESCE(t."color", s.style->>'color'),
       "icon" = COALESCE(t."icon", s.style->>'icon'),
       "style" = COALESCE(t."style", NULLIF(jsonb_strip_nulls(jsonb_build_object(
                   'size', s.style->'size', 'opacity', s.style->'opacity', 'width', s.style->'width')), '{}'::jsonb)),
       "updated_at" = now(), "seq" = nextval('sync_seq')
  FROM (
    SELECT DISTINCT ON (x.tag_id) x.tag_id, x.style FROM (
      SELECT i."ref_id" AS tag_id, i."style", m."kind" = 'personal' AS personal, i."sort"
        FROM "map_items" i JOIN "maps" m ON m."id" = i."map_id"
       WHERE i."kind" = 'tag' AND i."style" IS NOT NULL
      UNION ALL
      SELECT w."tag_id", i."style", m."kind" = 'personal', i."sort"
        FROM "map_items" i JOIN "maps" m ON m."id" = i."map_id" JOIN "m3f_lists" w ON w."layer_id" = i."ref_id"
       WHERE i."kind" = 'layer' AND i."style" IS NOT NULL
      UNION ALL
      SELECT t2."id", i."style", m."kind" = 'personal', i."sort"
        FROM "map_items" i JOIN "maps" m ON m."id" = i."map_id"
        JOIN "tags" t2 ON t2."owner_id" = m."owner_id" AND t2."system" = 'my-places' AND t2."deleted_at" IS NULL
       WHERE i."kind" = 'own_content' AND i."style" IS NOT NULL AND (i."params"->>'source') IS NULL
    ) x ORDER BY x.tag_id, x.personal DESC, x.sort
  ) s
 WHERE t."id" = s.tag_id;--> statement-breakpoint
UPDATE "places" p
   SET "style" = NULLIF(jsonb_strip_nulls(jsonb_build_object('color', s.style->'color', 'icon', s.style->'icon',
                   'size', s.style->'size', 'opacity', s.style->'opacity')), '{}'::jsonb),
       "updated_at" = now(), "seq" = nextval('sync_seq')
  FROM (
    SELECT DISTINCT ON (i."ref_id") i."ref_id", i."style"
      FROM "map_items" i JOIN "maps" m ON m."id" = i."map_id"
     WHERE i."kind" = 'place' AND i."style" IS NOT NULL
     ORDER BY i."ref_id", (m."kind" = 'personal') DESC, i."sort"
  ) s
 WHERE p."id" = s."ref_id" AND p."style" IS NULL;--> statement-breakpoint
-- Pins imported as places keep the colour My Maps gave them.
UPDATE "places" SET "style" = jsonb_build_object('color', "details"->>'color'), "updated_at" = now(), "seq" = nextval('sync_seq')
 WHERE "source" = 'kml' AND "style" IS NULL AND "deleted_at" IS NULL AND "details"->>'color' ~ '^#[0-9a-fA-F]{6}$';--> statement-breakpoint
-- 5. Starred lists say so themselves now (the map used to give them a star by name).
UPDATE "tags" SET "icon" = 'star', "updated_at" = now(), "seq" = nextval('sync_seq')
 WHERE "icon" IS NULL AND "deleted_at" IS NULL AND "name" ~* '^(saved places|starred)';

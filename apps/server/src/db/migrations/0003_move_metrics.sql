-- Battery, charging, network and sensor values move from points to device_readings, at the same times
-- (docs/adr/0022-fixes-readings-and-health.md). Heart rate, cadence and power don't: they go to
-- health_records below.
INSERT INTO device_readings (track_id, ts, data, import_id, received_at)
SELECT track_id, ts, data, import_id, received_at
  FROM (SELECT track_id, ts, import_id, received_at,
               (COALESCE(metrics, '{}'::jsonb) - ARRAY['hr', 'cad', 'power'])
                 || jsonb_strip_nulls(jsonb_build_object('batt', battery, 'chg', charging, 'net', network)) AS data
          FROM points
         WHERE battery IS NOT NULL OR charging IS NOT NULL OR network IS NOT NULL OR metrics IS NOT NULL) p
 WHERE data <> '{}'::jsonb;
--> statement-breakpoint
-- One record per workout and metric, belonging to the track's owner and keyed by the workout's own id,
-- which is what importing the file again would use, so that finds it. Values outside any workout are
-- kept by UTC day. A workout that is on two tracks is stored once.
WITH sensor AS (
  SELECT t.owner_id, p.track_id, p.import_id, p.received_at, p.ts,
         COALESCE(p.extra->>'source', t.origin_key) AS origin,
         m.key AS metric, m.value::text::real AS value,
         COALESCE(a.external_id, 'track:' || p.track_id || ':' || to_char(p.ts AT TIME ZONE 'UTC', 'YYYY-MM-DD')) AS external_id
    FROM points p
    JOIN tracks t ON t.id = p.track_id
   CROSS JOIN LATERAL jsonb_each(p.metrics) m
    LEFT JOIN LATERAL (
         SELECT external_id FROM activities a
          WHERE a.track_id = p.track_id AND a.external_id IS NOT NULL AND p.ts BETWEEN a.start_ts AND a.end_ts
          ORDER BY (a.import_id IS NOT DISTINCT FROM p.import_id) DESC, a.start_ts, a.id
          LIMIT 1) a ON true
   WHERE p.metrics ?| ARRAY['hr', 'cad', 'power']
     AND m.key IN ('hr', 'cad', 'power') AND jsonb_typeof(m.value) = 'number'
), timed AS (
  SELECT *, min(ts) OVER (PARTITION BY track_id, metric, external_id) AS start_ts FROM sensor
)
INSERT INTO health_records (id, user_id, import_id, metric, source, origin, external_id, start_ts, end_ts,
                            offsets_ms, "values", received_at)
SELECT -- A UUIDv7 (docs/adr/0005-ids-and-time.md): the time over the first 48 random bits, then the version.
       encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid())
         PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
         FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid,
       owner_id, (array_agg(import_id ORDER BY ts))[1], metric, 'import', min(origin), external_id,
       start_ts, max(ts),
       array_agg(round(extract(epoch FROM ts - start_ts) * 1000)::int ORDER BY ts),
       array_agg(value ORDER BY ts), min(received_at)
  FROM timed
 GROUP BY owner_id, track_id, metric, external_id, start_ts
    ON CONFLICT DO NOTHING;

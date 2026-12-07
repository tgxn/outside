-- Step 4 (processing): give existing tracks the processing preset that fits their source
-- (@outside/pipeline presets). Only tracks still on the untouched default are changed.
UPDATE "tracks"
   SET "processing" = jsonb_set("processing", '{preset}', to_jsonb(CASE
         WHEN "origin_key" LIKE 'owntracks:%' THEN 'owntracks-import'
         WHEN "origin_key" LIKE 'google:%' OR "source_type" = 'import' THEN 'google-import'
         WHEN "source_type" = 'watch' THEN 'watch'
         WHEN "source_type" IN ('vehicle', 'ha') THEN 'vehicle'
         ELSE 'phone-good'
       END))
 WHERE "processing"->>'preset' = 'phone-good' AND "processing"->'stages' = '[]'::jsonb;

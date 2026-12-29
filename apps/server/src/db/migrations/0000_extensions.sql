-- Extensions the schema needs (docs/04-data-model.md). drizzle-kit can't generate these, so this one
-- migration is written by hand; every later one is generated from the schema.
CREATE EXTENSION IF NOT EXISTS postgis;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS citext;

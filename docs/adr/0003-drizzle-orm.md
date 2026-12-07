# ADR 0003: Drizzle ORM + drizzle-kit migrations

- **Status:** accepted
- **Date:** 2026-12-01

## Context

We need schema migrations and type-safe queries against Postgres + PostGIS from TypeScript. Sequelize was suggested. You haven't used Drizzle before.

## Decision

Use **Drizzle ORM** for queries and **drizzle-kit** for migrations.

- The schema is written in TypeScript (`apps/server/src/db/schema/*.ts`). `drizzle-kit generate` produces plain `.sql` migration files, which are reviewed and committed.
- PostGIS: Point columns use Drizzle's `geometry(…, { type: 'point', srid: 4326 })`. Other geometry types (Polygon, MultiLineStringM, generic Geometry) use `customType` in `db/geo.ts`. `extensionsFilters: ['postgis']` stops drizzle-kit from touching PostGIS's own tables.
- Spatial and bulk SQL uses Drizzle's `sql` tagged template, which keeps parameters safe.
- Migrations run automatically at server start.

## Alternatives considered

- **Sequelize:** mature, with a GEOMETRY type. But its TypeScript typing is clunky, its migrations are JavaScript files via sequelize-cli/umzug, and most spatial queries would be raw SQL anyway.
- **Prisma:** poor PostGIS support (geometry is `Unsupported`), and a heavier runtime and codegen step.
- **Kysely + hand-written SQL migrations:** excellent typing, but more hand-written code for schema and migrations.

## Consequences

- Queries read like SQL, which keeps the learning curve small.
- Custom geometry types need a little upfront code (`db/geo.ts`) and a small EWKB decoder for M values (`lib/ewkb.ts`).
- Generated migrations must be reviewed, especially around PostGIS columns and indexes (GiST indexes may need a `--custom` migration).

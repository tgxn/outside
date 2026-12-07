// Apply pending migrations (the server also does this on start).
import { createDb, runMigrations } from "../db/client";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const { pool, db } = createDb(url);
await runMigrations(db, process.env.MIGRATIONS_DIR);
await pool.end();
console.log("migrations applied");

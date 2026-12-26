import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

export type Database = pg.Pool;
/** Either the pool or one connection that is inside a transaction. */
export type Queryable = pg.Pool | pg.PoolClient;

const MIGRATIONS = new URL("../migrations/", import.meta.url);
/** Any fixed number: it stops two servers migrating at the same time. */
const MIGRATION_LOCK = 7_264_001;

export function connect(databaseUrl: string): Database {
  const db = new pg.Pool({ connectionString: databaseUrl });
  // Without a listener, losing an idle connection would stop the server.
  db.on("error", (error) => console.error("Database connection lost", error));
  return db;
}

export async function inTransaction<T>(
  db: Database,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await db.connect();
  let broken = false;
  try {
    await client.query("begin");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}

/** Runs each file in `migrations` that this database hasn't had yet, in order. */
export async function migrate(db: Database): Promise<void> {
  const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith(".sql")).sort();
  await inTransaction(db, async (client) => {
    await client.query("select pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    await client.query("create table if not exists migrations (name text primary key)");
    const { rows } = await client.query<{ name: string }>("select name from migrations");
    const done = new Set(rows.map((row) => row.name));
    for (const file of files) {
      if (done.has(file)) continue;
      await client.query(await readFile(new URL(file, MIGRATIONS), "utf8"));
      await client.query("insert into migrations (name) values ($1)", [file]);
    }
  });
}

export function isUniqueViolation(error: unknown, constraint: string): boolean {
  return (
    error instanceof pg.DatabaseError &&
    error.code === "23505" &&
    error.constraint === constraint
  );
}

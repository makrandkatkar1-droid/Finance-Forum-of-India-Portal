import { Pool, type PoolClient } from "pg";

declare global {
  // eslint-disable-next-line no-var
  var _pgPool: Pool | undefined;
}

export const pool =
  global._pgPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
  });

if (process.env.NODE_ENV !== "production") {
  global._pgPool = pool;
}

export async function query(text: string, params?: unknown[]) {
  return pool.query(text, params);
}

// Run several statements as one unit: either all of them are saved or none are.
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function logAudit(actorId: string | null, actorName: string, table: string, recordId: string | null, action: string) {
  await query(
    `INSERT INTO audit_log (user_id, actor_name, table_name, record_id, action) VALUES ($1,$2,$3,$4,$5)`,
    [actorId, actorName, table, recordId, action]
  );
}

// External marks can be split into sections, stored alongside the internal
// sections in assessment_components with kind = 'external'. Older databases
// don't have that column yet, so add it the first time it's needed (once per
// server start). Existing sections become 'internal', which is what they were.
let ensureKindPromise: Promise<void> | null = null;
export function ensureComponentKind(): Promise<void> {
  if (!ensureKindPromise) {
    ensureKindPromise = (async () => {
      const has = await pool.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'assessment_components' AND column_name = 'kind'`
      );
      if (has.rows.length === 0) {
        await pool.query(
          "ALTER TABLE assessment_components ADD COLUMN IF NOT EXISTS kind VARCHAR(10) NOT NULL DEFAULT 'internal'"
        );
      }
    })().catch((err) => { ensureKindPromise = null; throw err; });
  }
  return ensureKindPromise;
}

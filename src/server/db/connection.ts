import { Pool, type PoolClient } from "pg";

let appPool: Pool | undefined;
let workerPool: Pool | undefined;

export function getPool(role: "app" | "worker" = "app") {
  const current = role === "app" ? appPool : workerPool;
  if (current) return current;

  const name = role === "app" ? "DATABASE_URL" : "DATABASE_WORKER_URL";
  const connectionString = process.env[name];
  if (!connectionString) throw new Error(`${name} is required`);
  const pool = new Pool({
    connectionString,
    max: role === "app" ? 8 : 4,
    connectionTimeoutMillis: 2500,
    query_timeout: 4500,
  });
  pool.on("error", () => console.error("Database idle connection error"));
  if (role === "app") appPool = pool;
  else workerPool = pool;
  return pool;
}

export async function tenantTransaction<T>(
  tenantId: string,
  operation: (client: PoolClient) => Promise<T>,
  role: "app" | "worker" = "app",
  consistentRead = false,
): Promise<T> {
  const client = await getPool(role).connect();
  let releaseError: Error | undefined;
  try {
    await client.query(consistentRead ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
    await client.query(
      `SELECT set_config('livnext.tenant_id', $1, true),
        set_config('statement_timeout', '4000', true),
        set_config('idle_in_transaction_session_timeout', '5000', true)`,
      [tenantId],
    );
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => { releaseError = new Error("Database transaction rollback failed"); });
    throw error;
  } finally {
    client.release(releaseError);
  }
}

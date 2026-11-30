/**
 * Postgres client for TEST environment data validation tests.
 *
 * Connects to the Opsera TEST Postgres instance using env vars from .env.
 * Credentials: PG_TEST_HOST / PG_TEST_PORT / PG_TEST_DB / PG_TEST_USER / PG_TEST_PASSWORD
 *
 * NOTE: Requires active TEST VPN connection.
 */

import { Pool, type PoolClient } from 'pg';

export type PostgresClient = {
  query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;
  close: () => Promise<void>;
};

function loadPgConfig() {
  const host = process.env.PG_TEST_HOST?.trim();
  const port = parseInt(process.env.PG_TEST_PORT ?? '5432', 10);
  const database = process.env.PG_TEST_DB?.trim();
  const user = process.env.PG_TEST_USER?.trim();
  const password = process.env.PG_TEST_PASSWORD?.trim();

  if (!host || !database || !user || !password) {
    throw new Error(
      'PG_TEST_HOST, PG_TEST_DB, PG_TEST_USER and PG_TEST_PASSWORD must be set in .env for Postgres data validation tests.'
    );
  }

  return {
    host,
    port,
    database,
    user,
    password,
    ssl: process.env.PG_TEST_SSLMODE === 'disable' ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 30_000,
    max: 5,
  };
}

export async function createPostgresClient(): Promise<PostgresClient> {
  const config = loadPgConfig();
  const pool = new Pool(config);

  // Validate connection immediately
  const client: PoolClient = await pool.connect();
  client.release();
  console.log(`[Postgres] Connected to ${config.host}:${config.port}/${config.database} as ${config.user}`);

  return {
    query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> => {
      const res = await pool.query(sql, params);
      return res.rows as T[];
    },
    close: async () => {
      await pool.end();
      console.log('[Postgres] Connection pool closed.');
    },
  };
}

/**
 * Databricks SQL client for data validation tests.
 *
 * Connects via @databricks/sql using OAuth (service principal) or PAT auth.
 * Credentials are read from env vars (set in .env, never committed).
 *
 * Usage:
 *   const db = await createDatabricksClient();
 *   const rows = await db.query('SELECT COUNT(*) AS cnt FROM ...');
 *   await db.close();
 */

import { DBSQLClient } from '@databricks/sql';
import type { IDBSQLSession } from '@databricks/sql/dist/contracts/IDBSQLSession';

export type DatabricksConfig = {
  host: string;
  httpPath: string;
  authType: 'pat' | 'oauth';
  token?: string;
  clientId?: string;
  clientSecret?: string;
  catalog: string;
  schema: string;
};

export type DatabricksClient = {
  query: <T = Record<string, unknown>>(sql: string) => Promise<T[]>;
  close: () => Promise<void>;
  config: DatabricksConfig;
};

function loadConfig(): DatabricksConfig {
  const host = process.env.DATABRICKS_HOST?.trim();
  const httpPath = process.env.DATABRICKS_HTTP_PATH?.trim();
  if (!host || !httpPath) {
    throw new Error(
      'DATABRICKS_HOST and DATABRICKS_HTTP_PATH must be set. ' +
      'Add them to .env for data validation tests.'
    );
  }

  const authType = (process.env.DATABRICKS_AUTH_TYPE ?? 'pat').toLowerCase() as 'pat' | 'oauth';

  return {
    host,
    httpPath,
    authType,
    token: process.env.DATABRICKS_TOKEN?.trim(),
    clientId: process.env.DATABRICKS_CLIENT_ID?.trim(),
    clientSecret: process.env.DATABRICKS_CLIENT_SECRET?.trim(),
    catalog: process.env.DATABRICKS_CATALOG?.trim() || 'opsera_test',
    schema: process.env.DATABRICKS_SCHEMA?.trim() || 'consumption_layer',
  };
}

export async function createDatabricksClient(): Promise<DatabricksClient> {
  const config = loadConfig();

  const client = new DBSQLClient();

  const connOpts: Record<string, unknown> = {
    host: config.host,
    path: config.httpPath,
  };

  if (config.authType === 'oauth') {
    if (!config.clientId || !config.clientSecret) {
      throw new Error('DATABRICKS_CLIENT_ID and DATABRICKS_CLIENT_SECRET required for OAuth auth.');
    }
    connOpts.authType = 'databricks-oauth';
    connOpts.oauthClientId = config.clientId;
    connOpts.oauthClientSecret = config.clientSecret;
  } else {
    if (!config.token) {
      throw new Error('DATABRICKS_TOKEN required for PAT auth.');
    }
    connOpts.token = config.token;
  }

  const connection = await client.connect(connOpts);
  const session: IDBSQLSession = await connection.openSession({
    initialCatalog: config.catalog,
    initialSchema: config.schema,
  });

  return {
    config,

    async query<T = Record<string, unknown>>(sql: string): Promise<T[]> {
      const op = await session.executeStatement(sql, { runAsync: true });
      const result = await op.fetchAll();
      await op.close();
      return result as T[];
    },

    async close() {
      try { await session.close(); } catch { /* ignore */ }
      try { await connection.close(); } catch { /* ignore */ }
      try { await client.close(); } catch { /* ignore */ }
    },
  };
}

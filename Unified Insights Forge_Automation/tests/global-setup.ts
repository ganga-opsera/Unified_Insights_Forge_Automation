import dotenv from 'dotenv';
dotenv.config({ override: true });
import * as fs   from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

/**
 * Writes a run-token before tests start.
 * global-teardown reads and consumes this token — if it is absent or the env
 * doesn't match, no Slack notification is posted. This prevents stale or
 * cross-env notifications from accidental manual teardown invocations.
 */
export default async function globalSetup(): Promise<void> {
  const reportsDir = path.join(process.cwd(), 'reports');
  if (!fs.existsSync(reportsDir)) {
    fs.mkdirSync(reportsDir, { recursive: true });
  }

  const token = {
    env:       (process.env.VISUAL_FORGE_ENV ?? 'test').toUpperCase(),
    runId:     crypto.randomUUID(),
    startedAt: new Date().toISOString(),
  };

  fs.writeFileSync(
    path.join(reportsDir, '.run-token.json'),
    JSON.stringify(token, null, 2),
  );

  console.log(`[setup] Run token written — env: ${token.env}, runId: ${token.runId}`);
}

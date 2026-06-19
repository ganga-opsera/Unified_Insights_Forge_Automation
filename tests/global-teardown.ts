import 'dotenv/config';
import * as fs from 'fs';
import * as https from 'https';
import * as path from 'path';

const WEBHOOK_URL = process.env.SLACK_INSIGHTS_WEBHOOK ?? '';

// ── Slack HTTP helper ─────────────────────────────────────────────────────────

function postToSlack(webhookUrl: string, payload: object): Promise<void> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const url  = new URL(webhookUrl);
    const req  = https.request(
      {
        hostname: url.hostname,
        port: 443,
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(data, 'utf8')
        },
        timeout: 10_000
      },
      res => {
        let body = '';
        res.on('data', (c: Buffer) => { body += c; });
        res.on('end', () => {
          if (res.statusCode === 200) resolve();
          else reject(new Error(`Slack responded ${res.statusCode}: ${body}`));
        });
      }
    );
    req.on('error',   reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Slack request timed out')); });
    req.write(data);
    req.end();
  });
}

// ── Results JSON types (Playwright JSON reporter shape) ───────────────────────

interface SpecResult { title: string; ok: boolean; }
interface Suite { title: string; specs?: SpecResult[]; suites?: Suite[]; }
interface JsonResults {
  stats: {
    startTime: string;
    duration: number;
    expected: number;
    unexpected: number;
    skipped: number;
    flaky: number;
  };
  suites: Suite[];
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function collectTests(suites: Suite[], ancestors: string[] = []): { name: string; ok: boolean }[] {
  const results: { name: string; ok: boolean }[] = [];
  for (const suite of suites) {
    const crumbs = [...ancestors, suite.title].filter(Boolean);
    for (const spec of suite.specs ?? []) {
      results.push({ name: [...crumbs, spec.title].filter(Boolean).join(' › '), ok: spec.ok });
    }
    if (suite.suites) results.push(...collectTests(suite.suites, crumbs));
  }
  return results;
}

function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

// ── Global teardown entry point ───────────────────────────────────────────────

export default async function globalTeardown(): Promise<void> {
  if (!WEBHOOK_URL) {
    console.log('Slack: SLACK_INSIGHTS_WEBHOOK not set — skipping notification');
    return;
  }

  const resultsPath = path.resolve(__dirname, '../reports/results.json');
  if (!fs.existsSync(resultsPath)) {
    console.log('Slack: reports/results.json not found — skipping notification');
    return;
  }

  let results: JsonResults;
  try {
    results = JSON.parse(fs.readFileSync(resultsPath, 'utf8')) as JsonResults;
  } catch {
    console.log('Slack: could not parse reports/results.json — skipping notification');
    return;
  }

  const { stats, suites } = results;
  const env      = (process.env.VISUAL_FORGE_ENV ?? 'test').toUpperCase();
  const total    = stats.expected + stats.unexpected + stats.skipped;
  const passed   = stats.expected;
  const failed   = stats.unexpected;
  const skipped  = stats.skipped;
  const flaky    = stats.flaky;
  const duration = formatDuration(stats.duration);
  const allGood  = failed === 0;

  const allTests    = collectTests(suites);
  const passedTests = allTests.filter(t =>  t.ok).map(t => t.name);
  const failedTests = allTests.filter(t => !t.ok).map(t => t.name);
  const timestamp   = new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour12: false,
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });

  // ── Build Slack message ─────────────────────────────────────────────────────
  let text = `${allGood ? '✅' : '❌'} *Unified Insights Forge — ${env}*\n`;
  text += `*Result:* ${allGood ? 'All tests passed' : `${failed} test(s) failed`}\n\n`;

  text += `📊 *Summary*\n`;
  text += `• Total: *${total}*  |  Passed: *${passed}*  |  Failed: *${failed}*`;
  if (skipped) text += `  |  Skipped: *${skipped}*`;
  if (flaky)   text += `  |  Flaky: *${flaky}*`;
  text += `\n• Duration: *${duration}*\n`;

  if (passedTests.length > 0) {
    text += `\n✅ *Passed Tests (${passedTests.length}):*\n`;
    passedTests.slice(0, 20).forEach(t => { text += `• ${t}\n`; });
    if (passedTests.length > 20)
      text += `• _…and ${passedTests.length - 20} more_\n`;
  }

  if (failedTests.length > 0) {
    text += `\n🔴 *Failed Tests (${failedTests.length}):*\n`;
    failedTests.slice(0, 15).forEach(t => { text += `• ${t}\n`; });
    if (failedTests.length > 15)
      text += `• _…and ${failedTests.length - 15} more_\n`;
  }

  text += `\n_${timestamp} IST_`;

  const payload = {
    username:   'Unified Insights Forge Bot',
    icon_emoji: allGood ? ':white_check_mark:' : ':x:',
    text
  };

  try {
    await postToSlack(WEBHOOK_URL, payload);
    console.log('Slack: notification sent to #insights-playwright-execution-notification');
  } catch (err) {
    // Non-fatal — don't fail the test run because of a Slack error
    console.error('Slack: notification failed —', (err as Error).message);
  }
}

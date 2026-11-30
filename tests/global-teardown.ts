import 'dotenv/config';
import * as fs from 'fs';
import * as https from 'https';
import * as http from 'http';
import * as path from 'path';

const WEBHOOK_URL  = process.env.SLACK_INSIGHTS_WEBHOOK ?? '';
const BOT_TOKEN    = process.env.SLACK_BOT_TOKEN ?? '';
const CHANNEL_ID   = process.env.SLACK_CHANNEL_ID ?? '';

// ── Slack HTTP helper (webhook / JSON) ────────────────────────────────────────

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

// ── Slack Bot API helper ──────────────────────────────────────────────────────
// files.getUploadURLExternal and files.completeUploadExternal require
// application/x-www-form-urlencoded; all other methods use JSON.

function callSlackApi(method: string, payload: object): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const useForm = method === 'files.getUploadURLExternal' || method === 'files.completeUploadExternal';
    let data: string;
    let contentType: string;

    if (useForm) {
      // files.getUploadURLExternal only accepts form-encoded (not JSON)
      data = Object.entries(payload as Record<string, unknown>)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join('&');
      contentType = 'application/x-www-form-urlencoded';
    } else {
      data = JSON.stringify(payload);
      contentType = 'application/json; charset=utf-8';
    }

    const req  = https.request(
      {
        hostname: 'slack.com',
        port: 443,
        path: `/api/${method}`,
        method: 'POST',
        headers: {
          'Content-Type':   contentType,
          'Content-Length': Buffer.byteLength(data, 'utf8'),
          'Authorization': `Bearer ${BOT_TOKEN}`
        },
        timeout: 15_000
      },
      res => {
        let body = '';
        res.on('data', (c: Buffer) => { body += c; });
        res.on('end', () => {
          try {
            const json = JSON.parse(body) as Record<string, unknown>;
            if (json.ok) resolve(json);
            else reject(new Error(`Slack API ${method} failed: ${json.error ?? body}`));
          } catch {
            reject(new Error(`Slack API ${method}: could not parse response: ${body}`));
          }
        });
      }
    );
    req.on('error',   reject);
    req.on('timeout', () => { req.destroy(); reject(new Error(`Slack API ${method} timed out`)); });
    req.write(data);
    req.end();
  });
}

// ── Resolve a channel name (#channel-name) to its Slack channel ID ───────────
// Falls back to the raw value if resolution is not possible (e.g. missing scope).
// The Files API accepts both real IDs (C0XXXXXXXXX) and channel names on most plans.

async function resolveChannelId(nameOrId: string): Promise<string> {
  // If it already looks like a channel ID (starts with C and is alphanumeric), use as-is
  if (/^C[A-Z0-9]{6,}/i.test(nameOrId)) return nameOrId;

  // Strip leading # for comparison
  const targetName = nameOrId.replace(/^#/, '').toLowerCase();

  try {
    // Paginate through conversations.list to find the channel
    let cursor: string | undefined;
    do {
      const params: Record<string, unknown> = { types: 'public_channel,private_channel', limit: 200 };
      if (cursor) params.cursor = cursor;

      const resp = await callSlackApi('conversations.list', params) as {
        channels: Array<{ id: string; name: string }>;
        response_metadata?: { next_cursor?: string };
      };

      const match = resp.channels.find(c => c.name.toLowerCase() === targetName);
      if (match) return match.id;

      cursor = resp.response_metadata?.next_cursor ?? undefined;
    } while (cursor);

    // Channel not found even after full list — fall back to raw value
    console.log(`Slack: channel "${nameOrId}" not found in conversations.list — using name directly`);
    return nameOrId;

  } catch (err) {
    // missing_scope or other API error — fall back to the raw value
    // The Files API on many Slack plans accepts channel names directly
    console.log(`Slack: channel resolution skipped (${(err as Error).message}) — using "${nameOrId}" directly`);
    return nameOrId;
  }
}

// ── Upload a single file using the 3-step Files API (2025+ preferred method) ──

async function uploadFileToSlack(
  filePath: string,
  channelId: string,
  initialComment: string
): Promise<void> {
  const filename = path.basename(filePath);
  const content  = fs.readFileSync(filePath);
  const fileSize = content.length;

  // Step 1 — get a pre-signed upload URL
  const urlResp = await callSlackApi('files.getUploadURLExternal', {
    filename,
    length: fileSize
  }) as { upload_url: string; file_id: string };

  const uploadUrl = urlResp.upload_url;
  const fileId    = urlResp.file_id;

  // Step 2 — PUT file content to the pre-signed URL
  await new Promise<void>((resolve, reject) => {
    const parsedUrl = new URL(uploadUrl);
    const isHttps   = parsedUrl.protocol === 'https:';
    const transport = isHttps ? https : http;

    const req = transport.request(
      {
        hostname: parsedUrl.hostname,
        port: isHttps ? 443 : 80,
        path: parsedUrl.pathname + parsedUrl.search,
        method: 'POST',
        headers: {
          'Content-Type':   'text/html',
          'Content-Length': fileSize
        },
        timeout: 30_000
      },
      res => {
        let body = '';
        res.on('data', (c: Buffer) => { body += c; });
        res.on('end', () => {
          if (res.statusCode && res.statusCode < 400) resolve();
          else reject(new Error(`File upload PUT failed ${res.statusCode}: ${body}`));
        });
      }
    );
    req.on('error',   reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('File upload PUT timed out')); });
    req.write(content);
    req.end();
  });

  // Step 3 — complete the upload and share to channel
  await callSlackApi('files.completeUploadExternal', {
    files: [{ id: fileId, title: filename }],
    channel_id: channelId,
    initial_comment: initialComment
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

/** Find today's latest report files matching a pattern in the reports/ folder. */
function findLatestReports(reportsDir: string, patterns: string[]): string[] {
  if (!fs.existsSync(reportsDir)) return [];

  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const files: string[] = [];

  for (const pattern of patterns) {
    const matches = fs.readdirSync(reportsDir)
      .filter(f => f.includes(pattern) && f.includes(today) && f.endsWith('.html'))
      .sort()
      .reverse(); // latest first
    if (matches.length > 0) files.push(path.join(reportsDir, matches[0]));
  }

  return files;
}

// ── Global teardown entry point ───────────────────────────────────────────────

export default async function globalTeardown(): Promise<void> {
  const env      = (process.env.VISUAL_FORGE_ENV ?? 'test').toUpperCase();
  const reportsDir = path.resolve(__dirname, '../reports');

  // ── Slack gate: only post when explicitly opted-in ─────────────────────────
  // Run with SLACK_NOTIFY=true to send results to Slack.
  // Without this flag, no messages or file uploads are sent — ever.
  if (process.env.SLACK_NOTIFY !== 'true') {
    console.log('Slack: skipped (set SLACK_NOTIFY=true to enable notifications)');
    return;
  }

  // ── 1. Webhook notification (summary text) ──────────────────────────────────

  if (!WEBHOOK_URL) {
    console.log('Slack: SLACK_INSIGHTS_WEBHOOK not set — skipping notification');
  } else {
    const resultsPath = path.join(reportsDir, 'results.json');
    if (!fs.existsSync(resultsPath)) {
      console.log('Slack: reports/results.json not found — skipping notification');
    } else {
      let results: JsonResults | null = null;
      try {
        results = JSON.parse(fs.readFileSync(resultsPath, 'utf8')) as JsonResults;
      } catch {
        console.log('Slack: could not parse reports/results.json — skipping notification');
      }

      if (results) {
        const { stats, suites } = results;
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

        // Mention that HTML reports are being uploaded if bot token is set
        if (BOT_TOKEN && CHANNEL_ID) {
          text += `\n📎 _Uploading HTML reports to this channel…_`;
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
          console.error('Slack: webhook notification failed —', (err as Error).message);
        }
      }
    }
  }

  // ── 2. HTML report file uploads (requires SLACK_BOT_TOKEN + SLACK_CHANNEL_ID) ──

  if (!BOT_TOKEN || !CHANNEL_ID) {
    if (!BOT_TOKEN) console.log('Slack: SLACK_BOT_TOKEN not set — skipping HTML report upload');
    if (!CHANNEL_ID) console.log('Slack: SLACK_CHANNEL_ID not set — skipping HTML report upload');
    return;
  }

  // Patterns to look for — upload the latest of each type from today
  const reportPatterns = [
    'uat-test-summary',
    'uat-defect-report',
    'defect-report-test',
    'defect-report-uat',
    'defect-report-prod',
    'visualforge-persona-tab-report',
    'visualforge-concept-tab-report',
    'visualforge-side-navigation-report',
    'visualforge-mapping-studio-report',
    'visualforge-login-report',
  ];

  const reportFiles = findLatestReports(reportsDir, reportPatterns);

  if (reportFiles.length === 0) {
    console.log('Slack: no HTML reports found for today — skipping file upload');
    return;
  }

  console.log(`Slack: uploading ${reportFiles.length} HTML report(s)…`);

  // Use channel ID directly (SLACK_CHANNEL_ID should be the real ID e.g. C094VRXHQBD)
  const resolvedChannelId = CHANNEL_ID.replace(/['"]/g, '');
  console.log(`Slack: using channel → ${resolvedChannelId}`);

  let uploadedCount = 0;

  for (const filePath of reportFiles) {
    const filename = path.basename(filePath);
    try {
      const comment = `📋 *${filename}* — ${env} run ${new Date().toISOString().slice(0, 10)}`;
      await uploadFileToSlack(filePath, resolvedChannelId, comment);
      console.log(`Slack: uploaded ${filename}`);
      uploadedCount++;
    } catch (err) {
      console.error(`Slack: failed to upload ${filename} —`, (err as Error).message);
    }
  }

  if (uploadedCount > 0) {
    console.log(`Slack: ${uploadedCount}/${reportFiles.length} HTML report(s) uploaded successfully`);
  }
}

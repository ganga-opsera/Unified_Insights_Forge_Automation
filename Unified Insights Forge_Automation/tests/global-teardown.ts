import dotenv from 'dotenv';
dotenv.config();
import * as fs    from 'fs';
import * as https from 'https';
import * as path  from 'path';

const WEBHOOK_URL  = process.env.SLACK_INSIGHTS_WEBHOOK ?? '';
const BOT_TOKEN    = process.env.SLACK_BOT_TOKEN   ?? '';
const CHANNEL_ID   = (process.env.SLACK_CHANNEL_ID ?? '').replace(/['"]/g, '');

// ── Slack webhook ─────────────────────────────────────────────────────────────

function postToSlack(webhookUrl: string, payload: object): Promise<void> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const url  = new URL(webhookUrl);
    const req  = https.request(
      {
        hostname: url.hostname, port: 443,
        path: url.pathname + url.search, method: 'POST',
        headers: {
          'Content-Type':   'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(data, 'utf8'),
        },
        timeout: 10_000,
      },
      res => {
        let body = '';
        res.on('data', (c: Buffer) => { body += c; });
        res.on('end', () => {
          if (res.statusCode === 200) resolve();
          else reject(new Error(`Slack ${res.statusCode}: ${body}`));
        });
      }
    );
    req.on('error',   reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Slack timed out')); });
    req.write(data);
    req.end();
  });
}

// ── Slack file upload (v2 API: getUploadURLExternal → PUT → completeUploadExternal) ──

/** Call a Slack Web API method with a Bot token. */
function slackApi(method: string, params: object, useForm = false): Promise<Record<string, unknown>> {
  const body = useForm
    ? Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')
    : JSON.stringify(params);
  const contentType = useForm ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8';

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'slack.com', port: 443,
        path: `/api/${method}`, method: 'POST',
        headers: {
          'Content-Type':   contentType,
          'Authorization':  `Bearer ${BOT_TOKEN}`,
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: 30_000,
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          let parsed: Record<string, unknown>;
          try { parsed = JSON.parse(Buffer.concat(chunks).toString()); }
          catch { reject(new Error(`${method}: invalid JSON response`)); return; }
          if (!parsed.ok) reject(new Error(`${method} failed: ${parsed.error}`));
          else resolve(parsed);
        });
      }
    );
    req.on('error',   reject);
    req.on('timeout', () => { req.destroy(); reject(new Error(`${method} timed out`)); });
    req.write(body);
    req.end();
  });
}

/** PUT raw bytes to the Slack-provided upload URL, following one redirect if needed. */
function putFileToSlack(uploadUrl: string, content: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    function doPut(url: string) {
      const u = new URL(url);
      const req = https.request(
        {
          hostname: u.hostname, port: 443,
          path: u.pathname + u.search, method: 'PUT',
          headers: {
            'Content-Type':   'text/html; charset=utf-8',
            'Content-Length': content.length,
          },
          timeout: 60_000,
        },
        res => {
          // Follow 301/302/307/308 redirects once
          if ((res.statusCode === 301 || res.statusCode === 302 ||
               res.statusCode === 307 || res.statusCode === 308) && res.headers.location) {
            console.log(`Slack upload: following redirect → ${res.headers.location}`);
            res.resume(); // discard body
            doPut(res.headers.location);
            return;
          }
          res.resume(); // consume body to free socket
          res.on('end', () => {
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) resolve();
            else reject(new Error(`PUT upload returned HTTP ${res.statusCode}`));
          });
        }
      );
      req.on('error',   reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('PUT upload timed out')); });
      req.write(content);
      req.end();
    }
    doPut(uploadUrl);
  });
}

/**
 * Upload an HTML file to Slack using the v2 3-step flow.
 * Requires SLACK_BOT_TOKEN (files:write scope) and SLACK_CHANNEL_ID.
 */
async function uploadHtmlToSlack(filePath: string, title: string, comment: string): Promise<void> {
  if (!BOT_TOKEN) {
    console.log('Slack upload: ❌ SLACK_BOT_TOKEN not set — skipping HTML upload');
    console.log('Slack upload: Fix: add SLACK_BOT_TOKEN=REDACTED_SLACK_TOKEN... to your .env file');
    return;
  }
  if (!CHANNEL_ID) {
    console.log('Slack upload: ❌ SLACK_CHANNEL_ID not set — skipping HTML upload');
    console.log('Slack upload: Fix: add SLACK_CHANNEL_ID=C0... to your .env file');
    return;
  }
  if (!fs.existsSync(filePath)) {
    console.log(`Slack upload: ❌ file not found: ${filePath}`);
    return;
  }

  const content  = fs.readFileSync(filePath);
  const filename = path.basename(filePath);
  console.log(`Slack upload: uploading "${filename}" (${(content.length / 1024).toFixed(1)} KB) to channel ${CHANNEL_ID}`);

  // Step 1 — get upload URL
  const r1 = await slackApi('files.getUploadURLExternal', { filename, length: content.length }, true) as any;
  console.log(`Slack upload: ✅ got upload URL (file_id: ${r1.file_id})`);

  // Step 2 — PUT file bytes to upload URL
  await putFileToSlack(r1.upload_url, content);
  console.log('Slack upload: ✅ bytes transferred');

  // Step 3 — complete upload and share to channel
  await slackApi('files.completeUploadExternal', {
    files:          [{ id: r1.file_id, title }],
    channel_id:     CHANNEL_ID,
    initial_comment: comment,
  });
  console.log(`Slack upload: ✅ "${filename}" shared to channel successfully`);
}

// ── JSON results types (Playwright JSON reporter shape) ───────────────────────

interface TestError  { message?: string; value?: string; }
interface TestResult { status: string; errors?: TestError[]; }
interface PwTest     { status: string; results?: TestResult[]; }
interface SpecResult { title: string; ok: boolean; tests?: PwTest[]; }
interface Suite      { title: string; specs?: SpecResult[]; suites?: Suite[]; }
interface JsonResults {
  stats: {
    startTime: string; duration: number;
    expected: number; unexpected: number; skipped: number; flaky: number;
  };
  suites: Suite[];
}

// ── Friendly suite names (spec filename stem → display label) ─────────────────

const SUITE_NAMES: Record<string, string> = {
  'visualforge-login-page-ui':                                'Login Page UI',
  'visualforge-login':                                        'Login & Logout',
  'visualforge-side-navigation':                              'Side Navigation',
  'visualforge-persona-view-date-filter':                     'Persona Views – Date Filter',
  'visualforge-persona-view-tab-validation':                  'Persona Views – Tab Validation',
  'visualforge-concept-view-innerloop-tokenomics-date-filter':'Concept Views – Inner Loop Date Filter',
  'visualforge-concept-view-outerloop-dvi-date-filter':       'Concept Views – Outer Loop DVI Date Filter',
  'visualforge-concept-view-tab-validation':                  'Concept Views – Tab Validation',
  'visualforge-mapping-studio-creation':                      'Mapping Studio – Creation + Data Sources',
  'visualforge-etl-validation':                               'ETL Control Center – Validation',
  'tokenomics-data-validation':                               'Tokenomics – Data Validation',
  'visualforge-rbac-admin-role-login':                        'RBAC – Admin Role',
  'visualforge-rbac-developer-role-login':                    'RBAC – Developer Role',
  'visualforge-rbac-leadership-role-login':                   'RBAC – Leadership Role',
  'visualforge-rbac-manager-role-login':                      'RBAC – Manager Role',
  'visualforge-rbac-security-role-login':                     'RBAC – Security Role',
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDuration(ms: number): string {
  const mins = ms / 60_000;
  return mins >= 1 ? `${mins.toFixed(1)} min` : `${Math.round(ms / 1000)}s`;
}

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
}

function collectAllSpecs(suite: Suite): SpecResult[] {
  const list: SpecResult[] = [...(suite.specs ?? [])];
  for (const sub of suite.suites ?? []) list.push(...collectAllSpecs(sub));
  return list;
}

function getFirstError(spec: SpecResult): string {
  for (const t of spec.tests ?? []) {
    for (const r of t.results ?? []) {
      for (const e of r.errors ?? []) {
        const raw = e.message ?? e.value ?? '';
        if (!raw) continue;
        const clean = stripAnsi(raw).trim();

        // Playwright puts the custom message BEFORE the `expect(received)...` assertion line.
        // Find where the assertion boilerplate starts and take everything before it.
        const assertStart = clean.search(/\n?\s*expect\s*\([^)]*\)\.[a-zA-Z]/);
        if (assertStart > 0) {
          const customPart = clean.slice(0, assertStart).trim();
          if (customPart) {
            const lines = customPart
              .split('\n')
              .map(l => l.replace(/^Error:\s*/i, '').trim())
              .filter(Boolean);
            // Return up to 2 meaningful lines joined clearly
            return lines.slice(0, 2).join(' — ').slice(0, 220);
          }
        }

        // No assertion separator: just return the first meaningful line
        const firstMeaningful = clean
          .split('\n')
          .map(l => l.replace(/^Error:\s*/i, '').trim())
          .find(l => l && !/^expect\s*\(/.test(l));
        return (firstMeaningful ?? clean.split('\n')[0]).slice(0, 220);
      }
    }
  }
  return '';
}

function extractFailedTCs(titles: string[]): string {
  const nums = [...new Set(
    titles.map(t => t.match(/TC-?(\d+)/i)?.[1]).filter(Boolean) as string[]
  )];
  if (!nums.length) return '';
  if (nums.length <= 6) return nums.map(n => `TC-${n}`).join('/');
  return `TC-${nums.slice(0, 4).join('/TC-')} +${nums.length - 4} more`;
}

function inferSeverity(text: string): 'HIGH' | 'MED' | 'LOW' {
  const t = text.toLowerCase();
  if (/\b(403|401|500|502)\b/.test(t))                    return 'HIGH';
  if (/login|logout|sign.?in|auth|credential/.test(t))    return 'HIGH';
  if (/enddate|n-1|date.*mismatch|api.*param/.test(t))    return 'HIGH';
  if (/env.*mismatch|environment.*prod/.test(t))          return 'HIGH';
  if (/timeout|load.?time|etl|last.synced|rbac|role/.test(t)) return 'MED';
  return 'LOW';
}

// ── Per-suite result ──────────────────────────────────────────────────────────

interface SuiteResult {
  friendlyName:  string;
  passed: number; failed: number; total: number;
  failedTitles:  string[];
  sampleError:   string;
  isDateFilter:  boolean;
}

function buildSuiteResults(topSuites: Suite[]): SuiteResult[] {
  return topSuites.map(top => {
    const stem        = path.basename(top.title).replace(/\.spec\.[jt]s$/, '');
    const friendlyName = SUITE_NAMES[stem] ?? stem;
    const allSpecs    = collectAllSpecs(top);
    const passed      = allSpecs.filter(s =>  s.ok).length;
    const failed      = allSpecs.filter(s => !s.ok).length;
    const failedSpecs = allSpecs.filter(s => !s.ok);
    return {
      friendlyName,
      passed, failed,
      total:        allSpecs.length,
      failedTitles: failedSpecs.map(s => s.title),
      sampleError:  failedSpecs.map(getFirstError).find(Boolean) ?? '',
      isDateFilter: /date.filter/i.test(friendlyName),
    };
  });
}

function formatSuiteLine(sr: SuiteResult): string {
  const icon = sr.failed === 0 ? '✅' : sr.passed === 0 ? '❌' : '⚠️';
  let line   = `${icon} ${sr.friendlyName} — ${sr.passed}/${sr.total}`;

  if (sr.failed > 0) {
    const tcs = extractFailedTCs(sr.failedTitles);
    if (tcs) line += `  _(${tcs} fail)_`;
  } else if (sr.isDateFilter) {
    line += `  _(all n-1 ✓)_`;
  } else if (sr.friendlyName.includes('Mapping Studio')) {
    line += `  _(TC-01→TC-23)_`;
  }

  return line;
}

// ── Defects ───────────────────────────────────────────────────────────────────

interface Defect { id: string; severity: 'HIGH' | 'MED' | 'LOW'; line: string; }

function buildDefects(suiteResults: SuiteResult[]): Defect[] {
  const defects: Defect[] = [];
  let n = 1;
  for (const sr of suiteResults) {
    if (sr.failed === 0) continue;
    const sev   = inferSeverity(sr.sampleError + ' ' + sr.friendlyName);
    // Strip leading env prefix like "[PROD] Developer Role RBAC failures:" for a cleaner brief
    const rawError = sr.sampleError.replace(/^\[(?:PROD|UAT|TEST)\][^:]*:\s*/i, '').trim();
    const brief = rawError.length > 0
      ? rawError.slice(0, 190)
      : `${sr.failed}/${sr.total} test(s) failed`;
    defects.push({
      id:       `DEF-${String(n++).padStart(2, '0')}`,
      severity: sev,
      line:     `${sr.friendlyName}: ${brief}`,
    });
  }
  // Sort HIGH → MED → LOW
  const order = { HIGH: 0, MED: 1, LOW: 2 };
  defects.sort((a, b) => order[a.severity] - order[b.severity]);
  // Re-number after sort
  defects.forEach((d, i) => { d.id = `DEF-${String(i + 1).padStart(2, '0')}`; });
  return defects;
}

// ── Global teardown entry point ───────────────────────────────────────────────

export default async function globalTeardown(): Promise<void> {
  console.log('\n──────────────────────────────────────────');
  console.log('Slack: globalTeardown starting...');
  console.log(`Slack: SLACK_INSIGHTS_WEBHOOK = ${WEBHOOK_URL ? '✅ set' : '❌ NOT SET'}`);
  console.log(`Slack: VISUAL_FORGE_ENV       = ${process.env.VISUAL_FORGE_ENV ?? '(not set, default: test)'}`);
  console.log(`Slack: FORCE_NOTIFY           = ${process.env.FORCE_NOTIFY ?? '(not set)'}`);
  console.log('──────────────────────────────────────────\n');

  if (!WEBHOOK_URL) {
    console.log('Slack: ❌ SLACK_INSIGHTS_WEBHOOK not set — skipping notification');
    console.log('Slack: Fix: add SLACK_INSIGHTS_WEBHOOK=https://hooks.slack.com/... to your .env file');
    return;
  }

  const reportsDir  = path.join(process.cwd(), 'reports');
  const resultsPath = path.join(reportsDir, 'results.json');
  const tokenPath   = path.join(reportsDir, '.run-token.json');

  console.log(`Slack: reportsDir  = ${reportsDir}`);
  console.log(`Slack: resultsPath = ${resultsPath} (${fs.existsSync(resultsPath) ? '✅ exists' : '❌ NOT FOUND'})`);
  console.log(`Slack: tokenPath   = ${tokenPath}   (${fs.existsSync(tokenPath)   ? '✅ exists' : '❌ NOT FOUND'})`);

  // ── Run-token guard ───────────────────────────────────────────────────────
  // A run-token is written by globalSetup at the START of each real test run.
  // It records the env + a unique runId. Teardown verifies the token exists
  // and matches the current env before posting. This prevents stale or
  // cross-env notifications even when FORCE_NOTIFY=true is used.
  const currentEnv = (process.env.VISUAL_FORGE_ENV ?? 'test').toUpperCase();

  const forceNotify = process.env.FORCE_NOTIFY === 'true';

  if (!fs.existsSync(tokenPath)) {
    if (!forceNotify) {
      console.log('Slack: ❌ no run-token found — skipping notification.');
      console.log('Slack: Fix: run the full test suite (globalSetup writes the token) OR set FORCE_NOTIFY=true to override.');
      return;
    }
    console.log('Slack: ⚠️  no run-token found but FORCE_NOTIFY=true — proceeding anyway');
  } else {
    let token: { env: string; runId: string; startedAt: string };
    try {
      token = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    } catch {
      if (!forceNotify) {
        console.log('Slack: ❌ could not read run-token — skipping notification');
        return;
      }
      token = { env: currentEnv, runId: 'forced', startedAt: new Date().toISOString() };
    }

    console.log(`Slack: run-token env="${token.env}"  currentEnv="${currentEnv}"`);

    if (token.env !== currentEnv && !forceNotify) {
      console.log(`Slack: ❌ run-token env "${token.env}" ≠ current env "${currentEnv}" — skipping notification`);
      console.log(`Slack: Fix: set VISUAL_FORGE_ENV=${token.env} to match the token, or set FORCE_NOTIFY=true`);
      return;
    }

    // Consume the token so it can't be reused for a second posting
    fs.unlinkSync(tokenPath);
    console.log(`Slack: ✅ run-token consumed (runId: ${token.runId})`);
  }

  const env = currentEnv;

  console.log(`Slack: reading results from ${resultsPath}`);

  if (!fs.existsSync(resultsPath)) {
    console.log('Slack: ❌ reports/results.json not found — skipping notification');
    console.log('Slack: Fix: ensure playwright.config.ts has [\'json\', { outputFile: \'reports/results.json\' }] in reporters');
    return;
  }

  // Freshness check removed — the run-token guard above is the authoritative
  // protection against stale/accidental notifications. The JSON reporter can
  // finish writing results.json after the teardown starts (race condition), so
  // a time-based check on the file produces false negatives for long runs.

  let results: JsonResults;
  try {
    results = JSON.parse(fs.readFileSync(resultsPath, 'utf8')) as JsonResults;
  } catch {
    console.log('Slack: ❌ could not parse reports/results.json — file may be corrupt or empty');
    return;
  }

  const { stats, suites } = results;
  const total    = stats.expected + stats.unexpected + stats.skipped;
  const passed   = stats.expected;
  const failed   = stats.unexpected;
  // Read actual worker count from results.json (reliable) with fallback to env var
  const workers  = (results as any).config?.workers ?? process.env.WORKERS ?? '?';

  console.log(`Slack: results parsed — total=${total} passed=${passed} failed=${failed} skipped=${stats.skipped} duration=${stats.duration}ms`);

  // Guard: if duration < 5 s or all tests are skipped (e.g. a --list run
  // overwrote results.json), the data is stale — skip posting.
  if (stats.duration < 5_000 || (stats.skipped === total && total > 0 && passed === 0 && failed === 0)) {
    console.log(`Slack: ❌ results.json looks stale (duration=${stats.duration}ms, skipped=${stats.skipped}/${total}) — skipping notification`);
    console.log('Slack: Fix: run actual tests (not --list). Use FORCE_NOTIFY=true to override stale check.');
    return;
  }

  // Guard: only post Slack notifications for full suite runs (≥ 5 tests).
  // Set FORCE_NOTIFY=true to always post regardless of count.
  const FULL_SUITE_MIN = 5;
  if (total < FULL_SUITE_MIN && process.env.FORCE_NOTIFY !== 'true') {
    console.log(`Slack: ❌ only ${total} test(s) ran (< ${FULL_SUITE_MIN} minimum) — skipping. Set FORCE_NOTIFY=true to override.`);
    return;
  }

  console.log(`Slack: run data — total=${total} passed=${passed} failed=${failed} duration=${stats.duration}ms`);
  const passRate = total > 0 ? Math.round((passed / total) * 100) : 0;
  const duration = formatDuration(stats.duration);
  const allGood  = failed === 0;

  const dateStr = new Date(stats.startTime).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata',
  });

  const suiteResults = buildSuiteResults(suites);
  const defects      = buildDefects(suiteResults);

  // ── Compose message ────────────────────────────────────────────────────────

  let msg = '';

  // Header
  msg += `🇮🇳 *${env} Test Summary – ${dateStr}*\n\n`;

  // Stats block
  msg += `*Environment:* ${env}   *Duration:* ${duration}\n`;
  msg += `*Total:* ${total}  |  *Passed:* ${passed} ${allGood && passed > 0 ? '✅' : ''}  |  *Failed:* ${failed} ${failed > 0 ? '❌' : ''}\n`;
  msg += `*Pass Rate:* ${passRate}%  |  *Workers:* ${workers}\n`;

  // Suite results
  msg += `\n*Suite Results*\n`;
  for (const sr of suiteResults) {
    msg += formatSuiteLine(sr) + '\n';
  }

  // Data validation defects (from data-validation-summary.json)
  const dvSummaryPath = path.join(reportsDir, 'data-validation-summary.json');
  interface DvDefect { metric: string; threshold: string; affectedCount: number; samples: string[]; }
  let dvDefects: DvDefect[] = [];
  if (fs.existsSync(dvSummaryPath)) {
    try {
      const dvData = JSON.parse(fs.readFileSync(dvSummaryPath, 'utf8'));
      dvDefects = dvData.defects ?? [];
      fs.unlinkSync(dvSummaryPath);
    } catch { /* ignore parse errors */ }
  }

  // Defects
  const hasAnyDefect = defects.length > 0 || dvDefects.length > 0;
  if (defects.length > 0) {
    msg += `\n🐛 *Open Defects (${defects.length})*\n`;
    for (const d of defects) {
      msg += `• ${d.id} \`[${d.severity}]\` — ${d.line}\n`;
    }
  }

  if (dvDefects.length > 0) {
    msg += `\n📊 *Data Validation Mismatches (Databricks vs API)*\n`;
    for (const dv of dvDefects) {
      msg += `• \`[${dv.threshold}]\` *${dv.metric}* — ${dv.affectedCount} dev(s) affected\n`;
      for (const s of dv.samples) {
        msg += `    ▸ ${s}\n`;
      }
      if (dv.affectedCount > dv.samples.length) {
        msg += `    ▸ _…and ${dv.affectedCount - dv.samples.length} more_\n`;
      }
    }
  }

  if (!hasAnyDefect) {
    msg += `\n🎉 *All suites passed — no defects*\n`;
  }

  // Footer
  msg += `\n_Unified Insights Forge Automation · ${env} · ${dateStr}_`;

  // Guard against Slack's ~4000-char limit
  if (msg.length > 3900) {
    msg = msg.slice(0, 3800) + '\n_…(truncated — check local HTML reports for full details)_';
  }

  try {
    await postToSlack(WEBHOOK_URL, {
      username:   'Playwright Test Bot - Insights',
      icon_emoji: allGood ? ':white_check_mark:' : ':x:',
      text: msg,
    });
    console.log(`\nSlack: ✅ notification sent successfully!`);
    console.log(`Slack: summary — ${passed}/${total} passed, ${failed} failed, ${defects.length} defect(s), env=${env}`);
    console.log('──────────────────────────────────────────\n');
  } catch (err) {
    console.error('\nSlack: ❌ notification FAILED —', (err as Error).message);
    console.error('Slack: Check your SLACK_INSIGHTS_WEBHOOK URL is correct and the webhook is active');
    console.error('──────────────────────────────────────────\n');
  }

  // ── HTML report upload ─────────────────────────────────────────────────────
  // Upload the Playwright HTML report to Slack so the team can view it directly.
  // Only runs when SLACK_BOT_TOKEN + SLACK_CHANNEL_ID are set.

  const htmlReportPath = path.join(process.cwd(), 'playwright-report', 'index.html');

  // Also check for a custom defect-summary-*.html in reports/
  let customReportPath = '';
  if (fs.existsSync(reportsDir)) {
    const defectReports = fs.readdirSync(reportsDir)
      .filter(f => f.startsWith('defect-summary') && f.endsWith('.html'))
      .sort()
      .reverse();
    if (defectReports.length > 0) {
      customReportPath = path.join(reportsDir, defectReports[0]);
    }
  }

  const reportLabel = `${env} – ${dateStr} – ${passed}/${total} passed`;

  if (customReportPath) {
    console.log(`Slack upload: found custom defect report: ${path.basename(customReportPath)}`);
    try {
      await uploadHtmlToSlack(
        customReportPath,
        `Defect Report – ${reportLabel}`,
        `📋 *Defect Report* — ${reportLabel}${failed > 0 ? ` — ${failed} failure(s) found` : ' — All passed ✅'}`,
      );
    } catch (err) {
      console.error('Slack upload: ❌ defect report upload failed —', (err as Error).message);
      console.error('Slack upload: Common causes: bot not in channel, missing files:write scope, file too large (>1MB)');
    }
  } else if (fs.existsSync(htmlReportPath)) {
    console.log('Slack upload: uploading Playwright HTML report...');
    try {
      await uploadHtmlToSlack(
        htmlReportPath,
        `Playwright Report – ${reportLabel}`,
        `🎭 *Playwright Report* — ${reportLabel}${failed > 0 ? ` — ${failed} failure(s) found` : ' — All passed ✅'}`,
      );
    } catch (err) {
      console.error('Slack upload: ❌ Playwright report upload failed —', (err as Error).message);
      console.error('Slack upload: Common causes: bot not in channel, missing files:write scope, file too large (>1MB)');
    }
  } else {
    console.log('Slack upload: no HTML report found to upload (checked playwright-report/index.html and reports/defect-summary-*.html)');
  }
}

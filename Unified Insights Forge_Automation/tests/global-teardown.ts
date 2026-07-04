import dotenv from 'dotenv';
dotenv.config({ override: true });   // .env always wins over shell-exported vars
import * as fs    from 'fs';
import * as https from 'https';
import * as path  from 'path';

const WEBHOOK_URL = process.env.SLACK_INSIGHTS_WEBHOOK ?? '';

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
  if (!WEBHOOK_URL) {
    console.log('Slack: SLACK_INSIGHTS_WEBHOOK not set — skipping notification');
    return;
  }

  const reportsDir  = path.join(process.cwd(), 'reports');
  const resultsPath = path.join(reportsDir, 'results.json');
  const tokenPath   = path.join(reportsDir, '.run-token.json');

  // ── Run-token guard ───────────────────────────────────────────────────────
  // A run-token is written by globalSetup at the START of each real test run.
  // It records the env + a unique runId. Teardown verifies the token exists
  // and matches the current env before posting. This prevents stale or
  // cross-env notifications even when FORCE_NOTIFY=true is used.
  const currentEnv = (process.env.VISUAL_FORGE_ENV ?? 'test').toUpperCase();

  const forceNotify = process.env.FORCE_NOTIFY === 'true';

  if (!fs.existsSync(tokenPath)) {
    if (!forceNotify) {
      console.log('Slack: no run-token found — skipping notification. Use FORCE_NOTIFY=true to override.');
      return;
    }
    console.log('Slack: no run-token found but FORCE_NOTIFY=true — proceeding anyway');
  } else {
    let token: { env: string; runId: string; startedAt: string };
    try {
      token = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    } catch {
      if (!forceNotify) {
        console.log('Slack: could not read run-token — skipping notification');
        return;
      }
      token = { env: currentEnv, runId: 'forced', startedAt: new Date().toISOString() };
    }

    if (token.env !== currentEnv && !forceNotify) {
      console.log(`Slack: run-token env "${token.env}" ≠ current env "${currentEnv}" — skipping notification`);
      return;
    }

    // Consume the token so it can't be reused for a second posting
    fs.unlinkSync(tokenPath);
    console.log(`Slack: run-token consumed (runId: ${token.runId})`);
  }

  const env = currentEnv;

  console.log(`Slack: reading results from ${resultsPath}`);

  if (!fs.existsSync(resultsPath)) {
    console.log('Slack: reports/results.json not found — skipping notification');
    return;
  }

  // Freshness check: results.json must be from this run (≤ 45 min old)
  const fileMtimeMs = fs.statSync(resultsPath).mtimeMs;
  const ageMs       = Date.now() - fileMtimeMs;
  if (ageMs > 45 * 60 * 1000) {
    console.log(`Slack: results.json is ${Math.round(ageMs / 60_000)} min old — skipping notification`);
    return;
  }

  let results: JsonResults;
  try {
    results = JSON.parse(fs.readFileSync(resultsPath, 'utf8')) as JsonResults;
  } catch {
    console.log('Slack: could not parse reports/results.json');
    return;
  }

  const { stats, suites } = results;
  const total    = stats.expected + stats.unexpected + stats.skipped;
  const passed   = stats.expected;
  const failed   = stats.unexpected;
  // Read actual worker count from results.json (reliable) with fallback to env var
  const workers  = (results as any).config?.workers ?? process.env.WORKERS ?? '?';

  // Guard: if duration < 5 s or all tests are skipped (e.g. a --list run
  // overwrote results.json), the data is stale — skip posting.
  if (stats.duration < 5_000 || (stats.skipped === total && total > 0 && passed === 0 && failed === 0)) {
    console.log(`Slack: results.json looks stale (duration=${stats.duration}ms, skipped=${stats.skipped}/${total}) — skipping notification`);
    return;
  }

  // Guard: only post Slack notifications for full suite runs (≥ 20 tests).
  // Partial runs (e.g. a single spec file) show an incomplete picture and should
  // not overwrite the channel with partial data. Set FORCE_NOTIFY=true to override.
  const FULL_SUITE_MIN = 20;
  if (total < FULL_SUITE_MIN && process.env.FORCE_NOTIFY !== 'true') {
    console.log(`Slack: only ${total} test(s) ran (< ${FULL_SUITE_MIN} threshold for full-suite notification) — skipping. Set FORCE_NOTIFY=true to override.`);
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
    console.log(`Slack: summary sent (${passed}/${total} passed, ${defects.length} defect(s))`);
  } catch (err) {
    console.error('Slack: notification failed —', (err as Error).message);
  }
}

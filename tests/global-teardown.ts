import 'dotenv/config';
import * as fs   from 'fs';
import * as https from 'https';
import * as path  from 'path';

const WEBHOOK_URL = process.env.SLACK_INSIGHTS_WEBHOOK ?? '';

// ── Slack webhook helper ──────────────────────────────────────────────────────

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

// ── Extract summary from a generated HTML report ─────────────────────────────
// Parses the summary cards and failed-step error boxes from our standard report
// format so we can post the content inline to Slack instead of uploading the file.

interface ReportSummary {
  title:      string;
  overall:    'PASSED' | 'FAILED' | 'UNKNOWN';
  total:      number;
  passed:     number;
  failed:     number;
  apiErrors:  number;
  failedSteps: { step: string; errors: string[] }[];
}

function extractReportSummary(htmlPath: string): ReportSummary | null {
  try {
    const html = fs.readFileSync(htmlPath, 'utf8');

    const titleMatch   = html.match(/<title>([^<]+)<\/title>/);
    const title        = titleMatch ? titleMatch[1] : path.basename(htmlPath);

    // Overall status — look for the first status-passed or status-failed strong
    const overallMatch = html.match(/<strong class="status-(passed|failed)">/);
    const overall      = overallMatch
      ? (overallMatch[1] === 'passed' ? 'PASSED' : 'FAILED')
      : 'UNKNOWN';

    // Summary card numbers
    const pick = (label: string) => {
      const re = new RegExp(`<span>${label}<\\/span><strong[^>]*>(\\d+)<\\/strong>`);
      return parseInt(html.match(re)?.[1] ?? '0', 10);
    };

    const total     = pick('Total Test Cases');
    const passed    = pick('Passed');
    const failed    = pick('Failed');
    const apiErrors = pick('4xx\\/5xx APIs');

    // Failed test steps — extract step title + error list items
    const failedSteps: { step: string; errors: string[] }[] = [];
    const sectionRe = /<section class="test-card failed"[^>]*>([\s\S]*?)<\/section>/g;
    let   sectionM;

    while ((sectionM = sectionRe.exec(html)) !== null) {
      const sect     = sectionM[1];
      const stepM    = sect.match(/<h2>([^<]+)<\/h2>/);
      const stepName = stepM ? stepM[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim() : '?';

      const errors: string[] = [];
      const errorBoxM = sect.match(/<div class="error-box">([\s\S]*?)<\/div>/);
      if (errorBoxM) {
        const liRe = /<li>([\s\S]*?)<\/li>/g;
        let liM;
        while ((liM = liRe.exec(errorBoxM[1])) !== null) {
          // Strip inner HTML tags and decode basic entities
          const text = liM[1]
            .replace(/<[^>]+>/g, '')
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .trim();
          if (text) errors.push(text.slice(0, 200));
        }
      }

      failedSteps.push({ step: stepName, errors });
    }

    return { title, overall: overall as ReportSummary['overall'], total, passed, failed, apiErrors, failedSteps };
  } catch {
    return null;
  }
}

// ── Format one report summary as a Slack text block ──────────────────────────

function formatReportBlock(s: ReportSummary, fileName: string): string {
  const icon = s.overall === 'PASSED' ? '✅' : s.overall === 'FAILED' ? '❌' : '⚠️';
  let block = `${icon} *${s.title}*\n`;
  block += `• Total: *${s.total}* | Passed: *${s.passed}* | Failed: *${s.failed}*`;
  if (s.apiErrors > 0) block += ` | API Errors: *${s.apiErrors}*`;
  block += '\n';

  if (s.failedSteps.length > 0) {
    block += `\n🔴 *Failed steps (${s.failedSteps.length}):*\n`;
    const shown = s.failedSteps.slice(0, 8);
    for (const step of shown) {
      block += `  • \`${step.step}\`\n`;
      for (const err of step.errors.slice(0, 2)) {
        block += `    › ${err.slice(0, 180)}\n`;
      }
    }
    if (s.failedSteps.length > 8) {
      block += `  _…and ${s.failedSteps.length - 8} more failed steps_\n`;
    }
  }

  return block;
}

// ── Find the latest HTML reports generated today ──────────────────────────────

function findLatestReports(reportsDir: string, patterns: string[]): string[] {
  if (!fs.existsSync(reportsDir)) return [];
  const today    = new Date().toISOString().slice(0, 10);
  const allFiles = fs.readdirSync(reportsDir).filter(f => f.endsWith('.html') && f.includes(today));
  const files: string[] = [];
  for (const pattern of patterns) {
    const matches = allFiles.filter(f => f.includes(pattern)).sort().reverse();
    if (matches.length > 0) files.push(path.join(reportsDir, matches[0]));
  }
  return files;
}

// ── Global teardown entry point ───────────────────────────────────────────────

export default async function globalTeardown(): Promise<void> {
  if (!WEBHOOK_URL) {
    console.log('Slack: SLACK_INSIGHTS_WEBHOOK not set — skipping notification');
    return;
  }

  const env        = (process.env.VISUAL_FORGE_ENV ?? 'test').toUpperCase();
  const reportsDir = path.resolve(__dirname, '../reports');

  // ── Per-report inline summaries ───────────────────────────────────────────
  // Extract key data from each HTML report generated today and post it as a
  // follow-up message.  No file upload needed — everything goes via webhook.

  const reportPatterns = [
    'visualforge-etl-validation-report',
    'visualforge-mapping-studio-report',
    'visualforge-persona-tab-report',
    'visualforge-concept-tab-report',
    'visualforge-side-navigation-report',
    'visualforge-login-report',
    'test-summary-',
    'defect-summary-',
  ];

  const reportFiles = findLatestReports(reportsDir, reportPatterns);

  if (reportFiles.length === 0) {
    console.log('Slack: no HTML reports found for today — skipping report summaries');
    return;
  }

  // Build one combined message with all report summaries
  let reportText = `📋 *Test Report Summaries — ${env}*\n${'─'.repeat(40)}\n`;

  for (const filePath of reportFiles) {
    const summary = extractReportSummary(filePath);
    if (!summary) continue;
    reportText += '\n' + formatReportBlock(summary, path.basename(filePath)) + '\n';
  }

  // Slack text blocks are capped at ~4000 chars; trim if needed
  if (reportText.length > 3800) {
    reportText = reportText.slice(0, 3700) + '\n_…(truncated — see full HTML report locally)_';
  }

  try {
    await postToSlack(WEBHOOK_URL, {
      username:   'Playwright Test Bot - Insights',
      icon_emoji: ':bar_chart:',
      text: reportText
    });
    console.log(`Slack: report summaries for ${reportFiles.length} report(s) sent`);
  } catch (err) {
    console.error('Slack: report summaries failed —', (err as Error).message);
  }
}

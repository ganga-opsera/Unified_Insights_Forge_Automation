/**
 * DVI UI Extractor
 *
 * Utilities for extracting Developer Velocity Index (DVI) metric values from
 * the live DOM. Used by the 3-layer validation spec to compare UI-layer values
 * against Databricks (Layer 1) and API (Layer 2) data.
 */

import { type Page, expect } from '@playwright/test';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface DviDimensionScores {
  velocity:   number | null;
  quality:    number | null;
  security:   number | null;
  throughput: number | null;
  impact:     number | null;
  overall:    number | null;
}

export interface DviAiToolEntry {
  name:  string;
  users: number | null;
}

export interface DviBandCounts {
  elite:    number | null;
  high:     number | null;
  medium:   number | null;
  low:      number | null;
}

export interface DviDeveloperRow {
  name:       string;
  score:      number | null;
  band:       string | null;
  velocity:   number | null;
  quality:    number | null;
  security:   number | null;
  throughput: number | null;
  impact:     number | null;
}

export interface DviUiSnapshot {
  scores:      DviDimensionScores;
  aiTools:     DviAiToolEntry[];
  bands:       DviBandCounts;
  developers:  DviDeveloperRow[];
  screenshotPath?: string;
}

// ---------------------------------------------------------------------------
// Score extraction
// ---------------------------------------------------------------------------

/**
 * Extracts the 5 dimension scores + overall DVI from the KPI strip / score panel.
 * Tries common CSS patterns used by the VisualForge DVI dashboard.
 */
export async function extractDviScores(page: Page): Promise<DviDimensionScores> {
  const scores: DviDimensionScores = {
    velocity: null, quality: null, security: null,
    throughput: null, impact: null, overall: null,
  };

  // Overall DVI score — usually in a prominent spotlight element
  const overallEl = page.locator('[data-testid="dvi-overall-score"], .dvi-score-value, .velocity-index-spotlight .score-number').first();
  if (await overallEl.count() > 0) {
    const text = await overallEl.textContent();
    scores.overall = parseFloat(text?.replace(/[^0-9.]/g, '') ?? '') || null;
  }

  // Dimension scores — iterate over labelled score tiles
  const dimensionMap: Record<string, keyof Omit<DviDimensionScores, 'overall'>> = {
    velocity: 'velocity', quality: 'quality', security: 'security',
    throughput: 'throughput', impact: 'impact',
  };

  for (const [label, key] of Object.entries(dimensionMap)) {
    // Try data-testid first, then text-based lookup
    const byTestId = page.locator(`[data-testid="dvi-${label}-score"]`);
    if (await byTestId.count() > 0) {
      const t = await byTestId.textContent();
      scores[key] = parseFloat(t?.replace(/[^0-9.]/g, '') ?? '') || null;
      continue;
    }

    // Fallback: find a tile/card whose label text contains the dimension name
    const tiles = page.locator('.kpi-tile, .score-tile, .metric-card, .dvi-dimension-card');
    const count = await tiles.count();
    for (let i = 0; i < count; i++) {
      const tile = tiles.nth(i);
      const tileText = (await tile.textContent())?.toLowerCase() ?? '';
      if (tileText.includes(label)) {
        const valueEl = tile.locator('.score, .value, .metric-value, [class*="score"]').first();
        if (await valueEl.count() > 0) {
          const t = await valueEl.textContent();
          scores[key] = parseFloat(t?.replace(/[^0-9.]/g, '') ?? '') || null;
          break;
        }
      }
    }
  }

  return scores;
}

// ---------------------------------------------------------------------------
// AI tooling panel extraction
// ---------------------------------------------------------------------------

/**
 * Reads the AI Tooling panel and returns a list of { name, users } entries.
 * Used to verify BUG-DVI-10: Windsurf should appear alongside GitHub Copilot.
 */
export async function extractDviAiTools(page: Page): Promise<DviAiToolEntry[]> {
  const tools: DviAiToolEntry[] = [];

  // Try to find the AI tooling section
  const aiSection = page.locator(
    '[data-testid="ai-tooling-panel"], .ai-tooling-section, .ai-tool-comparison'
  ).first();

  if (await aiSection.count() === 0) {
    return tools;
  }

  // Each row in the AI tool table
  const rows = aiSection.locator('tr, .tool-row, .ai-tool-item');
  const rowCount = await rows.count();

  for (let i = 0; i < rowCount; i++) {
    const row = rows.nth(i);
    const text = (await row.textContent()) ?? '';

    // Skip header rows
    if (text.toLowerCase().includes('tool') && text.toLowerCase().includes('user')) continue;

    const nameEl  = row.locator('td:first-child, .tool-name').first();
    const usersEl = row.locator('td:nth-child(2), .tool-users').first();

    if (await nameEl.count() > 0) {
      const name  = (await nameEl.textContent())?.trim() ?? '';
      const users = parseFloat((await usersEl.textContent())?.replace(/[^0-9.]/g, '') ?? '') || null;
      if (name) tools.push({ name, users });
    }
  }

  return tools;
}

// ---------------------------------------------------------------------------
// Band distribution extraction
// ---------------------------------------------------------------------------

export async function extractDviBands(page: Page): Promise<DviBandCounts> {
  const bands: DviBandCounts = { elite: null, high: null, medium: null, low: null };

  const bandMap: Record<string, keyof DviBandCounts> = {
    elite: 'elite', high: 'high', medium: 'medium', low: 'low',
  };

  const bandEls = page.locator('.band-distribution, .band-summary, [data-testid*="band"]');
  const count = await bandEls.count();

  for (let i = 0; i < count; i++) {
    const el = bandEls.nth(i);
    const text = (await el.textContent())?.toLowerCase() ?? '';
    for (const [label, key] of Object.entries(bandMap)) {
      if (text.includes(label)) {
        const numMatch = text.match(/(\d+)/);
        if (numMatch) bands[key] = parseInt(numMatch[1], 10);
      }
    }
  }

  return bands;
}

// ---------------------------------------------------------------------------
// Developer table extraction
// ---------------------------------------------------------------------------

/**
 * Extracts rows from the developer/team table.
 * Used to detect BUG-DVI-07 (row index in name column) and
 * BUG-DVI-08 (org text overriding developer name).
 */
export async function extractDviDeveloperTable(page: Page, maxRows = 20): Promise<DviDeveloperRow[]> {
  const devRows: DviDeveloperRow[] = [];

  const table = page.locator(
    '[data-testid="developer-table"], .developer-table, .hw-hierarchy-table, table.dvi-table'
  ).first();

  if (await table.count() === 0) return devRows;

  const rows = table.locator('tbody tr, .table-row');
  const total = Math.min(await rows.count(), maxRows);

  for (let i = 0; i < total; i++) {
    const row = rows.nth(i);
    const cells = row.locator('td');

    const nameRaw  = (await cells.nth(0).textContent())?.trim() ?? '';
    const scoreRaw = (await cells.nth(1).textContent())?.replace(/[^0-9.]/g, '') ?? '';
    const bandRaw  = (await cells.nth(2).textContent())?.trim() ?? null;

    devRows.push({
      name:       nameRaw,
      score:      parseFloat(scoreRaw) || null,
      band:       bandRaw,
      velocity:   parseFloat((await cells.nth(3).textContent())?.replace(/[^0-9.]/g, '') ?? '') || null,
      quality:    parseFloat((await cells.nth(4).textContent())?.replace(/[^0-9.]/g, '') ?? '') || null,
      security:   parseFloat((await cells.nth(5).textContent())?.replace(/[^0-9.]/g, '') ?? '') || null,
      throughput: parseFloat((await cells.nth(6).textContent())?.replace(/[^0-9.]/g, '') ?? '') || null,
      impact:     parseFloat((await cells.nth(7).textContent())?.replace(/[^0-9.]/g, '') ?? '') || null,
    });
  }

  return devRows;
}

// ---------------------------------------------------------------------------
// Full snapshot
// ---------------------------------------------------------------------------

export async function extractDviUiSnapshot(
  page: Page,
  screenshotDir?: string
): Promise<DviUiSnapshot> {
  const [scores, aiTools, bands, developers] = await Promise.all([
    extractDviScores(page),
    extractDviAiTools(page),
    extractDviBands(page),
    extractDviDeveloperTable(page),
  ]);

  let screenshotPath: string | undefined;
  if (screenshotDir) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    screenshotPath = `${screenshotDir}/dvi-ui-snapshot-${stamp}.png`;
    await page.screenshot({ path: screenshotPath, fullPage: false });
  }

  return { scores, aiTools, bands, developers, screenshotPath };
}

// ---------------------------------------------------------------------------
// Assertion helpers
// ---------------------------------------------------------------------------

/**
 * Asserts that `actual` is within `tolerancePct` percent of `expected`.
 * Fails the Playwright test if deviation exceeds the threshold.
 */
export function assertWithinTolerance(
  label: string,
  actual: number | null,
  expected: number | null,
  tolerancePct = 1
): { pass: boolean; deviation: number | null; message: string } {
  if (actual === null || expected === null) {
    return { pass: false, deviation: null, message: `${label}: actual or expected is null` };
  }
  if (expected === 0) {
    const pass = actual === 0;
    return { pass, deviation: actual, message: pass ? `${label}: PASS (both 0)` : `${label}: FAIL — expected 0, got ${actual}` };
  }
  const deviation = Math.abs((actual - expected) / expected) * 100;
  const pass = deviation <= tolerancePct;
  return {
    pass,
    deviation,
    message: pass
      ? `${label}: PASS (deviation ${deviation.toFixed(2)}%)`
      : `${label}: FAIL (deviation ${deviation.toFixed(2)}% > ${tolerancePct}% threshold) — expected ${expected}, got ${actual}`,
  };
}

export function assertRange(
  label: string,
  actual: number | null,
  min: number,
  max: number
): { pass: boolean; message: string } {
  if (actual === null) return { pass: false, message: `${label}: FAIL — value is null` };
  const pass = actual >= min && actual <= max;
  return {
    pass,
    message: pass ? `${label}: PASS (${actual} in [${min}, ${max}])` : `${label}: FAIL — ${actual} not in [${min}, ${max}]`,
  };
}

export function assertContains(
  label: string,
  items: string[],
  expected: string
): { pass: boolean; message: string } {
  const normalised = items.map(s => s.toLowerCase());
  const pass = normalised.some(s => s.includes(expected.toLowerCase()));
  return {
    pass,
    message: pass
      ? `${label}: PASS — found "${expected}"`
      : `${label}: FAIL — "${expected}" not found in [${items.join(', ')}]`,
  };
}

/**
 * Prints a validation result table to the console for quick debugging.
 */
export function printValidationResults(results: Array<{ pass: boolean; message: string }>) {
  const pad = (s: string, n: number) => s.padEnd(n);
  console.log('\n' + '─'.repeat(80));
  console.log(pad('Status', 8) + 'Detail');
  console.log('─'.repeat(80));
  for (const r of results) {
    console.log((r.pass ? '✅ PASS' : '❌ FAIL') + '  ' + r.message);
  }
  const passed = results.filter(r => r.pass).length;
  console.log('─'.repeat(80));
  console.log(`Total: ${passed}/${results.length} passed`);
  console.log('─'.repeat(80) + '\n');
}

/**
 * ETL Prerequisite Check Utility
 *
 * Data validation tests call `assertEtlPrerequisite()` in their beforeAll
 * to verify that ETL has been triggered (or is fresh enough) before comparing
 * Databricks raw data against API responses.
 *
 * The ETL prerequisite project (defined in playwright.config.ts) writes a
 * marker file after completing. This utility checks for that marker.
 *
 * If ETL was not run (e.g. SKIP_ETL_PREREQUISITE=true or marker is stale),
 * it logs a warning but does NOT fail — data validation tests should still
 * run against whatever state the API is in.
 */

import * as fs from 'fs';
import * as path from 'path';

const REPORTS_DIR = path.join(process.cwd(), 'reports');
const ETL_MARKER_FILE = path.join(REPORTS_DIR, '.etl-prerequisite-done.json');

export type EtlMarker = {
  environment: string;
  completedAt: string;
  toolsRun: number;
  toolsSucceeded: number;
  toolsFailed: number;
};

/**
 * Write a marker indicating ETL prerequisite completed.
 * Called from the ETL validation test's afterAll.
 */
export function writeEtlMarker(marker: EtlMarker): void {
  if (!fs.existsSync(REPORTS_DIR)) fs.mkdirSync(REPORTS_DIR, { recursive: true });
  fs.writeFileSync(ETL_MARKER_FILE, JSON.stringify(marker, null, 2));
  console.log(`[ETL Marker] Written: ${marker.toolsSucceeded}/${marker.toolsRun} tools succeeded (${marker.environment})`);
}

/**
 * Check whether ETL prerequisite ran for the current environment.
 * Returns the marker if found and fresh (within the last 60 minutes).
 * Logs a warning if not found or stale, but never throws.
 */
export function checkEtlPrerequisite(currentEnv: string): EtlMarker | null {
  if (!fs.existsSync(ETL_MARKER_FILE)) {
    console.warn(
      `[ETL Prerequisite] ⚠️ No ETL marker found — ETL may not have run before data validation.\n` +
      `  Marker path: ${ETL_MARKER_FILE}\n` +
      `  Tip: Run with the 'data-validation' project to auto-trigger ETL first,\n` +
      `  or set SKIP_ETL_PREREQUISITE=true to suppress this warning.`
    );
    return null;
  }

  try {
    const marker: EtlMarker = JSON.parse(fs.readFileSync(ETL_MARKER_FILE, 'utf8'));
    const markerAge = Date.now() - new Date(marker.completedAt).getTime();
    const maxAgeMs = 60 * 60 * 1000; // 60 minutes

    if (marker.environment.toLowerCase() !== currentEnv.toLowerCase()) {
      console.warn(
        `[ETL Prerequisite] ⚠️ ETL marker is for "${marker.environment}" but current env is "${currentEnv}".`
      );
      return null;
    }

    if (markerAge > maxAgeMs) {
      console.warn(
        `[ETL Prerequisite] ⚠️ ETL marker is stale (${Math.round(markerAge / 60000)} min old). ` +
        `Data validation may use outdated API data.`
      );
      return marker;
    }

    console.log(
      `[ETL Prerequisite] ✅ ETL ran ${Math.round(markerAge / 60000)} min ago — ` +
      `${marker.toolsSucceeded}/${marker.toolsRun} tools succeeded (${marker.environment})`
    );
    return marker;
  } catch (err) {
    console.warn(`[ETL Prerequisite] ⚠️ Failed to read ETL marker: ${String(err)}`);
    return null;
  }
}

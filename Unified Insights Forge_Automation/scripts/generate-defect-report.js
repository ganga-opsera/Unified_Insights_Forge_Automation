require('dotenv').config();
const fs   = require('fs');
const path = require('path');

const DATE_LABEL = '30 Jun 2026';
const GEN_TIME   = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

const defects = [
  {
    id: 'DEF-01', sev: 'HIGH', category: 'API Error',
    suite:   'Login & Logout',
    title:   'POST /users/logout returns 403 — logout flow broken',
    detail:  'Logout API consistently returns HTTP 403 on UAT. Session teardown fails on every run — persistent backend issue.',
    steps:   'Login → click logout → observe 403 on POST https://api.opsera-uat.opsera.io/users/logout',
    impact:  'High — logout flow broken; cannot verify clean session termination.',
    root:    'Backend API',
  },
  {
    id: 'DEF-02', sev: 'HIGH', category: 'Application Bug',
    suite:   'ETL Control Center – Validation',
    title:   'ETL page displays "Environment: production" on UAT deployment',
    detail:  'The ETL Control Center metadata panel shows "Environment: production" in UAT. The environment label is hardcoded or misconfigured on the backend, misleading engineers triaging ETL issues.',
    steps:   'Login as Admin → Admin Space → ETL tab → observe the Environment field in the metadata panel',
    impact:  'High — operators cannot trust the environment context shown on the ETL page.',
    root:    'Backend misconfiguration',
  },
  {
    id: 'DEF-03', sev: 'HIGH', category: 'ETL Backend',
    suite:   'ETL Control Center – Validation',
    title:   '16 ETL tools return instant SUCCESS without updating Last synced timestamp',
    detail:  'All Databricks-backed ETL tools complete with SUCCESS status but the "Last synced" timestamp does not update after the run. Backend appears to skip re-run when no new data is available (idempotency). The test correctly flags this as a potential stale-data bug requiring developer confirmation.',
    steps:   'Admin → ETL tab → trigger any ETL tool → wait for SUCCESS → check Last synced timestamp',
    impact:  'High — engineers cannot confirm ETL jobs actually ran or that data is fresh.',
    root:    'Backend idempotency / skipped re-run',
  },
  {
    id: 'DEF-04', sev: 'HIGH', category: 'UAT Infra / Login Timeout',
    suite:   'Concept Views – Outer Loop DVI Date Filter (all 9 TCs)',
    title:   'Login timeout: Password field not visible within 30s — blocks all 9 DVI TCs',
    detail:  'UAT login page fails to render the Password textbox within the 30s timeout. All 9 date filter TCs cascade-fail because the shared login step (beforeEach) never completes. This is a UAT infrastructure performance issue, not a test code bug.',
    steps:   'Navigate to UAT login → enter email → click Next → Password field does not appear within 30s',
    impact:  'High — entire Concept Views DVI date filter suite blocked (9 TCs).',
    root:    'UAT environment performance (DEF-UAT-001)',
  },
  {
    id: 'DEF-05', sev: 'HIGH', category: 'UAT Infra / Login Timeout',
    suite:   'Concept Views – Tab Validation',
    title:   'Login timeout: Password field not visible — tab validation suite blocked',
    detail:  'Same UAT login timeout as DEF-04. The Concept Views tab validation test cannot proceed past the login step.',
    steps:   'Navigate to UAT login → Password field not visible within 30s',
    impact:  'High — Concept Views Tab Validation suite entirely blocked.',
    root:    'UAT environment performance (DEF-UAT-001)',
  },
  {
    id: 'DEF-06', sev: 'HIGH', category: 'UAT Infra / Login Timeout',
    suite:   'Persona Views – Tab Validation',
    title:   'Login timeout: Password field not visible — Persona Views tab validation blocked',
    detail:  'UAT login page does not render the Password textbox within 30s. Persona Views tab validation suite entirely blocked. Same root cause as DEF-04.',
    steps:   'Navigate to UAT login → Password field not visible within 30s',
    impact:  'High — Persona Views Tab Validation suite entirely blocked.',
    root:    'UAT environment performance (DEF-UAT-001)',
  },
  {
    id: 'DEF-07', sev: 'HIGH', category: 'UAT Infra / Login Timeout',
    suite:   'Side Navigation',
    title:   'Login timeout: Password field not visible — side navigation test blocked',
    detail:  'UAT login page does not render the Password textbox within 30s. Side Navigation test cannot proceed past the login step.',
    steps:   'Navigate to UAT login → Password field not visible within 30s',
    impact:  'High — Side Navigation suite entirely blocked.',
    root:    'UAT environment performance (DEF-UAT-001)',
  },
  {
    id: 'DEF-08', sev: 'MED', category: 'Browser Crash / Timeout',
    suite:   'Persona Views – Date Filter',
    title:   'TC-9 dynamic tab test: browser context closed mid-run; empty end date on CxO chip',
    detail:  'TC-9 iterates all Leadership + Persona tier pills (~12 pills). The browser context closes unexpectedly during Scrum Master / Product Owner iterations. Additionally, the CxO chip shows an empty end date string ("") and the Persona tier tab is not found during retry.',
    steps:   'Login → Persona Views → TC-9 → iterate all pills → browser crashes around Scrum Master/Product Owner after ~10 minutes',
    impact:  'Medium — TC-9 dynamic n-1 validation cannot complete; partial validation only.',
    root:    'UAT browser session timeout / long-running test instability',
  },
  {
    id: 'DEF-09', sev: 'MED', category: 'API Error + RBAC',
    suite:   'RBAC – Developer Role',
    title:   'Developer role: sign-in URL mismatch + API 413 on /dashboards/me + persona tier tab missing',
    detail:  'After login, page URL does not match expected (sign-in redirect issue). API POST /dashboards/me returns 413 (Request Entity Too Large). The "persona" tier tab is not visible in Persona Views for the Developer role.',
    steps:   'Login as qauser_uat@opsera.us → verify redirect URL → navigate Persona Views → inspect tier tabs',
    impact:  'Medium — Developer role RBAC Persona Views validation cannot complete.',
    root:    'Backend redirect misconfiguration + API 413 payload size limit',
  },
  {
    id: 'DEF-10', sev: 'MED', category: 'API Error + RBAC',
    suite:   'RBAC – Leadership Role',
    title:   'Leadership role: API 413 on /dashboards/me + leadership tier tab and CFO pill not found',
    detail:  'API POST /dashboards/me returns 413. The "leadership" tier tab and expected persona pills (CTO, CFO, CPO etc.) are not visible after login for the Leadership/Power User role.',
    steps:   'Login as qapoweruser_uat@opsera.us → navigate Persona Views → check leadership tier tab and CFO pill',
    impact:  'Medium — Leadership role Persona Views access cannot be validated.',
    root:    'API 413 payload limit + possible role configuration issue',
  },
  {
    id: 'DEF-11', sev: 'MED', category: 'API Error + RBAC',
    suite:   'RBAC – Manager Role',
    title:   'Manager role: API 500 on /hierarchy/tree and /platform + API 413 on /dashboards/me',
    detail:  'After login as Manager/Auditor role, GET /hierarchy/tree and GET /platform return HTTP 500 Internal Server Error. POST /dashboards/me also returns 413. The "persona" tier tab is not found in Persona Views.',
    steps:   'Login as qaauditor_uat@opsera.us → observe network 500 errors on /hierarchy/tree and /platform → navigate Persona Views',
    impact:  'Medium — Manager role cannot load hierarchy data; Persona Views entirely inaccessible.',
    root:    'Backend 500 errors for Manager/Auditor role — missing data or permission issue',
  },
  {
    id: 'DEF-12', sev: 'MED', category: 'RBAC / UI Bug',
    suite:   'RBAC – Security Role',
    title:   '"ADMIN SPACE" section visible in side nav for Security Manager role (should be hidden)',
    detail:  'The "ADMIN SPACE" section and "Admin Space" link appear in the side navigation for the Security Manager role. Per the RBAC access matrix, this section must only be visible to Admin users. The frontend RBAC check is not being applied correctly for this role.',
    steps:   'Login as qasecuritymanager_uat@opsera.us → observe left side navigation → ADMIN SPACE section is present',
    impact:  'Medium — Security role has unintended visibility of Admin navigation items.',
    root:    'Frontend RBAC check missing for Security Manager role on Admin Space nav',
  },
];

const highCount = defects.filter(d => d.sev === 'HIGH').length;
const medCount  = defects.filter(d => d.sev === 'MED').length;
const lowCount  = defects.filter(d => d.sev === 'LOW').length;

const SEV_COLOR = { HIGH: '#b91c1c', MED: '#c2410c', LOW: '#166534' };
const SEV_BG    = { HIGH: '#fee2e2', MED: '#ffedd5', LOW: '#f0fdf4' };

const CAT_STYLE = {
  'API Error':                { bg: '#eff6ff',  fg: '#1e40af' },
  'Application Bug':          { bg: '#ede9fe',  fg: '#7c3aed' },
  'ETL Backend':              { bg: '#ccfbf1',  fg: '#0f766e' },
  'UAT Infra / Login Timeout':{ bg: '#fef3c7',  fg: '#92400e' },
  'Browser Crash / Timeout':  { bg: '#fef9c3',  fg: '#854d0e' },
  'API Error + RBAC':         { bg: '#eff6ff',  fg: '#1e40af' },
  'RBAC / UI Bug':            { bg: '#ede9fe',  fg: '#7c3aed' },
};

function sevPill(sev) {
  return `<span style="display:inline-flex;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:700;background:${SEV_BG[sev]};color:${SEV_COLOR[sev]}">${sev}</span>`;
}
function catPill(cat) {
  const { bg, fg } = CAT_STYLE[cat] || { bg: '#f3f4f6', fg: '#374151' };
  return `<span style="display:inline-flex;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:600;background:${bg};color:${fg}">${cat}</span>`;
}

const rootGroups = [
  {
    label:   'UAT environment performance (DEF-UAT-001)',
    ids:     defects.filter(d => d.root.includes('DEF-UAT-001')).map(d => d.id),
  },
  {
    label:   'Backend API errors (4xx / 5xx)',
    ids:     defects.filter(d => /API|backend|misconfiguration/i.test(d.root) && !d.root.includes('DEF-UAT-001') && !d.root.includes('payload')).map(d => d.id),
  },
  {
    label:   'API 413 payload size limit',
    ids:     defects.filter(d => d.root.includes('413')).map(d => d.id),
  },
  {
    label:   'RBAC / UI configuration',
    ids:     defects.filter(d => /RBAC|Frontend|role configuration/i.test(d.root)).map(d => d.id),
  },
  {
    label:   'Browser / session instability',
    ids:     defects.filter(d => /browser|session/i.test(d.root)).map(d => d.id),
  },
  {
    label:   'ETL backend idempotency',
    ids:     defects.filter(d => d.root.includes('idempotency')).map(d => d.id),
  },
].filter(g => g.ids.length > 0);

const cards = defects.map(d => `
  <div style="background:#fff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;margin-bottom:20px">
    <div style="display:flex;align-items:center;gap:12px;padding:16px 22px;border-bottom:1px solid #e5e7eb;background:#fafafa;flex-wrap:wrap">
      <span style="font-weight:800;font-size:15px;color:#111;white-space:nowrap">${d.id}</span>
      ${sevPill(d.sev)}
      ${catPill(d.category)}
      <span style="font-weight:600;font-size:14px;flex:1;min-width:200px">${d.title}</span>
    </div>
    <div style="padding:18px 22px">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px">
        <div style="background:#f8fafc;border-radius:8px;padding:12px">
          <strong style="display:block;font-size:11px;color:#6b7280;margin-bottom:4px;text-transform:uppercase;letter-spacing:.05em">Suite</strong>
          <span style="font-size:13px">${d.suite}</span>
        </div>
        <div style="background:#f8fafc;border-radius:8px;padding:12px">
          <strong style="display:block;font-size:11px;color:#6b7280;margin-bottom:4px;text-transform:uppercase;letter-spacing:.05em">Root Cause</strong>
          <span style="font-size:13px">${d.root}</span>
        </div>
      </div>
      <div style="background:#f8fafc;border-radius:8px;padding:12px;margin-bottom:10px">
        <strong style="display:block;font-size:11px;color:#6b7280;margin-bottom:6px;text-transform:uppercase;letter-spacing:.05em">Description</strong>
        <span style="font-size:13px;line-height:1.7">${d.detail}</span>
      </div>
      <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;padding:10px 14px;margin-bottom:10px">
        <strong style="font-size:12px;color:#9a3412">Steps to Reproduce: </strong>
        <span style="font-size:12px;color:#7c2d12">${d.steps}</span>
      </div>
      <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:10px 14px">
        <strong style="font-size:12px;color:#991b1b">Impact: </strong>
        <span style="font-size:12px;color:#7f1d1d">${d.impact}</span>
      </div>
    </div>
  </div>
`).join('');

const rootRows = rootGroups.map(g => `
  <tr>
    <td style="padding:11px 14px;font-size:13px">${g.label}</td>
    <td style="padding:11px 14px;font-size:13px">${g.ids.join(', ')}</td>
    <td style="padding:11px 14px;font-size:13px;font-weight:700">${g.ids.length}</td>
  </tr>
`).join('');

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Defect Summary – UAT – ${DATE_LABEL}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f4f2fb; color: #1f2937; }
    .header { padding: 36px 40px; color: #fff; background: linear-gradient(135deg, #4f46e5, #2f1f55); }
    .header h1 { margin: 0 0 8px; font-size: 34px; }
    .header p  { margin: 0; opacity: .9; font-size: 15px; }
    main { max-width: 1200px; margin: 28px auto; padding: 0 24px 60px; }
    .stats-grid { display: grid; grid-template-columns: repeat(5, minmax(100px, 1fr)); gap: 14px; margin-bottom: 24px; }
    .stat-card { padding: 18px; border-radius: 12px; background: #fff; border: 1px solid #e5e7eb; text-align: center; }
    .stat-card .label { font-size: 12px; color: #6b7280; margin-bottom: 6px; }
    .stat-card .value { font-size: 28px; font-weight: 700; }
    h2 { font-size: 20px; margin: 32px 0 14px; border-left: 4px solid #4f46e5; padding-left: 12px; }
    table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 12px; overflow: hidden; border: 1px solid #e5e7eb; }
    th { background: #f9fafb; padding: 12px 14px; text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: #6b7280; border-bottom: 1px solid #e5e7eb; }
    td { border-bottom: 1px solid #f3f4f6; }
    tr:last-child td { border-bottom: none; }
    .callout { padding: 14px 18px; border-radius: 10px; margin-bottom: 14px; font-size: 14px; line-height: 1.6; }
    .callout.warn { background: #fff7ed; border: 1px solid #fed7aa; color: #9a3412; }
    .callout.info { background: #eff6ff; border: 1px solid #bfdbfe; color: #1e40af; }
    .footer { text-align: center; margin-top: 48px; font-size: 12px; color: #9ca3af; }
    @media(max-width:800px) { .stats-grid { grid-template-columns: repeat(2,1fr); } }
  </style>
</head>
<body>
<header class="header">
  <h1>Defect Summary – UAT – ${DATE_LABEL}</h1>
  <p>Unified Insights Forge Automation &nbsp;·&nbsp; ${defects.length} defects &nbsp;·&nbsp; ${highCount} High &nbsp;·&nbsp; ${medCount} Medium &nbsp;·&nbsp; ${lowCount} Low</p>
</header>
<main>
  <div class="stats-grid">
    <div class="stat-card"><div class="label">Total Defects</div><div class="value">${defects.length}</div></div>
    <div class="stat-card"><div class="label">HIGH</div><div class="value" style="color:#b91c1c">${highCount}</div></div>
    <div class="stat-card"><div class="label">MEDIUM</div><div class="value" style="color:#c2410c">${medCount}</div></div>
    <div class="stat-card"><div class="label">LOW</div><div class="value" style="color:#166534">${lowCount}</div></div>
    <div class="stat-card"><div class="label">Suites Affected</div><div class="value" style="color:#1d4ed8">10</div></div>
  </div>

  <div class="callout warn">
    <strong>DEF-UAT-001 — Persistent UAT Infrastructure Issue:</strong> The UAT login page consistently fails to render the Password field within 30s. This single root cause blocks 4 test suites (DEF-04 to DEF-07) covering 11 test cases. Needs immediate attention from the UAT infrastructure team.
  </div>
  <div class="callout info">
    <strong>API 413 Pattern (DEF-09, 10, 11):</strong> POST /api/v1/dashboards/me returns 413 (Request Entity Too Large) for Developer, Leadership, and Manager roles. This blocks RBAC Persona Views validation for all 3 roles. The request payload may need to be reduced, or the backend limit increased.
  </div>

  <h2>Root Cause Analysis</h2>
  <table>
    <thead><tr><th>Root Cause Group</th><th>Defect IDs</th><th>Count</th></tr></thead>
    <tbody>${rootRows}</tbody>
  </table>

  <h2>All Defects</h2>
  ${cards}

  <div class="footer">Unified Insights Forge Automation &nbsp;·&nbsp; UAT &nbsp;·&nbsp; ${DATE_LABEL} &nbsp;·&nbsp; Generated ${GEN_TIME} IST</div>
</main>
</body>
</html>`;

const ts   = new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
const file = path.resolve(__dirname, '../reports/defect-summary-' + ts + '.html');
fs.writeFileSync(file, html, 'utf8');
console.log('Written:', file);

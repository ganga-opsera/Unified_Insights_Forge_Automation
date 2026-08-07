# Opsera Security Audit Report
## Project: Unified Insights Forge_Automation
**Date:** July 8, 2026 | **Scan Type:** Full | **Severity Threshold:** All

---

## Risk Score: 68.3 / 100 — High Risk

**Score Breakdown:**
```
Score = min(100, round(log10((4×100) + (4×30) + (2×10) + (0×3) + 1) × 25))
      = min(100, round(log10(400 + 120 + 20 + 0 + 1) × 25))
      = min(100, round(log10(541) × 25))
      = min(100, round(2.733 × 25))
      = min(100, round(68.33))
      = 68.3
```

| Severity | Count |
|----------|-------|
| 🔴 Critical | 4 |
| 🟠 High | 4 |
| 🟡 Medium | 2 |
| 🟢 Low | 0 |
| **Total** | **10** |

---

## Scan Coverage

| Scanner | Status | Findings |
|---------|--------|----------|
| Gitleaks (Secrets) | ✅ Passed | 4 |
| Semgrep (SAST) | ✅ Passed | 5 |
| Grype (Dependencies) | ✅ Passed | 3 |
| npm audit (Dependencies) | ✅ Passed | 3 |
| Checkov (IaC/Secrets) | ✅ Passed | 5 |
| Hadolint (Dockerfile) | ✅ Passed | 0 (node_modules only) |

---

## Executive Summary

The Unified Insights Forge_Automation repository scored **68.3/100 (High Risk)**. The primary concerns are **hardcoded secrets in the `.env` file** (Slack webhook URL, Slack bot token, and a generic API key) that are tracked in git, and **two high-severity vulnerabilities in the `thrift` transitive dependency** (used via `@databricks/sql`). Immediate action is recommended to rotate the exposed credentials and upgrade the affected dependencies.

---

## 🔴 Critical Findings (4)

### C-1: Slack Webhook URL Exposed in `.env`
- **Tool:** Gitleaks
- **File:** `.env:77`
- **Rule:** `slack-webhook-url`
- **Description:** A Slack Webhook URL is committed to the repository. Anyone with read access to this repo can post messages to your Slack channel (`#insights-playwright-execution-notification`).
- **Remediation:**
  1. **Immediately rotate** the Slack Webhook URL at `api.slack.com/apps` → your app → Incoming Webhooks.
  2. Move the new webhook URL to a secrets manager (GitHub Actions Secrets, AWS Secrets Manager, etc.).
  3. Reference it via environment variable injection at runtime — never store it in `.env` committed to git.
  4. Add `.env` to `.gitignore` if not already done (use `.env.example` for documentation).

---

### C-2: Generic API Key Exposed in `.env`
- **Tool:** Gitleaks
- **File:** `.env:72`
- **Rule:** `generic-api-key`
- **Description:** A high-entropy generic API key was detected in the `.env` file committed to the repository.
- **Remediation:**
  1. Identify which service this key belongs to and **immediately revoke/rotate it**.
  2. Audit access logs for that service to detect any unauthorized usage.
  3. Inject via environment variables from a secure secrets store at CI/CD runtime.

---

### C-3: Slack Bot Token Exposed in `.env`
- **Tool:** Gitleaks
- **File:** `.env:78`
- **Rule:** `slack-bot-token`
- **Description:** A Slack Bot OAuth token (`REDACTED_SLACK_TOKEN...`) is hardcoded in `.env`. This token can be used to impersonate the bot and access Slack messages, channels, and files.
- **Remediation:**
  1. **Immediately revoke** the token at `api.slack.com/apps` → OAuth & Permissions → Revoke.
  2. Generate a new token and store it in a secrets manager.
  3. Reference via environment injection at runtime.

---

### C-4: Slack Bot Token Exposed in Script File
- **Tool:** Gitleaks
- **File:** `scripts/test-slack-upload.js:10`
- **Rule:** `slack-bot-token`
- **Description:** A Slack Bot token is hardcoded directly in a JavaScript source file.
- **Remediation:**
  1. **Revoke** this token immediately (if different from C-3 token, revoke separately).
  2. Replace the hardcoded value with `process.env.SLACK_BOT_TOKEN`.
  3. Delete or refactor `test-slack-upload.js` — test/debug scripts should not contain real credentials.

---

## 🟠 High Findings (4)

### H-1: Uncontrolled Recursion in Apache Thrift (thrift@0.16.0)
- **Tool:** Grype / npm audit
- **CVE:** GHSA-r67j-r569-jrwp
- **Package:** `thrift@0.16.0` (transitive via `@databricks/sql`)
- **Description:** Apache Thrift Node.js bindings are vulnerable to uncontrolled recursion. A malformed Thrift message can cause unbounded recursive calls leading to a stack overflow / Denial of Service.
- **CVSS:** High
- **Remediation:**
  1. Upgrade `@databricks/sql` to the latest version that depends on a patched `thrift` release (`>= 0.21.0`).
  2. Run `npm audit fix` or manually pin `thrift` to a safe version using `npm overrides` in `package.json`.

---

### H-2: Path Traversal & HTTP Splitting in Apache Thrift (thrift@0.16.0)
- **Tool:** Grype / npm audit
- **CVE:** GHSA-526f-jxpj-jmg2
- **Package:** `thrift@0.16.0` (transitive via `@databricks/sql`)
- **Description:** Apache Thrift is vulnerable to Path Traversal, HTTP Request/Response Splitting, and Uncontrolled Resource Consumption. Can lead to data leakage, cache poisoning, or DoS.
- **CVSS:** High
- **Remediation:** Same as H-1 — upgrade `@databricks/sql` to a version using patched `thrift`.

---

### H-3: High Severity in @databricks/sql (all versions via thrift)
- **Tool:** npm audit
- **Package:** `@databricks/sql@*`
- **Description:** All versions of `@databricks/sql` depend on vulnerable `thrift` versions. The vulnerability chain makes the entire `@databricks/sql` surface high-severity.
- **Remediation:**
  1. Monitor the `@databricks/sql` release feed for a patched version.
  2. Consider using `npm overrides` to force a safer `thrift` version until a fix is published.

---

### H-4: JWT Tokens in HTML Report Files
- **Tool:** Semgrep / Checkov
- **Files:** `reports/visualforge-login-report-2026-06-05T09-32-57-560Z.html:334`, `reports/visualforge-side-navigation-report-2026-06-05T08-52-16-609Z.html:735`
- **Rule:** `detected-jwt-token`
- **Description:** Full JWT bearer tokens from authenticated test sessions are captured and stored in HTML test reports committed to the repository. These tokens could be used to impersonate users if the sessions have not expired.
- **Remediation:**
  1. **Immediately check if the captured JWTs are still valid** and if so, force-expire them (logout the sessions).
  2. Add `reports/` to `.gitignore` to prevent future HTML reports from being committed.
  3. Mask or redact JWT values in HTML reports generated by the test framework.

---

## 🟡 Medium Findings (2)

### M-1: Buffer Bounds Check Missing in uuid@9.0.1
- **Tool:** Grype / npm audit
- **CVE:** GHSA-w5hq-g745-h8pq
- **Package:** `uuid@9.0.1`
- **Description:** The `uuid` package is missing a buffer bounds check in `v3`, `v5`, and `v6` generation when a `buf` argument is provided. This could result in a buffer over-read.
- **Remediation:**
  1. Upgrade `uuid` to `>= 11.1.1`: `npm install uuid@latest`.

---

### M-2: Base64 High Entropy String in package.json
- **Tool:** Checkov
- **File:** `package.json`
- **Rule:** `CKV_SECRET_6`
- **Description:** Checkov detected a high-entropy Base64-encoded string inside `package.json` that may be a secret or credential.
- **Remediation:**
  1. Review `package.json` for any embedded credentials or tokens.
  2. If the string is a legitimate configuration value (e.g., a lock-file hash), add an inline suppression comment.
  3. If it is a secret, remove it and inject via environment variable.

---

## STRIDE Threat Analysis

| Category | Threats | Findings |
|----------|---------|---------|
| S — Spoofing | 1 | HTTP request splitting (H-2) could enable request forgery |
| T — Tampering | 2 | Thrift path traversal (H-2), uncontrolled recursion (H-1) |
| R — Repudiation | 0 | — |
| I — Information Disclosure | 6 | Slack webhook (C-1), API key (C-2), Slack tokens (C-3, C-4), JWT in reports (H-4), Base64 secret (M-2) |
| D — Denial of Service | 1 | Thrift uncontrolled recursion (H-1) |
| E — Elevation of Privilege | 1 | Thrift path traversal + resource consumption (H-2) |

---

## Quick Wins (Fix This Sprint)

| # | Finding | Action | Effort |
|---|---------|--------|--------|
| 1 | C-1, C-2, C-3 — Secrets in `.env` | Rotate credentials + move `.env` to `.gitignore` | 1h |
| 2 | C-4 — Bot token in script | Refactor `scripts/test-slack-upload.js` to use `process.env` | 30m |
| 3 | H-4 — JWTs in HTML reports | Add `reports/` to `.gitignore`, check session expiry | 30m |
| 4 | M-1 — uuid vulnerability | `npm install uuid@latest` | 15m |

---

## Plan Next Quarter

| # | Finding | Action | Effort |
|---|---------|--------|--------|
| 1 | H-1, H-2, H-3 — Thrift CVEs via @databricks/sql | Monitor for patched release; apply `npm overrides` as interim fix | 2h |
| 2 | M-2 — Base64 secret in package.json | Audit + remove or suppress | 1h |
| 3 | All secrets | Migrate to a proper secrets manager (GitHub Secrets, HashiCorp Vault, AWS SSM) | 1 day |
| 4 | HTML reports | Add automated token redaction in test report generation | 2h |

---

*Generated by Opsera Security Scan Agent · Unified Insights Forge_Automation · 2026-07-08*

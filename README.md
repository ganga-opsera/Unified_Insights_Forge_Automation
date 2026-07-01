# Unified Insights Forge — Test Automation

End-to-end and API validation suite for the Opsera Unified Insights platform, built with [Playwright](https://playwright.dev).

---

## Table of Contents

- [Overview](#overview)
- [Prerequisites](#prerequisites)
- [Setup](#setup)
- [Environment Configuration](#environment-configuration)
- [Test Suites](#test-suites)
  - [UI Tests](#ui-tests)
  - [API Tests](#api-tests)
- [Running Tests](#running-tests)
  - [UI Test Commands](#ui-test-commands)
  - [API Test Commands](#api-test-commands)
- [RBAC Roles](#rbac-roles)
- [Reports](#reports)
- [Project Structure](#project-structure)

---

## Overview

This repository contains two categories of automated tests:

| Category | Technology | Purpose |
|---|---|---|
| **UI Tests** | Playwright (browser) | Login flows, sidebar navigation, RBAC role validation, persona/concept view tab validation, date filters, Mapping Studio, ETL control |
| **API Tests** | Playwright `APIRequestContext` (headless) | Service health checks, auth/entitlements, dashboard data, mapping filters, saved views/filters CRUD, notifications, integrations |

Both categories share the same environment config, RBAC credentials, and reporting infrastructure.

---

## Prerequisites

- Node.js ≥ 18
- npm ≥ 9
- Chromium (installed via Playwright)

---

## Setup

```bash
npm install
npx playwright install chromium
cp .env.example .env
```

Edit `.env` with credentials for the target environment. The `.env` file is git-ignored.

---

## Environment Configuration

### Environments

| Environment | Frontend URL | Variable |
|---|---|---|
| `test` | `https://test.opsera.io/unifiedinsights` | `VISUAL_FORGE_ENV=test` |
| `uat` | `https://portal.opsera-uat.opsera.io/unifiedinsights` | `VISUAL_FORGE_ENV=uat` |
| `prod` | `https://portal.opsera.io/unifiedinsights` | `VISUAL_FORGE_ENV=prod` |

Default environment is `test` (falls back to UAT credentials if `test`-specific ones are absent).

### Required `.env` Variables

```env
# Primary test user (used by most UI and API tests)
VISUAL_FORGE_UAT_EMAIL=your-email@opsera.io
VISUAL_FORGE_UAT_PASSWORD=your-password

# RBAC accounts (all roles required for RBAC and API auth tests)
VISUAL_FORGE_RBAC_UAT_SITE_ADMIN_EMAIL=qaadmin_uat@opsera.us
VISUAL_FORGE_RBAC_UAT_SITE_ADMIN_PASSWORD=DevOpsAdmin@2026

VISUAL_FORGE_RBAC_UAT_USER_EMAIL=qauser_uat@opsera.us
VISUAL_FORGE_RBAC_UAT_USER_PASSWORD=DevOpsUser@2026

VISUAL_FORGE_RBAC_UAT_SECURITY_MANAGER_EMAIL=qasecuritymanager_uat@opsera.us
VISUAL_FORGE_RBAC_UAT_SECURITY_MANAGER_PASSWORD=DevOpsSecurity@2026

VISUAL_FORGE_RBAC_UAT_AUDITOR_EMAIL=qaauditor_uat@opsera.us
VISUAL_FORGE_RBAC_UAT_AUDITOR_PASSWORD=DevOpsAuditor@2026

VISUAL_FORGE_RBAC_UAT_POWER_USER_EMAIL=qapoweruser_uat@opsera.us
VISUAL_FORGE_RBAC_UAT_POWER_USER_PASSWORD=DevOpsPower@2026

# Optional: override the API base URL if it differs from the frontend host
# VISUAL_FORGE_API_BASE_URL=https://portal.opsera-uat.opsera.io
```

---

## Test Suites

### UI Tests

Browser-driven tests that verify the full application experience.

| Test File | What It Validates |
|---|---|
| `visualforge-login.spec.ts` | Sign-in flow, session persistence |
| `visualforge-login-page-ui.spec.ts` | Login page UI elements |
| `visualforge-side-navigation.spec.ts` | Sidebar links per role |
| `visualforge-rbac-*.spec.ts` | Role-based access — personas, concepts, nav items per RBAC role |
| `visualforge-persona-view-tab-validation.spec.ts` | Persona tier tabs and persona pills |
| `visualforge-persona-view-date-filter.spec.ts` | Date filter behaviour on persona views |
| `visualforge-concept-view-tab-validation.spec.ts` | Inner/Outer Loop concept dashboard tabs |
| `visualforge-concept-view-innerloop-tokenomics-date-filter.spec.ts` | Date filter on Tokenomics |
| `visualforge-concept-view-outerloop-dvi-date-filter.spec.ts` | Date filter on DVI |
| `visualforge-mapping-studio-creation.spec.ts` | Mapping Studio group creation flow |
| `visualforge-etl-validation.spec.ts` | ETL Control Center — run and status validation |

### API Tests

Headless HTTP tests using Playwright `APIRequestContext`. A browser login runs once per role in `beforeAll` to capture the Bearer token; all assertions are pure HTTP with no rendering overhead.

| Test File | Priority | What It Validates |
|---|---|---|
| `api/visualforge-api-health.spec.ts` | **P0** | All service `/health` endpoints return 200 |
| `api/visualforge-api-auth.spec.ts` | **P0** | `/api/v1/admin/users/me` — entitlements and personaCategory per RBAC role |
| `api/visualforge-api-dashboard.spec.ts` | **P0** | `/api/v1/dashboards/me`, `/api/v1/personas` — core data feed |
| `api/visualforge-api-mapping.spec.ts` | P1 | Orgs, teams, filter values, user search (filter chip data sources) |
| `api/visualforge-api-user-preferences.spec.ts` | P1 | Saved Views and Saved Filters — full POST → GET → DELETE lifecycle |
| `api/visualforge-api-notifications.spec.ts` | P1 | Notification feed, preferences, alert rules, email status |
| `api/visualforge-api-integrations.spec.ts` | P1 | Databricks health, platform overview, work items, AI tools, LLM active |

> **P0** — build is not stable if any of these fail.  
> **P1** — a specific feature is broken; overall platform may still function.

---

## Running Tests

### UI Test Commands

```bash
# All UI tests (default env)
npm test

# Against a specific environment
npm run test:uat
npm run test:prod

# Headed mode (visible browser)
npm run test:headed

# Login flow only
npm run test:login:uat
npm run test:login:prod

# Side navigation
npm run test:side-nav:uat

# RBAC — all 6 roles
npm run test:rbac:all-roles:uat
npm run test:rbac:all-roles:prod

# RBAC — individual role
npm run test:rbac:admin:uat
npm run test:rbac:developer:uat
npm run test:rbac:manager:uat
npm run test:rbac:leadership:uat
npm run test:rbac:security:uat

# Persona view tab validation
npm run test:persona-tabs:uat

# Concept view tab validation
npm run test:concept-tabs:uat

# Date filter tests
npm run test:persona-date-filter:uat
npm run test:concept-innerloop-tokenomics-date-filter:uat
npm run test:concept-outerloop-dvi-date-filter:uat

# Mapping Studio
npm run test:mapping-creation:uat

# ETL Control
npx playwright test tests/visualforge-etl-validation.spec.ts --project=chromium
```

### API Test Commands

```bash
# All API tests
npm run test:api
npm run test:api:uat
npm run test:api:prod

# P0 only — fastest stability gate (~30 seconds)
npm run test:api:p0
npm run test:api:p0:uat
npm run test:api:p0:prod

# Individual suites
npm run test:api:health:uat
npm run test:api:auth:uat
npm run test:api:dashboard:uat
npm run test:api:mapping:uat
npm run test:api:user-prefs:uat
npm run test:api:notifications:uat
npm run test:api:integrations:uat
```

**Recommended post-deploy gate:**

```bash
# Run P0 API smoke tests first — takes ~30 seconds
npm run test:api:p0:uat

# If P0 passes, run full API suite
npm run test:api:uat

# Then run UI smoke (RBAC + navigation)
npm run test:rbac:all-roles:uat && npm run test:side-nav:uat
```

---

## RBAC Roles

| Role Key | Persona Category | Description |
|---|---|---|
| `site-admin` | Admin (unrestricted) | Full access via `isVfAdmin` |
| `power-user` | Leadership | CFO, CTO, CPO, VP Eng, CISO, Leadership personas |
| `auditor` | Manager | Scrum Master, Product Owner, Engineering Manager, etc. |
| `user` | Developer | Developer persona only |
| `security-manager` | Security | CISO persona, limited concept dashboards |
| `guest` | — | Restricted access (no persona views) |

---

## Reports

After any test run, reports are written to:

```
reports/
  results.json      ← machine-readable (JSON)
  junit.xml         ← CI-compatible (JUnit XML)
  *.html            ← per-suite HTML reports

playwright-report/
  index.html        ← Playwright HTML report (open with: npm run report)
```

Open the Playwright HTML report:

```bash
npm run report
```

---

## Project Structure

```
.
├── tests/
│   ├── utils/
│   │   ├── visualforge-env.ts              # Environment config & URL helpers
│   │   ├── visualforge-login-utils.ts      # Sign-in / sign-out helpers
│   │   ├── visualforge-rbac-credentials.ts # RBAC account definitions per env
│   │   ├── visualforge-rbac-helpers.ts     # Role access validation helpers
│   │   ├── visualforge-test-utils.ts       # API monitoring, report writers
│   │   └── visualforge-api-client.ts       # Headless API client (token capture)
│   │
│   ├── api/                                # API test suite
│   │   ├── visualforge-api-health.spec.ts
│   │   ├── visualforge-api-auth.spec.ts
│   │   ├── visualforge-api-dashboard.spec.ts
│   │   ├── visualforge-api-mapping.spec.ts
│   │   ├── visualforge-api-user-preferences.spec.ts
│   │   ├── visualforge-api-notifications.spec.ts
│   │   └── visualforge-api-integrations.spec.ts
│   │
│   ├── visualforge-login.spec.ts
│   ├── visualforge-login-page-ui.spec.ts
│   ├── visualforge-side-navigation.spec.ts
│   ├── visualforge-rbac-admin-role-login.spec.ts
│   ├── visualforge-rbac-developer-role-login.spec.ts
│   ├── visualforge-rbac-manager-role-login.spec.ts
│   ├── visualforge-rbac-leadership-role-login.spec.ts
│   ├── visualforge-rbac-security-role-login.spec.ts
│   ├── visualforge-persona-view-tab-validation.spec.ts
│   ├── visualforge-persona-view-date-filter.spec.ts
│   ├── visualforge-concept-view-tab-validation.spec.ts
│   ├── visualforge-concept-view-innerloop-tokenomics-date-filter.spec.ts
│   ├── visualforge-concept-view-outerloop-dvi-date-filter.spec.ts
│   ├── visualforge-mapping-studio-creation.spec.ts
│   ├── visualforge-etl-validation.spec.ts
│   └── global-teardown.ts                  # Slack notification on run complete
│
├── reports/                                # Generated test reports (git-ignored)
├── playwright-report/                      # Playwright HTML report (git-ignored)
├── playwright.config.ts                    # Playwright configuration
├── package.json
└── .env.example                            # Environment variable template
```

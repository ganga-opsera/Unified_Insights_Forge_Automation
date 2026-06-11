# Insights Visual Forge

Playwright automation tests for Opsera VisualForge.

## Setup

```bash
npm install
npx playwright install chromium
cp .env.example .env
```

Fill `.env` with the Unified Insights credentials. The local `.env` file is ignored by git.

Supported environments:

| Environment | URL | Credentials |
|-------------|-----|-------------|
| UAT | https://portal.opsera-uat.opsera.io/unifiedinsights | `VISUAL_FORGE_UAT_EMAIL` / `VISUAL_FORGE_UAT_PASSWORD` |
| PROD | https://portal.opsera.io/unifiedinsights | `VISUAL_FORGE_PROD_EMAIL` / `VISUAL_FORGE_PROD_PASSWORD` |

Set the active environment with `VISUAL_FORGE_ENV=uat` or `VISUAL_FORGE_ENV=prod`.

## Run Tests

```bash
npm test
```

Run against UAT or PROD:

```bash
npm run test:uat
npm run test:prod
```

Run headed:

```bash
npm run test:headed
```

Login flow only:

```bash
npm run test:login:uat
npm run test:login:prod
```

RBAC login (all 6 roles):

```bash
npm run test:rbac:uat
npm run test:rbac:prod
```

Run a single RBAC role:

```bash
VISUAL_FORGE_RBAC_ROLE=site-admin npm run test:rbac:uat
```

Supported RBAC roles: `site-admin`, `user`, `security-manager`, `auditor`, `guest`, `power-user`.

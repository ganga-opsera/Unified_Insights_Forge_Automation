# Quick Reference: Slack Notifications & CI/CD

## Two Repositories Setup Complete ✅

### 1. Insights_API_Automation_Playwright
**Location:** `api_automation/`

**Run Tests Locally:**
```bash
cd api_automation
bash scripts/run-all-api-tests-cicd.sh
```

**CI/CD Workflow:** `.github/workflows/api-tests-cicd.yml`
- Runs: Daily at 2 AM UTC, on push/PR, manual trigger
- Tests: All dashboard API tests (~15 tests)

---

### 2. Insights_AI_Prompts_Automation
**Location:** `qa-agent/`

**Run Tests Locally:**
```bash
cd qa-agent
bash test-scripts/run-all-qa-agent-tests-cicd.sh
```

**CI/CD Workflow:** `.github/workflows/qa-agent-tests-cicd.yml`
- Runs: Daily at 3 AM UTC, on push/PR, manual trigger
- Tests: 5 QA agent test suites

---

## Slack Channels

### #qa-automation-alerts (Short Summary)
```
:bar_chart: API Automation Tests - Quick Summary
Date: Feb 5, 2026 @ 10:30 AM
Env: UAT | Tests: 15 | ✅ Pass: 13 (86%) | ❌ Fail: 2 (13%)
```

### #insights-playwright-execution-notification (Detailed)
- Complete test results
- All passed tests with durations
- All failed tests with durations
- Full analysis and reports

---

## Required GitHub Secrets

### For API Automation:
- `UAT_EMAIL`
- `UAT_PASSWORD`
- `SLACK_INSIGHTS_WEBHOOK`
- `SLACK_BOT_TOKEN`

### For AI Prompts:
- `QA_EMAIL` / `QA_PASSWORD`
- `UAT_EMAIL` / `UAT_PASSWORD`
- `QAPROD_EMAIL` / `QAPROD_PASSWORD`
- `SLACK_INSIGHTS_WEBHOOK`
- `SLACK_BOT_TOKEN`

---

## Files Created

### API Automation (`Insights_API_Automation_Playwright/`)
```
api_automation/
├── scripts/
│   ├── slack-notifier.js (copied)
│   ├── slack-bot-notifier.js (copied)
│   └── run-all-api-tests-cicd.sh (new)
├── .env.example (updated)
└── .github/workflows/api-tests-cicd.yml (new)
```

### AI Prompts (`Insights_AI_Prompts_Automation/`)
```
qa-agent/
├── test-scripts/
│   ├── slack-notifier.js (copied)
│   ├── slack-bot-notifier.js (copied)
│   └── run-all-qa-agent-tests-cicd.sh (new)
├── .env.example (updated)
└── .github/workflows/qa-agent-tests-cicd.yml (new)
```

---

## Quick Start

1. **Copy .env.example to .env** in each repo
2. **Fill in credentials** and Slack tokens
3. **Run locally** to test: `bash scripts/run-all-*-tests-cicd.sh`
4. **Push to GitHub** to enable CI/CD
5. **Add GitHub Secrets** in repository settings
6. **Trigger workflow** manually or wait for scheduled run

---

## Verification

✅ Scripts executable
✅ Slack notifiers copied
✅ .env.example updated with Slack config
✅ GitHub Actions workflows created
✅ Dual-channel notifications configured
✅ Short summary for qa-automation-alerts
✅ Detailed summary for insights-playwright-execution-notification

**Everything is ready to use!**

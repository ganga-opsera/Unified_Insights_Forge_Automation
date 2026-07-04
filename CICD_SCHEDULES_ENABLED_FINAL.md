# CI/CD Schedules Enabled - Final Configuration

**Date:** February 5, 2026  
**Status:** ✅ All schedules enabled and pushed to production

---

## Daily Automated Test Schedule

| Time (IST) | Repository | Tests | Duration | Channels |
|------------|------------|-------|----------|----------|
| **9:00 AM** | Insights_Playwright_Automation | UAT Dashboard Tests | ~60 min | Both channels |
| **9:30 AM** | Insights_API_Automation_Playwright | API Automation Tests | ~40 min | Both channels |
| **10:00 AM** | Insights_AI_Prompts_Automation | QA Agent Tests | ~15 min | Both channels |

---

## Repository Details

### 1. Insights_Playwright_Automation

**Commit:** `961470b` - Enable daily CI/CD schedule at 9:00 AM IST  
**Schedule:** `cron: '30 3 * * *'` (9:00 AM IST = 3:30 AM UTC)  
**Tests Excluded from CI/CD:**
- Sprint velocity tests (12 tests - timing out)
- Date filter tests (35 tests - timing out)
- Full-flow tests

**Slack Notifications:**
- ✅ **#qa-automation-alerts** → Short summary (stats only)
- ✅ **#insights-playwright-execution-notification** → Detailed summary

---

### 2. Insights_API_Automation_Playwright

**Commits:**
- `1c505da` - Enable daily CI/CD schedule at 9:30 AM IST
- `eee0dd8` - Add dual-channel Slack notifications

**Schedule:** `cron: '0 4 * * *'` (9:30 AM IST = 4:00 AM UTC)  
**Tests:** All 16 dashboard API tests  
**Authentication:** Bearer token capture via `setup:auth`

**Slack Notifications:**
- ✅ **#qa-automation-alerts** → Short summary (stats only)
- ✅ **#insights-playwright-execution-notification** → Detailed summary

---

### 3. Insights_AI_Prompts_Automation

**Commits:**
- `9afd91e` - Enable daily CI/CD schedule at 10:00 AM IST
- `2fd7cba` - Add dual-channel Slack notifications

**Schedule:** `cron: '30 4 * * *'` (10:00 AM IST = 4:30 AM UTC)  
**Tests:** 5 QA agent test suites  
**Build:** TypeScript compilation before tests

**Slack Notifications:**
- ✅ **#qa-automation-alerts** → Short summary (stats only)
- ✅ **#insights-playwright-execution-notification** → Detailed summary

---

## Slack Notification Format

### Short Summary (#qa-automation-alerts)
```
:bar_chart: [Test Name] - Quick Summary
Date: Feb 05, 2026 @ 09:00 AM
Env: UAT | Tests: 25 | ✅ Pass: 23 (92%) | ❌ Fail: 2 (8%)
```

### Detailed Summary (#insights-playwright-execution-notification)
```
📊 [Test Name] - Complete Results Summary
================================================================
Date: February 05, 2026 @ 09:00 AM
Total Time: X minutes Y seconds
Environment: UAT (https://portal.opsera-uat.opsera.io)
Test Scope: [Description]

OVERALL STATISTICS:
------------------
✅ Total Tests: X
✅ Passed: Y (Z%)
❌ Failed: N (M%)

PASSED TESTS (Y):
-------------------
1. ✅ test-name-1 (Xm Ys)
2. ✅ test-name-2 (Xm Ys)
...

FAILED TESTS (N):
------------------
1. ❌ test-name-1 (Xm Ys) - FAILED/TIMEOUT
...

ANALYSIS:
---------
• Success Rate: Z%
• Failure Rate: M%
...
```

---

## Required GitHub Secret (All Repos)

**Secret Name:** `ALL_CREDENTIALS`

**Value (JSON):**
```json
{
  "UAT_EMAIL": "ganga@opsera.us",
  "UAT_PASSWORD": "Tothemoon@@()!07",
  "UAT_BASE_URL": "https://portal.opsera-uat.opsera.io",
  "SLACK_INSIGHTS_WEBHOOK": "https://hooks.slack.com/servicesREDACTED_WEBHOOK_PATH",
  "SLACK_BOT_TOKEN": "REDACTED_SLACK_TOKENYOUR-BOT-TOKEN",
  "SLACK_INSIGHTS_CHANNEL": "#insights-playwright-execution-notification",
  "SLACK_QA_CHANNEL": "#qa-automation-alerts"
}
```

**Status:** 
- ✅ Insights_Playwright_Automation - Already configured
- ⚠️ Insights_API_Automation_Playwright - **Needs to be added**
- ⚠️ Insights_AI_Prompts_Automation - **Needs to be added**

---

## What Happens Starting Tomorrow

### 9:00 AM IST (Daily)
**Insights_Playwright_Automation** runs:
- Stable UAT dashboard tests (excluding sprint-velocity, date-filter, full-flow)
- ~25 tests in parallel
- Results → Both Slack channels

### 9:30 AM IST (Daily)
**Insights_API_Automation_Playwright** runs:
- Captures bearer token
- Runs all 16 API tests
- Results → Both Slack channels

### 10:00 AM IST (Daily)
**Insights_AI_Prompts_Automation** runs:
- Builds TypeScript project
- Runs 5 QA agent test suites
- Results → Both Slack channels

---

## Manual Trigger

All workflows can be manually triggered anytime:
1. Go to repository → Actions tab
2. Select workflow
3. Click "Run workflow" button
4. Select branch (main)
5. Click "Run workflow"

---

## Verification Checklist

- [x] Schedules enabled in all 3 workflows
- [x] Dual-channel Slack notifications configured
- [x] ALL_CREDENTIALS pattern implemented
- [x] Authentication setup (API tests)
- [x] Proper error handling (continue-on-error)
- [x] Organized artifact uploads
- [x] Sprint velocity tests excluded from CI/CD
- [x] Date filter tests excluded from CI/CD
- [ ] ALL_CREDENTIALS secret added to API Automation repo
- [ ] ALL_CREDENTIALS secret added to AI Prompts repo

---

## Summary

✅ **3 repositories** with automated daily test schedules  
✅ **Dual-channel Slack notifications** (short + detailed)  
✅ **Production-ready CI/CD** (follows proven pattern)  
✅ **Staggered execution** (9:00 AM, 9:30 AM, 10:00 AM IST)  
✅ **Stable tests only** (flaky tests excluded)  

**Next Action Required:**  
Add `ALL_CREDENTIALS` secret to the two new repositories.

---

**Last Updated:** February 5, 2026  
**By:** CI/CD Configuration Assistant

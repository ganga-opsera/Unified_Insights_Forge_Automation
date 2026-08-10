# CI/CD Schedule Update Summary

## Updated Workflows

Both repositories now have schedules configured for IST timezone, but **commented out** for manual control.

---

## 1. Insights_API_Automation_Playwright

**File:** `.github/workflows/api-tests-cicd.yml`

**Schedule:** 9:30 AM IST (4:00 AM UTC) - **COMMENTED OUT**

```yaml
# Schedule disabled — uncomment below to enable daily 9:30 AM IST runs
# schedule:
#   - cron: '0 4 * * *'  # Daily at 9:30 AM IST (4:00 AM UTC)
```

**Current Triggers:**
- ✅ Push to main/develop
- ✅ Pull requests
- ✅ Manual trigger (workflow_dispatch)
- ❌ Schedule (disabled, ready to enable)

---

## 2. Insights_AI_Prompts_Automation

**File:** `.github/workflows/qa-agent-tests-cicd.yml`

**Schedule:** 10:00 AM IST (4:30 AM UTC) - **COMMENTED OUT**

```yaml
# Schedule disabled — uncomment below to enable daily 10:00 AM IST runs
# schedule:
#   - cron: '30 4 * * *'  # Daily at 10:00 AM IST (4:30 AM UTC)
```

**Current Triggers:**
- ✅ Push to main/develop
- ✅ Pull requests
- ✅ Manual trigger (workflow_dispatch)
- ❌ Schedule (disabled, ready to enable)

---

## Quick Reference: IST to UTC Conversion

| IST Time | UTC Time | Repository | Status |
|----------|----------|------------|--------|
| 9:30 AM  | 4:00 AM  | API Automation | Commented out |
| 10:00 AM | 4:30 AM  | AI Prompts | Commented out |

---

## How to Enable Scheduled Runs

### For API Automation (9:30 AM IST):

Edit `.github/workflows/api-tests-cicd.yml` and uncomment lines:

```yaml
schedule:
  - cron: '0 4 * * *'  # Daily at 9:30 AM IST (4:00 AM UTC)
```

### For AI Prompts (10:00 AM IST):

Edit `.github/workflows/qa-agent-tests-cicd.yml` and uncomment lines:

```yaml
schedule:
  - cron: '30 4 * * *'  # Daily at 10:00 AM IST (4:30 AM UTC)
```

---

## Current State

Both workflows are now configured to:
1. **Run manually** via GitHub Actions UI
2. **Run on push/PR** to main/develop branches
3. **Have schedules ready** but commented out for your control

When you're ready to enable automatic daily runs, simply uncomment the schedule section in each workflow file.

---

## Execution Order (When Enabled)

| Time (IST) | Repository | Tests |
|------------|------------|-------|
| 9:30 AM | API Automation | ~15 dashboard API tests |
| 10:00 AM | AI Prompts | 5 QA agent test suites |

This gives 30 minutes between runs to avoid resource conflicts.

---

**Status:** ✅ Schedules configured and commented out
**Date:** February 5, 2026
**Ready to enable:** Uncomment schedule blocks when needed

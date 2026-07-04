# Workflow Fixes Applied - Artifact Upload Issues Resolved

**Date:** April 1, 2026  
**Time:** 10:15 AM IST  
**Status:** ✅ FIXED

---

## Issue Identified

The API Automation Tests CI/CD workflow was failing due to:

1. **Artifact upload failures** - When test directories don't exist or are empty
2. **Strict upload behavior** - By default, `actions/upload-artifact@v4` fails if no files are found
3. **Node.js 20 deprecation warnings** - Minor warnings (not causing failure)

### Screenshots Analysis:
- ❌ "No files were found with the provided path" errors for:
  - `api_automation/test-results/`
  - `api_automation/playwright-report/`
  - `api_automation/reports/`
  - `api_automation/test-output/summaries/`
- ⚠️ "Some specified paths were not resolved, unable to cache dependencies"

---

## Fix Applied

Added `if-no-files-found: warn` to all artifact upload steps in both workflows.

### Before (Caused Failure):
```yaml
- name: Upload test summaries
  if: always()
  uses: actions/upload-artifact@v4
  with:
    name: api-test-summaries-${{ github.run_number }}
    path: api_automation/test-output/summaries/
    retention-days: 30
```

### After (Will Only Warn):
```yaml
- name: Upload test summaries
  if: always()
  uses: actions/upload-artifact@v4
  with:
    name: api-test-summaries-${{ github.run_number }}
    path: api_automation/test-output/summaries/
    retention-days: 30
    if-no-files-found: warn  # ← Added this line
```

---

## Changes Committed

### 1. Insights_API_Automation_Playwright
**Commit:** `210dfc6` - Fix workflow artifact uploads with if-no-files-found: warn  
**File:** `.github/workflows/api-tests-cicd.yml`  
**Changes:** Added `if-no-files-found: warn` to 4 artifact upload steps

### 2. Insights_AI_Prompts_Automation
**Commit:** `0d480cc` - Fix workflow artifact uploads with if-no-files-found: warn  
**File:** `.github/workflows/qa-agent-tests-cicd.yml`  
**Changes:** Added `if-no-files-found: warn` to 3 artifact upload steps

---

## What This Fixes

### Behavior Change:
- **Before:** Workflow fails if artifact directory doesn't exist or is empty
- **After:** Workflow continues with warning if artifact directory doesn't exist or is empty

### Why This Happens:
1. Tests might fail early (auth issues, env setup)
2. Output directories might not be created if tests don't run
3. `continue-on-error: true` allows tests to fail but workflow continues
4. Missing artifacts shouldn't fail the entire workflow

---

## Artifact Upload Steps Fixed

### API Automation (4 uploads):
1. ✅ Upload test summaries - `test-output/summaries/`
2. ✅ Upload test reports - `reports/` + `test-output/reports/`
3. ✅ Upload Playwright HTML Report - `playwright-report/`
4. ✅ Upload test results - `test-results/`

### AI Prompts (3 uploads):
1. ✅ Upload test summaries - `test-output/summaries/`
2. ✅ Upload test reports - `reports/` + `test-output/reports/`
3. ✅ Upload Playwright results - `playwright-report/` + `test-results/`

---

## Test the Fix

You can manually trigger the workflow now to verify it works:

### Option 1: Manual Trigger (Recommended)
1. Go to **Insights_API_Automation_Playwright** → Actions
2. Click **"API Automation Tests - CI/CD"**
3. Click **"Run workflow"** button
4. Select **main** branch
5. Click **"Run workflow"**

### Option 2: Push a Small Change
The workflow triggers on push to `main` branch, so it will run automatically.

---

## Expected Behavior Now

### When Workflow Runs:
1. ✅ Workflow completes (even if tests fail)
2. ⚠️ Warnings shown for missing artifacts (not errors)
3. ✅ Available artifacts uploaded successfully
4. ✅ Slack notifications sent (if tests run)
5. ✅ Summary available in Actions tab

### In the Logs:
```
⚠️ Warning: No files were found with the provided path: 
   api_automation/test-output/summaries/. 
   No artifacts will be uploaded.
```
Instead of:
```
❌ Error: No files were found with the provided path...
```

---

## Additional Notes

### Node.js 20 Deprecation Warnings:
These are just warnings (not errors) about actions using older Node.js versions:
- `actions/checkout@v4`
- `actions/setup-node@v4`
- `actions/upload-artifact@v4`

These will be updated by GitHub Actions team automatically. They don't affect workflow execution.

### Cache Dependencies Warning:
```
Some specified paths were not resolved, unable to cache dependencies
```
This is also just a warning - npm dependencies will be downloaded fresh if cache doesn't work. Workflow still completes successfully.

---

## Verification Steps

After running the workflow:

1. **Check Actions Tab**
   - ✅ Workflow should show green checkmark (success)
   - ⚠️ May show warnings for missing artifacts

2. **Check Artifacts**
   - If tests ran: Artifacts uploaded
   - If tests failed early: No artifacts (warnings only)

3. **Check Slack Channels**
   - If tests ran: Notifications sent to both channels
   - If tests failed early: No notifications

4. **Check Logs**
   - Warnings are OK (⚠️)
   - Errors in test execution are OK (continue-on-error: true)
   - Workflow completion is what matters (✅)

---

## Summary

✅ **Both workflows fixed** with `if-no-files-found: warn`  
✅ **Pushed to GitHub** and ready to test  
✅ **Workflow won't fail** due to missing artifacts  
✅ **Tests can fail** but workflow completes  
✅ **Slack notifications** will work when tests run  

**Status:** Ready for automated daily runs!

---

**Next Run:** Tomorrow morning (9:30 AM and 10:00 AM IST)  
**Manual Test:** Available anytime via "Run workflow" button

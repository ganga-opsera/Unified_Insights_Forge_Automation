# TC5 and TC6 Date Filter Validation Update Summary

## Overview
Successfully updated date-filter Playwright test files to include TC5 and TC6 validations after the "Try New Version Link & API Validation" step (TC4).

## What TC5 and TC6 Do

### TC5: New Version Initial Dashboard Load
- **Purpose**: Equivalent to TC2 but performed on the newly landed page after clicking "Try New Version!"
- **Actions**:
  - Waits for the new page to stabilize
  - Captures the current date range on the new version page
  - Monitors and records API calls made during initial load
  - Takes a screenshot for documentation
  - Adds results to the report entries

### TC6: New Version After Date Filter Applied  
- **Purpose**: Equivalent to TC3 but performed on the newly landed page
- **Actions**:
  - Applies a different date filter on the new version page
  - Validates that API payloads contain correct toDate values (yesterday, not future dates)
  - Monitors and records API calls made during date filter change
  - Takes a screenshot after filter application
  - Verifies that the date filter persisted correctly
  - Adds results to the report entries with validation results

## Files Successfully Updated (22 files)

### ✅ Files WITH "Try New Version!" functionality (Updated with TC5/TC6):

1. **DORA Dashboard Tests**:
   - `opsera-insights-dora-dashboard-custom-date-filter.spec.ts`
   - `opsera-insights-dora-dashboard-normal-date-filter.spec.ts`

2. **AQP Dashboard Tests**:
   - `opsera-insights-aqp-dashboard-custom-date-filter.spec.ts`
   - `opsera-insights-aqp-dashboard-normal-date-filter.spec.ts`

3. **ASP Dashboard Tests**:
   - `opsera-insights-asp-dashboard-custom-date-filter.spec.ts`
   - `opsera-insights-asp-dashboard-normal-date-filter.spec.ts`

4. **Code Reliability Dashboard Tests**:
   - `opsera-insights-code-reliability-dashboard-custom-date-filter.spec.ts`
   - `opsera-insights-code-reliability-dashboard-normal-date-filter.spec.ts`

5. **Custom Dashboard Tests**:
   - `opsera-insights-custom-dashboard-custom-date-filter.spec.ts`
   - `opsera-insights-custom-dashboard-normal-date-filter.spec.ts`

6. **DevEx Dashboard Tests**:
   - `opsera-insights-devex-dashboard-custom-date-filter.spec.ts`
   - `opsera-insights-devex-dashboard-normal-date-filter.spec.ts`

7. **GHAS Dashboard Tests**:
   - `opsera-insights-ghas-dashboard-custom-date-filter.spec.ts`
   - `opsera-insights-ghas-dashboard-normal-date-filter.spec.ts`

8. **Investment Dashboard Tests**:
   - `opsera-insights-investment-dashboard-custom-date-filter.spec.ts`
   - `opsera-insights-investment-dashboard-normal-date-filter.spec.ts`

9. **Leadership Dashboard Tests**:
   - `opsera-insights-leadership-dashboard-custom-date-filter.spec.ts`
   - `opsera-insights-leadership-dashboard-normal-date-filter.spec.ts`

10. **Release Management (RM) Dashboard Tests**:
    - `opsera-insights-rm-dashboard-custom-date-filter.spec.ts`
    - `opsera-insights-rm-dashboard-normal-date-filter.spec.ts`

11. **Sprint Velocity Dashboard Tests**:
    - `opsera-insights-sprint-velocity-dashboard-custom-date-filter.spec.ts`
    - `opsera-insights-sprint-velocity-dashboard-normal-date-filter.spec.ts`

## Files NOT Updated (12 files)

### ❌ Files WITHOUT "Try New Version!" functionality (Correctly ignored):

**AI-Related Dashboards** (8 files):
- `opsera-insights-ai-code-assistant-custom-date-filter.spec.ts`
- `opsera-insights-ai-code-assistant-normal-date-filter.spec.ts`
- `opsera-insights-amazonq-dashboard-custom-date-filter.spec.ts`
- `opsera-insights-amazonq-dashboard-normal-date-filter.spec.ts`
- `opsera-insights-copilot-dashboard-custom-date-filter.spec.ts`
- `opsera-insights-copilot-dashboard-normal-date-filter.spec.ts`
- `opsera-insights-cursor-dashboard-custom-date-filter.spec.ts`
- `opsera-insights-cursor-dashboard-normal-date-filter.spec.ts`
- `opsera-insights-gitlabduo-dashboard-custom-date-filter.spec.ts`
- `opsera-insights-gitlabduo-dashboard-normal-date-filter.spec.ts`
- `opsera-insights-windsurf-dashboard-custom-date-filter.spec.ts`
- `opsera-insights-windsurf-dashboard-normal-date-filter.spec.ts`

*Note: These AI-related and custom dashboard tests don't have "Try New Version!" functionality, so TC5/TC6 are not applicable.*

## Key Implementation Details

### Conditional Execution
- TC5 and TC6 only execute if:
  - `tryNewVersionResult.status === 'PASSED'`
  - `tryNewVersionResult.landingUrl` exists

### Error Handling
- Both TC5 and TC6 include try-catch blocks to handle errors gracefully
- If errors occur, they are logged and added to the report entries

### API Monitoring
- TC5 monitors API calls during initial page load on new version
- TC6 monitors API calls specifically after date filter changes
- Uses timestamp filtering to capture only relevant API calls

### Screenshot Documentation
- TC5 takes screenshot of initial state on new version page
- TC6 takes screenshot after date filter is applied on new version page

### Validation
- TC6 includes the same toDate validation as TC3
- Ensures API payloads contain correct yesterday date (not future dates)
- Results are included in the final test assertions

## Test Flow After Update

1. **TC1**: Login and Navigation
2. **TC2**: Initial Dashboard Load (Before Date Filter Change)
3. **TC3**: After Date Filter Applied  
4. **TC4**: Try New Version Link & API Validation
5. **TC5**: New Version Initial Dashboard Load *(NEW)*
6. **TC6**: New Version After Date Filter Applied *(NEW)*

## HTML Report Integration
- TC5 and TC6 results are automatically included in the generated HTML reports
- Screenshots and API call details are preserved
- Validation results are shown in the report summary
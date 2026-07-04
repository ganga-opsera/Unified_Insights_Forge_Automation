#!/usr/bin/env python3
"""
Script to update the assertions in date-filter tests to include TC6 validation
"""

import os
import re
import glob

def update_assertions_for_tc6(file_path):
    """Update assertions to include TC6 validation"""
    
    print(f"Updating assertions in: {file_path}")
    
    with open(file_path, 'r', encoding='utf-8') as f:
        content = f.read()
    
    # Look for the specific assertion pattern to update
    assertion_pattern = r'(    // Hard assertions — both must pass\s*\n    expect\(tryNewVersionResult\.status[^}]*?expect\(toDateValidation\.overallPass, [^}]*?\)\.toBe\(true\);)'
    
    match = re.search(assertion_pattern, content, re.MULTILINE | re.DOTALL)
    
    if not match:
        print(f"  ❌ Could not find assertion pattern to update in {file_path}")
        return False
        
    original_assertions = match.group(1)
    
    # Create updated assertions that include TC6 validation
    updated_assertions = original_assertions.replace(
        'expect(toDateValidation.overallPass,',
        '''// Check TC6 toDate validation if it was performed
    const tc6Entry = reportEntries.find(entry => entry.step === 'TC6: New Version After Date Filter Applied');
    if (tc6Entry && tc6Entry.toDateValidation && !tc6Entry.toDateValidation.overallPass) {
      const tc6Failed = tc6Entry.toDateValidation.failedCalls.length;
      expect(tc6Entry.toDateValidation.overallPass, `TC6 toDate validation failed: ${tc6Failed} API call(s) have wrong toDate (expected yesterday: ${yesterday})`).toBe(true);
    }
    
    expect(toDateValidation.overallPass,'''
    )
    
    # Apply the change
    updated_content = content.replace(original_assertions, updated_assertions)
    
    # Write back
    with open(file_path, 'w', encoding='utf-8') as f:
        f.write(updated_content)
    
    print(f"  ✅ Successfully updated assertions in {file_path}")
    return True

def main():
    """Update assertions in successfully modified files"""
    
    # Files that were successfully updated with TC5/TC6 (from previous script output)
    successfully_updated_files = [
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-aqp-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-aqp-dashboard-normal-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-asp-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-asp-dashboard-normal-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-code-reliability-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-code-reliability-dashboard-normal-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-custom-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-custom-dashboard-normal-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-dora-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-dora-dashboard-normal-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-ghas-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-ghas-dashboard-normal-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-investment-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-investment-dashboard-normal-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-leadership-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-leadership-dashboard-normal-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-rm-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-rm-dashboard-normal-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-sprint-velocity-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-sprint-velocity-dashboard-normal-date-filter.spec.ts"
    ]
    
    success_count = 0
    
    for file_path in successfully_updated_files:
        if os.path.exists(file_path):
            if update_assertions_for_tc6(file_path):
                success_count += 1
        else:
            print(f"  ⚠️ File not found: {file_path}")
    
    print(f"\n📊 Assertion update summary: {success_count}/{len(successfully_updated_files)} files updated")

if __name__ == "__main__":
    main()
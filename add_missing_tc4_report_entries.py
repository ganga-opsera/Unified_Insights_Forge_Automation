#!/usr/bin/env python3
"""
Script to add missing TC4 report entries to all test files that have TC5/TC6 functionality
"""

import os
import re

def add_tc4_report_entry(file_path):
    """Add TC4 report entry if missing"""
    
    print(f"Checking TC4 report entry in: {file_path}")
    
    with open(file_path, 'r', encoding='utf-8') as f:
        content = f.read()
    
    # Check if file has tryNewVersionLinkAndCheckApiErrors but no TC4 report entry
    if 'tryNewVersionLinkAndCheckApiErrors' not in content:
        print(f"  ℹ️ No tryNewVersionLinkAndCheckApiErrors found, skipping")
        return False
    
    if 'TC4: Try New Version Link & API Validation' in content and 'reportEntries.push' in content and 'tryNewVersionResult: tryNewVersionResult' in content:
        print(f"  ✅ TC4 report entry already exists")
        return False
    
    # Find the pattern after tryNewVersionLinkAndCheckApiErrors call
    pattern = r'(\s+const tryNewVersionResult = await tryNewVersionLinkAndCheckApiErrors\([^}]+\}\);\s+)(// TC5:)'
    
    tc4_report_entry = '''
    // Add TC4 report entry
    reportEntries.push({
      step: 'TC4: Try New Version Link & API Validation',
      dateRange: 'N/A',
      apiCalls: [], // API calls are captured within tryNewVersionLinkAndCheckApiErrors
      screenshotBase64: undefined,
      screenshotPath: undefined,
      timestamp: new Date().toISOString(),
      tryNewVersionResult: tryNewVersionResult
    });
    
    '''
    
    if re.search(pattern, content, re.DOTALL):
        updated_content = re.sub(pattern, r'\1' + tc4_report_entry + r'\2', content, flags=re.DOTALL)
        
        with open(file_path, 'w', encoding='utf-8') as f:
            f.write(updated_content)
        
        print(f"  ✅ Added TC4 report entry to {file_path}")
        return True
    else:
        print(f"  ❌ Could not find pattern to insert TC4 report entry")
        return False

def main():
    """Add missing TC4 report entries to all relevant test files"""
    
    test_dir = "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests"
    
    # List of files that we know have TC5/TC6 functionality
    test_files = [
        "opsera-insights-rm-dashboard-normal-date-filter.spec.ts",
        "opsera-insights-dora-dashboard-custom-date-filter.spec.ts",
        "opsera-insights-devex-dashboard-custom-date-filter.spec.ts",
        "opsera-insights-dora-dashboard-normal-date-filter.spec.ts",
        "opsera-insights-devex-dashboard-normal-date-filter.spec.ts",
        "opsera-insights-rm-dashboard-custom-date-filter.spec.ts",
        "opsera-insights-custom-dashboard-custom-date-filter.spec.ts",
        "opsera-insights-investment-dashboard-custom-date-filter.spec.ts",
        "opsera-insights-sprint-velocity-dashboard-normal-date-filter.spec.ts",
        "opsera-insights-ghas-dashboard-custom-date-filter.spec.ts",
        "opsera-insights-leadership-dashboard-custom-date-filter.spec.ts",
        "opsera-insights-code-reliability-dashboard-custom-date-filter.spec.ts",
        "opsera-insights-asp-dashboard-normal-date-filter.spec.ts",
        "opsera-insights-aqp-dashboard-normal-date-filter.spec.ts",
        "opsera-insights-code-reliability-dashboard-normal-date-filter.spec.ts",
        "opsera-insights-asp-dashboard-custom-date-filter.spec.ts",
        "opsera-insights-aqp-dashboard-custom-date-filter.spec.ts",
        "opsera-insights-custom-dashboard-normal-date-filter.spec.ts",
        "opsera-insights-investment-dashboard-normal-date-filter.spec.ts",
        "opsera-insights-sprint-velocity-dashboard-custom-date-filter.spec.ts",
        "opsera-insights-ghas-dashboard-normal-date-filter.spec.ts",
        "opsera-insights-leadership-dashboard-normal-date-filter.spec.ts"
    ]
    
    print(f"📁 Processing {len(test_files)} test files")
    
    success_count = 0
    
    for file_name in test_files:
        file_path = os.path.join(test_dir, file_name)
        if os.path.exists(file_path):
            if add_tc4_report_entry(file_path):
                success_count += 1
        else:
            print(f"  ⚠️ File not found: {file_path}")
    
    print(f"\n📊 Summary: {success_count} files updated with TC4 report entries")
    print("✅ All missing TC4 report entries should now be added!")

if __name__ == "__main__":
    main()
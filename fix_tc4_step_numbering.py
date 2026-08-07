#!/usr/bin/env python3
"""
Script to fix the step numbering for TC4: Try New Version Link & API Validation
Current: Step 7 or Step 8 -> Should be: TC4
"""

import os
import re

def fix_tc4_step_numbering(file_path):
    """Fix TC4 step numbering in a single file"""
    
    print(f"Fixing TC4 step numbering in: {file_path}")
    
    with open(file_path, 'r', encoding='utf-8') as f:
        content = f.read()
    
    # Check if file has the tryNewVersionLinkAndCheckApiErrors functionality
    if 'tryNewVersionLinkAndCheckApiErrors' not in content:
        print(f"  ℹ️ No tryNewVersionLinkAndCheckApiErrors found, skipping")
        return False
    
    changes_made = False
    
    # Fix Step 7 -> TC4
    pattern1 = r'(    // )Step 7: Try "Try new version!" link.*?\n(    console\.log\([\'"])🆕 Step 7: Checking for "Try new version!" link\.\.\.([\'"])\);'
    replacement1 = r'\1TC4: Try New Version Link & API Validation\n\2🆕 TC4: Checking for "Try new version!" link...\3);'
    
    if re.search(pattern1, content, re.MULTILINE):
        content = re.sub(pattern1, replacement1, content, flags=re.MULTILINE)
        changes_made = True
        print(f"  ✅ Fixed Step 7 -> TC4")
    
    # Fix Step 8 -> TC4 (for DevEx tests that have different numbering)
    pattern2 = r'(    // )Step 8: Try "Try new version!" link.*?\n(    console\.log\([\'"])🆕 Step 8: Checking for "Try new version!" link\.\.\.([\'"])\);'
    replacement2 = r'\1TC4: Try New Version Link & API Validation\n\2🆕 TC4: Checking for "Try new version!" link...\3);'
    
    if re.search(pattern2, content, re.MULTILINE):
        content = re.sub(pattern2, replacement2, content, flags=re.MULTILINE)
        changes_made = True
        print(f"  ✅ Fixed Step 8 -> TC4")
    
    # Add TC4 report entry if tryNewVersionResult exists but no TC4 report entry
    if 'tryNewVersionResult' in content and 'TC4: Try New Version Link & API Validation' not in content:
        # Find the pattern after tryNewVersionLinkAndCheckApiErrors call
        tc4_report_pattern = r'(\s+const tryNewVersionResult = await tryNewVersionLinkAndCheckApiErrors\([^}]+\}\);\s+)(// TC5:)'
        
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
        
        if re.search(tc4_report_pattern, content, re.DOTALL):
            content = re.sub(tc4_report_pattern, r'\1' + tc4_report_entry + r'\2', content, flags=re.DOTALL)
            changes_made = True
            print(f"  ✅ Added TC4 report entry")
    
    if changes_made:
        with open(file_path, 'w', encoding='utf-8') as f:
            f.write(content)
        print(f"  ✅ Updated {file_path}")
        return True
    else:
        print(f"  ℹ️ No changes needed")
        return False

def main():
    """Fix TC4 step numbering in all relevant date-filter test files"""
    
    test_dir = "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests"
    
    if not os.path.exists(test_dir):
        print(f"❌ Test directory not found: {test_dir}")
        return
    
    # Get all date-filter spec files
    test_files = []
    for file in os.listdir(test_dir):
        if file.endswith('-date-filter.spec.ts'):
            test_files.append(os.path.join(test_dir, file))
    
    print(f"📁 Found {len(test_files)} date-filter test files")
    
    success_count = 0
    
    for file_path in test_files:
        if fix_tc4_step_numbering(file_path):
            success_count += 1
    
    print(f"\n📊 Summary: {success_count} files updated")
    print("✅ All TC4 step numbering issues should now be resolved!")

if __name__ == "__main__":
    main()
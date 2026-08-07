#!/usr/bin/env python3
"""
Script to fix missing 'yesterday' variable declaration in TC6 code
"""

import os
import re

def fix_yesterday_in_file(file_path):
    """Fix missing yesterday variable in a single file"""
    
    print(f"Fixing yesterday variable in: {file_path}")
    
    with open(file_path, 'r', encoding='utf-8') as f:
        content = f.read()
    
    # Check if file uses 'yesterday' but doesn't declare it
    if 'yesterday)' not in content:
        print(f"  ℹ️ No 'yesterday' usage found, skipping")
        return False
    
    if 'const yesterday = getYesterday()' in content:
        print(f"  ✅ Already has yesterday declaration")
        return False
    
    # Find where to insert the yesterday declaration - right before TC6 validation
    pattern = r'(\s+)(// Validate toDate in TC6 API calls\s+const tc6ToDateValidation.*?validateToDateInPayloads\([^,]+, yesterday\);)'
    
    match = re.search(pattern, content, re.DOTALL)
    
    if not match:
        print(f"  ❌ Could not find TC6 validation pattern")
        return False
    
    # Insert yesterday declaration before the validation
    indent = match.group(1)
    validation_code = match.group(2)
    
    new_code = f"""{indent}// Get yesterday date for toDate validation
{indent}const yesterday = getYesterday();
{indent}
{indent}{validation_code}"""
    
    updated_content = content.replace(match.group(0), new_code)
    
    with open(file_path, 'w', encoding='utf-8') as f:
        f.write(updated_content)
    
    print(f"  ✅ Fixed yesterday declaration")
    return True

def main():
    """Fix yesterday variable in all files that need it"""
    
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
        if fix_yesterday_in_file(file_path):
            success_count += 1
    
    print(f"\n📊 Summary: {success_count} files updated")
    print("✅ All yesterday variable issues should now be resolved!")

if __name__ == "__main__":
    main()
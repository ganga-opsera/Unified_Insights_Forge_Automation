#!/usr/bin/env python3
"""
Script to fix ALL missing imports for TC6 functionality in date-filter test files
"""

import os
import re

def fix_imports_in_file(file_path):
    """Fix missing imports in a single file"""
    
    print(f"Fixing imports in: {file_path}")
    
    with open(file_path, 'r', encoding='utf-8') as f:
        content = f.read()
    
    # Check if we have TC6 functionality but are missing imports
    has_tc6 = 'TC6:' in content
    if not has_tc6:
        print(f"  ℹ️ No TC6 found, skipping")
        return False
    
    # List of functions that TC6 needs
    needed_functions = [
        'selectDifferentDateRange',
        'validateToDateInPayloads', 
        'getYesterday',
        'filterApiCallsRequestStartedOnOrAfter'
    ]
    
    # Check which ones are missing
    missing_functions = []
    for func in needed_functions:
        if func not in content or f'{func},' not in content:
            missing_functions.append(func)
    
    if not missing_functions:
        print(f"  ✅ All imports already present")
        return False
    
    print(f"  📝 Missing functions: {missing_functions}")
    
    # Find the import block pattern
    import_pattern = r'(import \{[^}]+)(} from \'\.\/utils\/dashboard-date-filter-helpers\';)'
    
    match = re.search(import_pattern, content, re.DOTALL)
    
    if not match:
        print(f"  ❌ Could not find import pattern")
        return False
    
    # Get the current import content
    current_imports = match.group(1)
    
    # Add missing functions to imports
    for func in missing_functions:
        if f'{func},' not in current_imports:
            # Find a good place to insert - before the 'type' declarations if they exist
            if 'type DetailedAPICall,' in current_imports:
                current_imports = current_imports.replace(
                    'type DetailedAPICall,',
                    f'{func},\n  type DetailedAPICall,'
                )
            elif 'buildDateFilterHtmlReportPath,' in current_imports:
                current_imports = current_imports.replace(
                    'buildDateFilterHtmlReportPath,',
                    f'buildDateFilterHtmlReportPath,\n  {func},'
                )
            else:
                # Add at the end before the closing brace
                current_imports = current_imports.rstrip() + f',\n  {func}'
    
    # Update the content
    new_import_block = current_imports + match.group(2)
    updated_content = content.replace(match.group(0), new_import_block)
    
    with open(file_path, 'w', encoding='utf-8') as f:
        f.write(updated_content)
    
    print(f"  ✅ Fixed imports - added: {missing_functions}")
    return True

def main():
    """Fix imports in all files that have TC6"""
    
    # Find all date filter test files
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
        if fix_imports_in_file(file_path):
            success_count += 1
    
    print(f"\n📊 Summary: {success_count} files updated")
    print("✅ All TC6 import issues should now be resolved!")

if __name__ == "__main__":
    main()
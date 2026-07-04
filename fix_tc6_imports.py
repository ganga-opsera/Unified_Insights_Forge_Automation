#!/usr/bin/env python3
"""
Script to fix missing imports for TC6 functionality in date-filter test files
"""

import os
import re

def fix_imports_in_file(file_path):
    """Fix missing imports in a single file"""
    
    print(f"Fixing imports in: {file_path}")
    
    with open(file_path, 'r', encoding='utf-8') as f:
        content = f.read()
    
    # Check if selectDifferentDateRange is already imported
    if 'selectDifferentDateRange,' in content:
        print(f"  ✅ Already has selectDifferentDateRange import")
        return False
    
    # Find the import block and add missing functions
    import_pattern = r'(import \{\s*\n(?:  [^}]+,\s*\n)*)(  validateToDateNotFuture,\s*\n)'
    
    # Try to find the pattern and add the missing imports
    match = re.search(import_pattern, content, re.MULTILINE)
    
    if match:
        # Add the missing imports before validateToDateNotFuture
        new_imports = '''  selectDifferentDateRange,
  validateToDateInPayloads,
  getYesterday,
'''
        
        updated_content = content.replace(
            match.group(2),
            new_imports + match.group(2)
        )
        
        with open(file_path, 'w', encoding='utf-8') as f:
            f.write(updated_content)
        
        print(f"  ✅ Fixed imports in {file_path}")
        return True
    else:
        # Fallback: try to find a different pattern
        import_pattern2 = r'(import \{\s*\n(?:  [^}]+,\s*\n)*)(  buildDateFilterHtmlReportPath,\s*\n)'
        match2 = re.search(import_pattern2, content, re.MULTILINE)
        
        if match2:
            new_imports = '''  selectDifferentDateRange,
  validateToDateInPayloads,
  getYesterday,
'''
            updated_content = content.replace(
                match2.group(2),
                new_imports + match2.group(2)
            )
            
            with open(file_path, 'w', encoding='utf-8') as f:
                f.write(updated_content)
            
            print(f"  ✅ Fixed imports in {file_path} (pattern 2)")
            return True
        else:
            print(f"  ❌ Could not find import pattern in {file_path}")
            return False

def main():
    """Fix imports in all files that need it"""
    
    files_to_fix = [
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-asp-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-code-reliability-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-custom-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-dora-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-ghas-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-investment-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-leadership-dashboard-custom-date-filter.spec.ts",
        "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests/opsera-insights-rm-dashboard-custom-date-filter.spec.ts"
    ]
    
    success_count = 0
    
    for file_path in files_to_fix:
        if os.path.exists(file_path):
            if fix_imports_in_file(file_path):
                success_count += 1
        else:
            print(f"  ⚠️ File not found: {file_path}")
    
    print(f"\n📊 Summary: {success_count}/{len(files_to_fix)} files updated")
    print("✅ All TC6 import issues should now be resolved!")

if __name__ == "__main__":
    main()
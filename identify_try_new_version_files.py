#!/usr/bin/env python3
"""
Script to identify which date-filter test files have the "Try new version!" functionality
"""

import os
import glob

def check_file_for_try_new_version(file_path):
    """Check if a file has the tryNewVersionLinkAndCheckApiErrors functionality"""
    
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            content = f.read()
        
        # Check for tryNewVersionLinkAndCheckApiErrors function call
        has_try_new_version = 'tryNewVersionLinkAndCheckApiErrors' in content
        
        # Also check for "Try new version!" text to confirm it's implemented
        has_try_new_version_text = 'Try new version!' in content or 'tryNewVersionLink' in content
        
        return has_try_new_version and has_try_new_version_text, content
        
    except Exception as e:
        print(f"Error reading {file_path}: {e}")
        return False, ""

def main():
    """Identify files with Try new version functionality"""
    
    # Define the base directory for tests
    base_dir = "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests"
    
    # Find all date-filter test files
    pattern = os.path.join(base_dir, "opsera-insights-*-date-filter.spec.ts")
    test_files = glob.glob(pattern)
    
    print(f"Analyzing {len(test_files)} date-filter test files...\n")
    
    files_with_try_new_version = []
    files_without_try_new_version = []
    
    for test_file in sorted(test_files):
        file_name = os.path.basename(test_file)
        has_functionality, content = check_file_for_try_new_version(test_file)
        
        if has_functionality:
            files_with_try_new_version.append(test_file)
            print(f"✅ {file_name} - HAS Try New Version functionality")
        else:
            files_without_try_new_version.append(test_file)
            print(f"❌ {file_name} - NO Try New Version functionality")
            
            # Check what type of dashboard it is
            if any(ai_keyword in file_name.lower() for ai_keyword in ['ai-code-assistant', 'amazonq', 'copilot', 'cursor', 'gitlabduo', 'windsurf']):
                print(f"   (AI-related dashboard - expected to not have Try New Version)")
            elif 'custom' in file_name and 'custom-date-filter' in file_name:
                print(f"   (Custom dashboard - expected to not have Try New Version)")
            elif any(dashboard_type in file_name.lower() for dashboard_type in ['devex']):
                print(f"   (DevEx dashboard - may not have Try New Version)")
    
    print(f"\n📊 SUMMARY:")
    print(f"Files WITH Try New Version functionality: {len(files_with_try_new_version)}")
    print(f"Files WITHOUT Try New Version functionality: {len(files_without_try_new_version)}")
    
    print(f"\n✅ Files that HAVE Try New Version (should be updated with TC5/TC6):")
    for f in files_with_try_new_version:
        print(f"   {os.path.basename(f)}")
    
    print(f"\n❌ Files that DON'T have Try New Version (can be ignored):")
    for f in files_without_try_new_version:
        print(f"   {os.path.basename(f)}")
    
    return files_with_try_new_version

if __name__ == "__main__":
    main()
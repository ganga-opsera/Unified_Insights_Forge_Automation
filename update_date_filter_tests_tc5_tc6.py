#!/usr/bin/env python3
"""
Script to update date-filter Playwright tests to add TC5 and TC6
after the "Try New Version Link & API Validation" step.
"""

import os
import re
import glob

def update_date_filter_test(file_path):
    """Update a single date-filter test file to add TC5 and TC6 validations"""
    
    print(f"Updating: {file_path}")
    
    with open(file_path, 'r', encoding='utf-8') as f:
        content = f.read()
    
    # Find the tryNewVersionLinkAndCheckApiErrors call
    pattern = r'(    // Step 7: Try "Try new version!" link and check API errors on landing page\s*\n    console\.log\(\'🆕 Step 7: Checking for "Try new version!" link\.\.\.\'\);\s*\n    const tryNewVersionResult = await tryNewVersionLinkAndCheckApiErrors\(page, failedHttpRequests, \{\s*\n      slug: \'[^\']+\',\s*\n      environment\s*\n    \}\);)'
    
    match = re.search(pattern, content, re.MULTILINE | re.DOTALL)
    
    if not match:
        print(f"  ❌ Could not find tryNewVersionLinkAndCheckApiErrors pattern in {file_path}")
        return False
        
    original_step7 = match.group(1)
    
    # Extract the slug value for the test
    slug_match = re.search(r'slug: \'([^\']+)\'', original_step7)
    if not slug_match:
        print(f"  ❌ Could not extract slug from {file_path}")
        return False
    
    slug = slug_match.group(1)
    
    # Create the new TC5 and TC6 steps
    tc5_tc6_steps = f'''
    // TC5: Verify date-related checks on newly landed page (equivalent to TC2)
    if (tryNewVersionResult.status === 'PASSED' && tryNewVersionResult.landingUrl) {{
      console.log('📅 TC5: Verifying initial date state on new version page...');
      
      const tc5ApiCallsBeforeCheck = allAPICalls.length;
      currentContext.value = 'TC5: New Version Initial Load Check';
      
      // Wait for the new page to stabilize
      await waitForDashboardLoad(page);
      await waitForAPISettle(page);
      
      // Capture the current date range on the new version page
      const tc5DateRange = await getCurrentlySelectedDateRange(page);
      console.log(`📅 TC5 - Current date range on new page: "${{tc5DateRange}}"`);
      
      // Capture API calls made during TC5
      const tc5ApiCalls = allAPICalls.slice(tc5ApiCallsBeforeCheck);
      
      // Take screenshot for TC5
      const tc5ScreenshotPath = path.join(screenshotsDir, `{slug}_tc5_new_version_initial_${{ts}}.png`);
      const tc5ScreenshotBase64 = await takeFullPageScreenshot(page, tc5ScreenshotPath);
      
      // Add TC5 report entry
      reportEntries.push({{
        step: 'TC5: New Version Initial Dashboard Load',
        dateRange: tc5DateRange,
        apiCalls: tc5ApiCalls,
        screenshotBase64: tc5ScreenshotBase64,
        screenshotPath: tc5ScreenshotPath,
        timestamp: new Date().toISOString()
      }});
      
      console.log(`✅ TC5 completed - captured ${{tc5ApiCalls.length}} API calls`);
    }}
    
    // TC6: Apply date filter on new version page and validate (equivalent to TC3)
    if (tryNewVersionResult.status === 'PASSED' && tryNewVersionResult.landingUrl) {{
      console.log('📅 TC6: Applying date filter on new version page...');
      
      const tc6DateFilterStartMs = Date.now();
      const tc6ApiCallsBeforeChange = allAPICalls.length;
      currentContext.value = 'TC6: New Version Date Filter Change';
      
      // Get current date range before changing
      const tc6CurrentRange = await getCurrentlySelectedDateRange(page);
      console.log(`📅 TC6 - Current range before filter change: "${{tc6CurrentRange}}"`);
      
      // Apply a different date filter on the new version page
      const tc6NewDateRange = await selectDifferentDateRange(page, tc6CurrentRange);
      console.log(`📅 TC6 - Changed to: "${{tc6NewDateRange}}"`);
      
      // Wait for API calls to settle after date change
      await waitForAPISettle(page);
      
      // Capture API calls made during TC6 date filter change
      const tc6ApiCalls = filterApiCallsRequestStartedOnOrAfter(
        allAPICalls.slice(tc6ApiCallsBeforeChange),
        tc6DateFilterStartMs - 500
      );
      
      // Validate toDate in TC6 API calls
      const tc6ToDateValidation: ToDateValidationResult = validateToDateInPayloads(tc6ApiCalls, yesterday);
      
      // Take screenshot after TC6 date filter change
      const tc6ScreenshotPath = path.join(screenshotsDir, `{slug}_tc6_new_version_after_filter_${{ts}}.png`);
      const tc6ScreenshotBase64 = await takeFullPageScreenshot(page, tc6ScreenshotPath);
      
      // Add TC6 report entry
      reportEntries.push({{
        step: 'TC6: New Version After Date Filter Applied',
        dateRange: tc6NewDateRange,
        apiCalls: tc6ApiCalls,
        screenshotBase64: tc6ScreenshotBase64,
        screenshotPath: tc6ScreenshotPath,
        timestamp: new Date().toISOString(),
        toDateValidation: tc6ToDateValidation
      }});
      
      // Verify the filter persisted on new version page
      const tc6FinalRange = await getCurrentlySelectedDateRange(page);
      console.log(`📅 TC6 - Final verification: Expected "${{tc6NewDateRange}}" | Current: "${{tc6FinalRange}}"`);
      console.log(tc6FinalRange === tc6NewDateRange ? '✅ TC6 VERIFICATION PASSED' : '⚠️ TC6 VERIFICATION WARNING: filter may have changed');
      
      console.log(`✅ TC6 completed - captured ${{tc6ApiCalls.length}} API calls`);
      
      // Update overall validation to include TC6 results
      if (!tc6ToDateValidation.overallPass) {{
        console.log(`⚠️ TC6 toDate validation failed: ${{tc6ToDateValidation.failedCalls.length}} API call(s) have wrong toDate`);
      }}
    }}'''
    
    # Replace the original step 7 with step 7 + TC5 + TC6
    new_step7_with_tc5_tc6 = original_step7 + tc5_tc6_steps
    
    # Update the content
    updated_content = content.replace(original_step7, new_step7_with_tc5_tc6)
    
    # Also need to update the final assertions to include TC6 validation
    # Find the assertion section and add TC6 validation
    assertion_pattern = r'(    // Hard assertions — both must pass\s*\n    expect\(tryNewVersionResult\.status[^}]+\}\);)'
    assertion_match = re.search(assertion_pattern, updated_content, re.MULTILINE | re.DOTALL)
    
    if assertion_match:
        original_assertions = assertion_match.group(1)
        
        # Add TC6 validation to assertions - but we need to check if TC6 was executed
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
        
        updated_content = updated_content.replace(original_assertions, updated_assertions)
    
    # Write the updated content back
    with open(file_path, 'w', encoding='utf-8') as f:
        f.write(updated_content)
    
    print(f"  ✅ Successfully updated {file_path}")
    return True

def main():
    """Main function to update all date-filter test files"""
    
    # Define the base directory for tests
    base_dir = "/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests"
    
    # Find all date-filter test files
    pattern = os.path.join(base_dir, "opsera-insights-*-date-filter.spec.ts")
    test_files = glob.glob(pattern)
    
    print(f"Found {len(test_files)} date-filter test files to update:")
    
    success_count = 0
    
    for test_file in sorted(test_files):
        if update_date_filter_test(test_file):
            success_count += 1
        print()  # Add spacing between files
    
    print(f"📊 Summary: {success_count}/{len(test_files)} files updated successfully")
    
    if success_count == len(test_files):
        print("🎉 All date-filter tests have been updated with TC5 and TC6 validations!")
    else:
        print("⚠️ Some files could not be updated. Please check the output above.")

if __name__ == "__main__":
    main()
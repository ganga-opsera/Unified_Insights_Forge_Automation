#!/usr/bin/env python3
"""Remove redundant TC4 reportEntries.push blocks (Try New Version is TC4 in HTML via tryNewVersionCard)."""
import re
from pathlib import Path

ROOT = Path("/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests")

PATTERN = re.compile(
    r"\n[ \t]*// Add TC4 report entry\n"
    r"[ \t]*reportEntries\.push\(\{\n"
    r"[ \t]*step: 'TC4: Try New Version Link & API Validation',\n"
    r"[ \t]*dateRange: 'N/A',\n"
    r"[ \t]*apiCalls: \[\], // API calls are captured within tryNewVersionLinkAndCheckApiErrors\n"
    r"[ \t]*screenshotBase64: undefined,\n"
    r"[ \t]*screenshotPath: undefined,\n"
    r"[ \t]*timestamp: new Date\(\)\.toISOString\(\),\n"
    r"[ \t]*tryNewVersionResult: tryNewVersionResult\n"
    r"[ \t]*\}\);\n",
    re.MULTILINE,
)


def main() -> None:
    changed = 0
    for path in sorted(ROOT.glob("opsera-insights-*-date-filter.spec.ts")):
        text = path.read_text(encoding="utf-8")
        new_text, n = PATTERN.subn("\n", text)
        if n:
            path.write_text(new_text, encoding="utf-8")
            changed += 1
            print(f"Removed TC4 push: {path.name} ({n}x)")
    print(f"Done. Updated {changed} files.")


if __name__ == "__main__":
    main()

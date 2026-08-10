#!/usr/bin/env python3
"""Normalize TC4/TC5/TC6 across all date-filter specs with Try New Version."""
import re
from pathlib import Path

TESTS = Path("/Users/ganga/Documents/Cursor/Insights_Playwright_Automation/tests")


def normalize_file(path: Path) -> list[str]:
    text = path.read_text(encoding="utf-8")
    if "tryNewVersionLinkAndCheckApiErrors" not in text:
        return []

    orig = text
    changes: list[str] = []

    # Step 7/8 → TC4 (comments + console)
    if re.search(r"Step [78]:.*Try.*new version", text, re.I):
        text = re.sub(
            r"// Step [78]: Try \"Try new version!\" link.*?\n",
            "    // TC4: Try New Version Link & API Validation\n",
            text,
        )
        text = re.sub(
            r"console\.log\('\\n?🆕 Step [78]: Checking for \"Try new version!\" link\.\.\.'\);",
            "console.log('🆕 TC4: Checking for \"Try new version!\" link...');",
            text,
        )
        text = re.sub(
            r'console\.log\("\\n🆕 Step [78]: Checking for \\"Try new version!\\" link\.\.\."\);',
            'console.log("🆕 TC4: Checking for \\"Try new version!\\" link...");',
            text,
        )
        changes.append("TC4 labels")

    # Report step names: no TC prefix (HTML generator adds TCn: once)
    replacements = [
        ("step: 'TC5: New Version Initial Dashboard Load'", "step: 'New Version Initial Dashboard Load'"),
        ("step: 'TC6: New Version After Date Filter Applied'", "step: 'New Version After Date Filter Applied'"),
        ("step: 'TC6: New Version After Date Filter Applied (Error)'", "step: 'New Version After Date Filter Applied (Error)'"),
    ]
    for old, new in replacements:
        if old in text:
            text = text.replace(old, new)
            changes.append(f"step name: {new}")

    # Remove redundant TC4 report push if re-introduced
    tc4_push = re.compile(
        r"\n[ \t]*// Add TC4 report entry\n"
        r"[ \t]*reportEntries\.push\(\{\n"
        r"[ \t]*step: 'TC4: Try New Version Link & API Validation',\n"
        r".*?\n[ \t]*\}\);\n",
        re.DOTALL,
    )
    if tc4_push.search(text):
        text = tc4_push.sub("\n", text)
        changes.append("removed TC4 reportEntries.push")

    # Clean messy yesterday blocks before TC6 validation
    text = re.sub(
        r"\n[ \t]*// Get yesterday date for toDate validation\n(?:[ \t]*\n)+[ \t]*const yesterday = getYesterday\(\);\n(?:[ \t]*\n)+",
        "\n      const yesterday = getYesterday();\n",
        text,
    )

    if text != orig:
        path.write_text(text, encoding="utf-8")
    return changes


def main() -> None:
    updated = 0
    for path in sorted(TESTS.glob("opsera-insights-*-date-filter.spec.ts")):
        ch = normalize_file(path)
        if ch:
            updated += 1
            print(f"✅ {path.name}: {', '.join(ch)}")
    print(f"\nDone. {updated} file(s) updated.")


if __name__ == "__main__":
    main()

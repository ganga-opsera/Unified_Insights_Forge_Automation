#!/bin/zsh
# Run this script once to push the project to GitHub.
# Usage:  zsh push-to-github.sh <YOUR_GITHUB_PAT>
# Get a PAT at: GitHub → Settings → Developer settings → Personal access tokens → Classic → repo scope

set -e

PAT="${1:-}"
ORG="Opsera-QA"
REPO="Unified_Insights_Forge_Automation"
REMOTE_URL="https://${ORG}:${PAT}@github.com/${ORG}/${REPO}.git"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

echo "==> Working directory: $SCRIPT_DIR"

# ── Init git if needed ──────────────────────────────────────────────────────
if [ ! -d ".git" ]; then
  echo "==> Initialising git repository..."
  git init
  git branch -M main
fi

# ── Set/update remote ──────────────────────────────────────────────────────
if git remote get-url origin &>/dev/null; then
  echo "==> Updating remote origin..."
  git remote set-url origin "$REMOTE_URL"
else
  echo "==> Adding remote origin..."
  git remote add origin "$REMOTE_URL"
fi

# ── Configure git identity if missing ─────────────────────────────────────
if ! git config user.email &>/dev/null; then
  git config user.email "ganga@opsera.us"
  git config user.name  "Gangeshwari"
fi

# ── Stage & commit ─────────────────────────────────────────────────────────
echo "==> Staging all files..."
git add .

if git diff --cached --quiet; then
  echo "==> Nothing new to commit – already up to date."
else
  echo "==> Committing..."
  git commit -m "Initial commit – Unified Insights Forge Automation"
fi

# ── Push ───────────────────────────────────────────────────────────────────
echo "==> Pushing to https://github.com/${ORG}/${REPO} ..."
git push -u origin main --force

echo ""
echo "✓ Done! View at: https://github.com/${ORG}/${REPO}"

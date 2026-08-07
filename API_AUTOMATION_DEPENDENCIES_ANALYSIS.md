# API Automation Folder Dependencies Analysis
**Repository:** Insights_API_Automation_Playwright  
**Date:** March 30, 2026

---

## 📊 Summary

**Are there dependencies between `api_automation/` and parent folder?**  
✅ **YES - There are CRITICAL dependencies**

---

## 🔗 Key Dependencies Found

### 1. **Shared Test Utilities** (CRITICAL)

**Files that depend on parent utilities:**
- `api_automation/setup-auth.spec.ts`
- `api_automation/utils/test-auth-helper.ts`

**Import from parent:**
```typescript
import { loginAndGotoNX01, clickUnifiedInsightsFromHomeScreen } from '../tests/utils/opsera-test-utils';
// OR
import { loginAndGotoNX01, clickUnifiedInsightsFromHomeScreen } from '../../tests/utils/opsera-test-utils';
```

**Parent file required:**
- `tests/utils/opsera-test-utils.ts` (or `.js`)

**Functions used:**
- `loginAndGotoNX01()` - Login and navigation function
- `clickUnifiedInsightsFromHomeScreen()` - UI interaction function

---

### 2. **Playwright Configuration** (CRITICAL)

**api_automation package.json scripts reference parent config:**
```json
{
  "setup:auth": "npx playwright test setup-auth.spec.ts --config=../playwright.config.ts --project=uat-chromium",
  "test:devex": "cd .. && cross-env HEADLESS=true npx playwright test api_automation/dashboards/devex-all-kpis-complete.spec.ts --project=uat-chromium"
}
```

**Dependencies:**
- `../playwright.config.ts` (parent Playwright config)
- Parent project configurations (uat-chromium, qa-chromium, etc.)
- Parent's `.env` file with environment variables

---

### 3. **Execution Context** (IMPORTANT)

**All test commands run from parent directory:**
```bash
cd .. && cross-env HEADLESS=true npx playwright test api_automation/dashboards/...
```

**Why:** Tests need to be run from parent to access:
- Parent playwright.config.ts
- Parent project definitions
- Parent environment variables
- Parent node_modules (shared dependencies)

---

### 4. **Package Dependencies** (SEPARATE BUT OVERLAPPING)

#### Parent `package.json`:
```json
{
  "dependencies": {
    "dotenv": "^17.2.3",
    "googleapis": "^133.0.0",
    "moment": "^2.30.1",
    "sharp": "^0.34.5"
  },
  "devDependencies": {
    "@playwright/test": "^1.42.1",
    "@types/node": "^20.11.24"
  }
}
```

#### api_automation `package.json`:
```json
{
  "dependencies": {
    "axios": "^1.6.0",
    "dotenv": "^16.3.0",
    "playwright": "^1.40.0"
  },
  "devDependencies": {
    "@playwright/test": "^1.40.0",
    "@types/node": "^20.10.0",
    "typescript": "^5.3.0"
  }
}
```

**Overlapping:**
- `@playwright/test` (different versions)
- `dotenv` (different versions)
- `@types/node` (different versions)

**Unique to api_automation:**
- `axios` - HTTP client
- `typescript` - TypeScript compiler

---

## 📁 Internal Structure of api_automation

### Self-Contained:
- ✅ `dashboards/` - 36+ test files
- ✅ `utils/` - 9 utility files (api-client, date-helper, etc.)
- ✅ `config/` - Configuration files
- ✅ `data/` - Test data
- ✅ `scripts/` - Setup/conversion scripts
- ✅ `playwright.config.ts` - Local config (not used by tests!)
- ✅ `package.json` - Dependency management

### External Dependencies:
- ❌ `../tests/utils/opsera-test-utils` - Login/UI utilities from parent
- ❌ `../playwright.config.ts` - Parent Playwright configuration
- ❌ `../.env` - Parent environment variables
- ❌ Parent project definitions (uat-chromium, qa-chromium, etc.)

---

## ⚠️ Impact of Removing api_automation Folder

### If you DELETE api_automation folder:

**✅ Parent folder will NOT break:**
- No parent files import from api_automation
- Parent tests are independent
- No references found in parent `.gitignore` or scripts

**❌ You will LOSE:**
- 36+ API automation test files
- API-specific utilities (api-client, response-validator, etc.)
- HAR file parsing and data conversion tools
- All API test data and configurations
- Bearer token capture automation
- Dashboard filter automation
- KPI validation framework

---

## 🔄 If You Want to Move api_automation Folder

### Option 1: Keep as Subfolder (Current State)
**Pros:**
- Reuses parent playwright config
- Shares authentication utilities
- Single repository

**Cons:**
- Must run from parent directory
- Confusing dual package.json setup
- Version conflicts between dependencies

### Option 2: Make Completely Independent
**Changes needed:**

1. **Copy shared utilities:**
   ```bash
   cp -r tests/utils/opsera-test-utils.ts api_automation/utils/
   ```

2. **Update imports in api_automation:**
   ```typescript
   // Change from:
   import { loginAndGotoNX01 } from '../../tests/utils/opsera-test-utils';
   
   // To:
   import { loginAndGotoNX01 } from '../utils/opsera-test-utils';
   ```

3. **Copy playwright config:**
   ```bash
   # Update api_automation/playwright.config.ts to include all projects
   ```

4. **Create standalone .env:**
   ```bash
   cp .env api_automation/.env.example
   ```

5. **Update package.json scripts:**
   ```json
   {
     "test:devex": "npx playwright test dashboards/devex-all-kpis-complete.spec.ts --project=uat-chromium"
   }
   ```

### Option 3: Separate Repository
**Steps:**
1. Create new repo for API automation
2. Copy entire api_automation folder
3. Copy required parent files:
   - `tests/utils/opsera-test-utils.ts`
   - Relevant sections from `playwright.config.ts`
   - `.env.example`
4. Update all imports and paths
5. Install dependencies independently

---

## 📝 Files That Connect api_automation to Parent

### In api_automation folder:

1. **setup-auth.spec.ts**
   ```typescript
   import { loginAndGotoNX01, clickUnifiedInsightsFromHomeScreen } 
     from '../tests/utils/opsera-test-utils';
   ```

2. **utils/test-auth-helper.ts**
   ```typescript
   import { loginAndGotoNX01, clickUnifiedInsightsFromHomeScreen } 
     from '../../tests/utils/opsera-test-utils';
   ```

3. **package.json** (all scripts reference parent):
   - Uses `--config=../playwright.config.ts`
   - Executes `cd ..` before running tests
   - References parent projects (uat-chromium, etc.)

### In parent folder:
**NONE** - No parent files import from api_automation ✅

---

## 🎯 Recommendation

### If you want to keep both:
✅ **Keep current structure** - It works, just needs clear documentation

### If you want to simplify:
⚠️ **Don't delete api_automation** - It's valuable API test automation

### If you want independence:
🔄 **Follow Option 2** - Copy shared utilities and update imports (2-3 hour task)

---

## 🔍 Quick Check Commands

### Find all parent references:
```bash
cd Insights_API_Automation_Playwright/api_automation
grep -r "\.\./\.\." . --include="*.ts" --include="*.js" | grep -v node_modules
```

### Find all api_automation references in parent:
```bash
cd Insights_API_Automation_Playwright
grep -r "api_automation" . --exclude-dir=api_automation --exclude-dir=node_modules
```

### Test if api_automation can run independently:
```bash
cd api_automation
npm install
npm test  # Will FAIL without parent dependencies
```

---

## ✅ Conclusion

**The `api_automation` folder has CRITICAL dependencies on the parent folder:**

1. ❗ **Login utilities** from `tests/utils/opsera-test-utils`
2. ❗ **Playwright configuration** from parent `playwright.config.ts`
3. ❗ **Environment variables** from parent `.env`
4. ❗ **Execution context** - must run from parent directory

**However:**
- Parent does NOT depend on api_automation
- api_automation can be made independent with moderate effort
- Moving it requires copying 3-4 files and updating ~10 import statements

---

**Report Generated:** March 30, 2026  
**Analysis Method:** Code inspection, import tracing, package.json analysis

# API Automation Configuration Files Explained
**Date:** March 30, 2026  
**Location:** `Insights_API_Automation_Playwright/api_automation/config/`

---

## 📁 File Overview

These 3 files work together to manage authentication and test configuration for API automation tests.

---

## 1. `test-credentials.ts` - Main Credential Manager 🔐

**Purpose:** Central credential management for all API tests

### What It Does:

#### A. **Provides Credentials** (3 sources in priority order)
```typescript
getTestCredentials() // Returns { email, password, token }
```

**Priority Order:**
1. **Environment Variables** (highest priority)
   - `TEST_EMAIL` or `EMAIL`
   - `TEST_PASSWORD` or `PASSWORD`
   - `TEST_AUTH_TOKEN`

2. **Hardcoded Defaults** (fallback)
   - Email: `manideep.m@opsera.us`
   - Password: `Testing@1234`

3. **Token from File** (if available)
   - Reads from `.auth-token` file
   - Supports both JSON format and plain text

#### B. **Token Management**
```typescript
getTokenFromFile()
```
- Reads authentication token from `.auth-token` file
- Supports 2 formats:
  - New: `{ "token": "Bearer xxx...", "cookies": [...] }`
  - Old: `Bearer xxx...` (plain text)

#### C. **Environment Configuration**
```typescript
getEnvironmentConfig(env)
```
- Loads environment-specific settings
- Reads from `environments.json` file

### When It's Used:
- Every API test that needs to authenticate
- Setup scripts that capture auth tokens
- Tests that need UAT/QA/PROD credentials

---

## 2. `credentials.json` - Encrypted Credentials Storage 🔒

**Purpose:** Store encrypted credentials for one specific user

### What It Contains:
```json
{
    "password": "34b507fdf614b9966766a5947bf2baee:195d54d093ec15aa49d2928a8907c989:f8566b4a7cbffede286920da",
    "email": "manideep.m@opsera.us"
}
```

### What This Is:
- **Email:** Plain text - `manideep.m@opsera.us`
- **Password:** **ENCRYPTED** using AES-256-CBC cipher
  - Format: `iv:encryptedData:authTag`
  - Decrypted using `crypto-helper.ts`

### How Encryption Works:
```
Original Password: "Testing@1234"
         ↓ (Encrypt with AES-256-CBC)
Encrypted: "34b507fdf614b9966766a5947bf2baee:195d54d093ec15aa49d2928a8907c989:f8566b4a7cbffede286920da"
         ↓ (Decrypt with crypto-helper.ts)
Used in Tests: "Testing@1234"
```

### Why It Exists:
- **Security:** Don't store plain text passwords in code
- **Git Safety:** Can commit encrypted passwords without exposing them
- **Fallback:** If environment variables aren't set, use this

### When It's Used:
- Currently **NOT directly used** by `test-credentials.ts`
- Likely used by other scripts or as a backup credential store
- May be manually referenced in specific tests

---

## 3. `defaults.ts` - Default Test Settings ⚙️

**Purpose:** Global default values for all API tests

### What It Contains:

#### A. **Default Date Range**
```typescript
export const DEFAULT_DATE_RANGE = 'last_180_days';
```

**What This Means:**
- When running dashboard API tests, if no date range is specified, use **last 180 days**
- Common date ranges: `last_7_days`, `last_30_days`, `last_90_days`, `last_180_days`
- Used to filter dashboard KPI data by time period

#### B. **Capture API Responses**
```typescript
export const DEFAULT_CAPTURE_RESPONSES = true;
```

**What This Means:**
- **true:** Save full API response data to test reports (for debugging)
- **false:** Don't capture responses (faster tests, smaller reports)

**Can be overridden by:**
- Environment variable: `CAPTURE_RESPONSES=true` or `false`

### When It's Used:
- Every API test that calls dashboard APIs
- Report generation (decides whether to include API responses)
- Date range calculations in `date-helper.ts`

---

## 🔄 How They Work Together

### Typical API Test Flow:

```typescript
// 1. Import credential manager
import { getTestCredentials } from '../config/test-credentials';
import { DEFAULT_DATE_RANGE, DEFAULT_CAPTURE_RESPONSES } from '../config/defaults';

// 2. Get credentials (checks env vars, then defaults, then file)
const credentials = getTestCredentials('uat');
// Returns: { email: 'manideep.m@opsera.us', password: 'Testing@1234', token: 'Bearer...' }

// 3. Use date range for API calls
const dateRange = process.env.DATE_RANGE || DEFAULT_DATE_RANGE;
// Uses: 'last_180_days'

// 4. Decide whether to capture responses
const captureResponses = process.env.CAPTURE_RESPONSES === 'true' || DEFAULT_CAPTURE_RESPONSES;
// Uses: true (will save API responses to reports)

// 5. Login with credentials
await apiClient.login(credentials.email, credentials.password);

// 6. Make API calls with date range
await apiClient.getDashboardKPIs(dashboardId, dateRange);

// 7. Save response if capture is enabled
if (captureResponses) {
  await saveResponseToReport(response);
}
```

---

## 🔍 Credential Priority System

### When You Run Tests:

**Scenario 1: Production/CI (Secure)**
```bash
export TEST_EMAIL="prod@opsera.io"
export TEST_PASSWORD="SecurePass123!"
npm run test:devex
```
**Result:** Uses environment variables ✅ (most secure)

**Scenario 2: Local Development (Quick)**
```bash
npm run test:devex
```
**Result:** Uses defaults (manideep.m@opsera.us / Testing@1234) ✅

**Scenario 3: With Auth Token**
```bash
export TEST_AUTH_TOKEN="Bearer eyJhbGci..."
npm run test:devex
```
**Result:** Uses token from env + email/password from defaults ✅

**Scenario 4: With .auth-token File**
```bash
# Create .auth-token file with token
echo "Bearer eyJhbGci..." > api_automation/.auth-token
npm run test:devex
```
**Result:** Reads token from file + email/password from defaults ✅

---

## 📊 Comparison Table

| File | Purpose | Contains | Used By | Security Level |
|------|---------|----------|---------|----------------|
| **test-credentials.ts** | Credential Manager | Logic + Defaults | All API tests | ⭐⭐⭐ Medium (has defaults) |
| **credentials.json** | Encrypted Backup | Encrypted password | Scripts (backup) | ⭐⭐⭐⭐ High (encrypted) |
| **defaults.ts** | Test Settings | Date range, capture flag | All API tests | ⭐⭐⭐⭐⭐ Safe (no secrets) |

---

## 🔐 Security Notes

### Best Practices:

1. **In Production/CI:**
   ```bash
   # Always use environment variables
   export TEST_EMAIL="secure@email.com"
   export TEST_PASSWORD="SecurePassword!"
   ```

2. **In Local Development:**
   ```bash
   # Create .env file (git-ignored)
   echo "TEST_EMAIL=your@email.com" > .env
   echo "TEST_PASSWORD=YourPassword" >> .env
   ```

3. **Never Commit:**
   - ❌ `.env` files with real passwords
   - ❌ `.auth-token` files with real tokens
   - ✅ Only commit `.env.example` and encrypted `credentials.json`

---

## 🎯 When to Use Each:

### Use `test-credentials.ts` when:
- ✅ Running API tests that need authentication
- ✅ You want automatic credential management
- ✅ You need environment-specific credentials

### Use `credentials.json` when:
- ✅ You need a backup credential store
- ✅ You want to commit credentials safely (encrypted)
- ✅ Manually referenced in specific scripts

### Use `defaults.ts` when:
- ✅ You need default date ranges for dashboard tests
- ✅ You want to control response capture globally
- ✅ Setting global test behavior

---

## 💡 Practical Examples

### Example 1: Run API Test with Custom Credentials
```bash
cd api_automation
TEST_EMAIL="custom@opsera.io" TEST_PASSWORD="CustomPass123" npm run test:devex
```

### Example 2: Run Test with Different Date Range
```bash
DATE_RANGE="last_30_days" npm run test:dora
```

### Example 3: Run Test Without Capturing Responses (Faster)
```bash
CAPTURE_RESPONSES=false npm run test:all
```

### Example 4: Use Encrypted Credentials
```javascript
// In a custom script
const creds = require('./config/credentials.json');
const { decryptPassword } = require('./utils/crypto-helper');

const email = creds.email;
const password = decryptPassword(creds.password);
// Use email and password for authentication
```

---

## 🔧 How to Update Credentials

### Update Encrypted Password in credentials.json:
```bash
# 1. Encrypt a new password
node -e "
const { encryptPassword } = require('./utils/crypto-helper');
console.log(encryptPassword('YourNewPassword'));
"

# 2. Update credentials.json with the output
# Replace the password field with the encrypted string
```

### Update Default Credentials in test-credentials.ts:
```typescript
// Edit lines 13-14
const DEFAULT_UAT_EMAIL = 'your-new-email@opsera.us';
const DEFAULT_UAT_PASSWORD = 'YourNewPassword';
```

---

## ✅ Summary

| File | What It Does |
|------|--------------|
| **test-credentials.ts** | **Main credential manager** - Gets email/password/token from env vars → defaults → file |
| **credentials.json** | **Encrypted backup** - Stores encrypted password + email (for manual use) |
| **defaults.ts** | **Test settings** - Default date range (180 days) + response capture (true) |

**Think of it like:**
- `test-credentials.ts` = **Smart credential selector** (checks multiple sources)
- `credentials.json` = **Safe password vault** (encrypted storage)
- `defaults.ts` = **Test preferences** (how tests should behave)

---

**Documentation Generated:** March 30, 2026  
**Purpose:** Explain API automation configuration files

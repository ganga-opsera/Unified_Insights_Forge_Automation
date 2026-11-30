export type VisualForgeEnvironment = 'test' | 'uat' | 'prod' | 'elevance' | 'honeywell' | 'adobe' | 'playground' | 'belcorp' | 'conduent';

export type VisualForgeEnvConfig = {
  environment: VisualForgeEnvironment;
  baseUrl: string;
  entryPath: string;
  email: string;
  password: string;
};

const ENVIRONMENT_URLS: Record<VisualForgeEnvironment, string> = {
  test:       'https://test.opsera.io/unifiedinsights',
  uat:        'https://portal.opsera-uat.opsera.io/unifiedinsights',
  prod:       'https://portal.opsera.io/unifiedinsights',
  elevance:   'https://portal.opsera.io/unifiedinsights',
  honeywell:  'https://portal.honeywell-sandbox.opsera.io/unifiedinsights',
  adobe:      'https://portal.opsera.io/unifiedinsights',
  playground: 'https://portal.opsera.io/unifiedinsights',
  belcorp:    'https://portal.opsera.io/unifiedinsights',
  conduent:   'https://portal.opsera.io/unifiedinsights',
};

function parseBaseUrl(fullUrl: string) {
  const url = new URL(fullUrl);
  return `${url.protocol}//${url.host}`;
}

function parseEntryPath(fullUrl: string) {
  const url = new URL(fullUrl);
  return url.pathname.replace(/\/$/, '') || '/';
}

function readCredential(envName: VisualForgeEnvironment, field: 'EMAIL' | 'PASSWORD') {
  const scopedKey = `VISUAL_FORGE_${envName.toUpperCase()}_${field}`;
  const sharedKey = field === 'EMAIL' ? 'VISUAL_FORGE_EMAIL' : 'VISUAL_FORGE_PASSWORD';
  const uatFallbackKey = field === 'EMAIL' ? 'VISUAL_FORGE_UAT_EMAIL' : 'VISUAL_FORGE_UAT_PASSWORD';

  return (
    process.env[scopedKey] ??
    process.env[sharedKey] ??
    (envName === 'test' ? process.env[uatFallbackKey] : undefined) ??
    ''
  );
}

export function resolveVisualForgeEnvironment(): VisualForgeEnvironment {
  const env = (process.env.VISUAL_FORGE_ENV ?? 'test').toLowerCase();

  if (env === 'prod')       return 'prod';
  if (env === 'elevance')   return 'elevance';
  if (env === 'honeywell')  return 'honeywell';
  if (env === 'adobe')      return 'adobe';
  if (env === 'uat')        return 'uat';
  if (env === 'playground') return 'playground';
  if (env === 'belcorp')    return 'belcorp';
  if (env === 'conduent')   return 'conduent';

  return 'test';
}

export function resolveVisualForgeEnvConfig(): VisualForgeEnvConfig {
  const environment = resolveVisualForgeEnvironment();
  const configuredUrl =
    process.env.VISUAL_FORGE_BASE_URL ??
    ENVIRONMENT_URLS[environment];

  return {
    environment,
    baseUrl: parseBaseUrl(configuredUrl),
    entryPath: parseEntryPath(configuredUrl),
    email: readCredential(environment, 'EMAIL'),
    password: readCredential(environment, 'PASSWORD')
  };
}

export function buildVisualForgeEntryUrl(config: VisualForgeEnvConfig = resolveVisualForgeEnvConfig()) {
  return `${config.entryPath}/`;
}

/**
 * Returns the portal root URL used for login.
 * Login now happens at the portal root (e.g. https://portal.opsera-uat.opsera.io/)
 * rather than directly at the /unifiedinsights path.
 */
export function buildPortalLoginUrl(config: VisualForgeEnvConfig = resolveVisualForgeEnvConfig()) {
  return '/';
}

// ---------------------------------------------------------------------------
// Multi-user support for parallel test execution
// ---------------------------------------------------------------------------

export type TestUser = {
  label: string;
  email: string;
  password: string;
};

/**
 * Returns all configured test users for the active environment.
 * Primary user  → VISUAL_FORGE_<ENV>_EMAIL   / VISUAL_FORGE_<ENV>_PASSWORD
 * Secondary user → VISUAL_FORGE_<ENV>_EMAIL_2 / VISUAL_FORGE_<ENV>_PASSWORD_2
 * (up to 5 users supported; stops at the first missing slot)
 * Each user gets its own independent test.describe so Playwright runs them in parallel.
 */
export function resolveAllTestUsers(): TestUser[] {
  const environment = resolveVisualForgeEnvironment();
  const envKey = environment.toUpperCase();

  function toLabel(email: string): string {
    return email.split('@')[0].replace(/\./g, '_');
  }

  const users: TestUser[] = [];

  // Primary user: delegate to resolveVisualForgeEnvConfig so all existing
  // fallbacks (including test→UAT fallback) are respected automatically.
  const primary = resolveVisualForgeEnvConfig();
  if (primary.email && primary.password) {
    users.push({ label: toLabel(primary.email), email: primary.email, password: primary.password });
  }

  // Additional users (_2, _3 … _5): read from env directly.
  for (let i = 2; i <= 5; i++) {
    const suffix = `_${i}`;
    const email =
      process.env[`VISUAL_FORGE_${envKey}_EMAIL${suffix}`] ??
      process.env[`VISUAL_FORGE_EMAIL${suffix}`] ??
      '';
    const password =
      process.env[`VISUAL_FORGE_${envKey}_PASSWORD${suffix}`] ??
      process.env[`VISUAL_FORGE_PASSWORD${suffix}`] ??
      '';
    if (!email || !password) break;
    users.push({ label: toLabel(email), email, password });
  }

  // Always return at least a placeholder so tests can skip themselves cleanly
  if (users.length === 0) {
    users.push({ label: 'default', email: '', password: '' });
  }

  return users;
}

/**
 * Picks exactly one test user for a given suite using round-robin.
 * Pass the suite's 0-based index so each test file gets a different user.
 * With 2 users configured:  index 0 → ganga, index 1 → manideep, index 2 → ganga, …
 * This ensures each test runs once (not once per user) while distributing load.
 */
export function resolveTestUser(suiteIndex: number): TestUser {
  const users = resolveAllTestUsers();
  return users[suiteIndex % users.length];
}

export function buildVisualForgeAppUrl(
  appPath: string,
  config: VisualForgeEnvConfig = resolveVisualForgeEnvConfig()
) {
  const normalizedPath = appPath.startsWith('/') ? appPath : `/${appPath}`;
  return `${config.entryPath}${normalizedPath}`;
}

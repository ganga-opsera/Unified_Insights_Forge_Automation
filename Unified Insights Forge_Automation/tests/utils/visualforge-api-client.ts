/**
 * API Client utility for headless API testing.
 *
 * Flow:
 *   1. Launch a headless browser and login via the existing sign-in flow.
 *   2. Intercept the first /api/v1/ request to capture the Bearer token.
 *   3. Close the browser — all subsequent calls are pure HTTP via APIRequestContext.
 *
 * Why browser for token?  Auth uses OIDC — there is no direct username+password
 * API endpoint.  The browser login is needed exactly once per role per test run.
 *
 * Usage in a test file:
 *   let client: ApiClient;
 *   test.beforeAll(async () => { client = await createApiClientForRole('site-admin'); });
 *   test.afterAll(async ()  => { await client.cleanup(); });
 *   test('...', async () => {
 *     const res = await client.get('/api/v1/admin/users/me');
 *     expect(res.status()).toBe(200);
 *   });
 */

import { chromium, request as playwrightRequest, type APIRequestContext, type APIResponse } from '@playwright/test';
import { resolveVisualForgeEnvConfig, resolveVisualForgeEnvironment, type VisualForgeEnvConfig } from './visualforge-env';
import { resolveRbacCredentials, type RbacRole } from './visualforge-rbac-credentials';
import { signInToVisualForge } from './visualforge-login-utils';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ApiClient = {
  /** Make a GET request. Path is relative to apiBaseUrl e.g. '/api/v1/admin/users/me' */
  get:     (path: string, options?: { params?: Record<string, string> }) => Promise<APIResponse>;
  /** Make a POST request with a JSON body. */
  post:    (path: string, body?: unknown) => Promise<APIResponse>;
  /** Make a PUT request with a JSON body. */
  put:     (path: string, body?: unknown) => Promise<APIResponse>;
  /** Make a PATCH request with a JSON body. */
  patch:   (path: string, body?: unknown) => Promise<APIResponse>;
  /** Make a DELETE request. */
  delete:  (path: string) => Promise<APIResponse>;
  /** The raw Playwright APIRequestContext (for advanced use). */
  context: APIRequestContext;
  /** The captured Bearer token (e.g. 'Bearer eyJ...'). */
  token:   string;
  /** The resolved API base URL (e.g. 'https://portal.opsera-uat.opsera.io'). */
  apiBaseUrl: string;
  /** Dispose the API context. Call in afterAll. */
  cleanup: () => Promise<void>;
};

// ---------------------------------------------------------------------------
// URL helpers
// ---------------------------------------------------------------------------

/**
 * Returns the API base URL for the current environment.
 *
 * The frontend entry URL includes a /unifiedinsights path, but the backend API
 * may be served either at the root or under the same path prefix.
 * Override via VISUAL_FORGE_API_BASE_URL env var if your deployment differs.
 *
 * Default: uses the same host as the frontend (strips /unifiedinsights suffix)
 * so /api/v1/* routes resolve correctly.
 */
function resolveApiBaseUrl(config: VisualForgeEnvConfig): string {
  const override = process.env.VISUAL_FORGE_API_BASE_URL?.trim();
  if (override) return override.replace(/\/$/, '');
  // API routes are served under the same entry path as the frontend.
  // e.g. https://portal.opsera.io/unifiedinsights/api/v1/...
  // config.baseUrl = 'https://portal.opsera.io'
  // config.entryPath = '/unifiedinsights'
  return config.baseUrl + config.entryPath;
}

// ---------------------------------------------------------------------------
// Token capture
// ---------------------------------------------------------------------------

const TOKEN_CAPTURE_TIMEOUT_MS = 15_000;
const TOKEN_CAPTURE_POLL_MS    = 300;

async function captureAuthToken(email: string, password: string, config: VisualForgeEnvConfig): Promise<string> {
  const browser = await chromium.launch({ headless: true });
  const ctx     = await browser.newContext({ ignoreHTTPSErrors: true });
  const page    = await ctx.newPage();

  let capturedToken = '';

  // Intercept any /api/v1/ or /api/ request made by the app after login.
  // request.headers() is synchronous and includes the Authorization header.
  page.on('request', (req) => {
    if (capturedToken) return;
    const url = req.url();
    if (!url.includes('/api/')) return;
    const auth = req.headers()['authorization'] ?? '';
    if (auth.startsWith('Bearer ')) {
      capturedToken = auth;
    }
  });

  try {
    const entryUrl = `${config.baseUrl}${config.entryPath}/`;
    await page.goto(entryUrl, { waitUntil: 'load', timeout: 60_000 });
    await page.waitForTimeout(2000);

    await page.getByRole('textbox', { name: 'Email Address' }).fill(email);
    await page.getByRole('button', { name: 'Next' }).click();
    await page.waitForTimeout(2000);

    const passwordInput = page.getByRole('textbox', { name: 'Password' });
    await passwordInput.waitFor({ state: 'visible', timeout: 30_000 });
    await passwordInput.fill(password);
    await page.getByRole('button', { name: 'Sign In' }).click();

    await page.waitForURL(/\/app\//, { timeout: 30_000 });
    await page.waitForTimeout(3000);
  } catch (err) {
    await browser.close();
    throw new Error(`Login failed for ${email}: ${String(err)}`);
  }

  // Poll until the token is captured or timeout
  const deadline = Date.now() + TOKEN_CAPTURE_TIMEOUT_MS;
  while (!capturedToken && Date.now() < deadline) {
    await page.waitForTimeout(TOKEN_CAPTURE_POLL_MS);
  }

  await browser.close();

  if (!capturedToken) {
    throw new Error(
      `Auth token capture timed out for ${email}. ` +
      'Check that the login succeeded and that /api/ requests carry an Authorization header.'
    );
  }

  return capturedToken;
}

// ---------------------------------------------------------------------------
// Client factory
// ---------------------------------------------------------------------------

/**
 * Creates a ready-to-use API client for the given RBAC role.
 * Resolves credentials from the active environment automatically.
 */
export async function createApiClientForRole(role: RbacRole): Promise<ApiClient> {
  const config = resolveVisualForgeEnvConfig();
  const creds  = resolveRbacCredentials(config.environment);
  const cred   = creds.find(c => c.role === role);

  if (!cred) {
    throw new Error(`No credentials configured for role "${role}" in environment "${config.environment}".`);
  }

  return createApiClientForCredentials(cred.email, cred.password);
}

/**
 * Creates a ready-to-use API client from explicit email + password.
 * Optionally accepts a config override for cross-environment tests (e.g. Elevance PROD).
 */
export async function createApiClientForCredentials(email: string, password: string, configOverride?: VisualForgeEnvConfig): Promise<ApiClient> {
  const config     = configOverride ?? resolveVisualForgeEnvConfig();
  const apiBaseUrl = resolveApiBaseUrl(config);
  const token      = await captureAuthToken(email, password, config);

  const apiContext = await playwrightRequest.newContext({
    baseURL: apiBaseUrl,
    extraHTTPHeaders: {
      Authorization: token,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    ignoreHTTPSErrors: true,
  });

  // Playwright resolves path starting with '/' against the origin, dropping
  // any sub-path in baseURL. Prefix every call with the full apiBaseUrl so the
  // /unifiedinsights prefix is always preserved.
  function url(path: string) {
    return apiBaseUrl + path;
  }

  const client: ApiClient = {
    context:    apiContext,
    token,
    apiBaseUrl,

    get: (path, opts) =>
      apiContext.get(url(path), {
        params: opts?.params,
      }),

    post: (path, body) =>
      apiContext.post(url(path), {
        data: body !== undefined ? JSON.stringify(body) : undefined,
      }),

    put: (path, body) =>
      apiContext.put(url(path), {
        data: body !== undefined ? JSON.stringify(body) : undefined,
      }),

    patch: (path, body) =>
      apiContext.patch(url(path), {
        data: body !== undefined ? JSON.stringify(body) : undefined,
      }),

    delete: (path) => apiContext.delete(url(path)),

    cleanup: () => apiContext.dispose(),
  };

  return client;
}

// ---------------------------------------------------------------------------
// Response helpers (shared across test files)
// ---------------------------------------------------------------------------

/** Assert a response is 2xx and return its parsed JSON body. */
export async function expectOkJson<T = unknown>(res: APIResponse, label: string): Promise<T> {
  const status = res.status();
  if (status < 200 || status >= 300) {
    const text = await res.text().catch(() => '');
    throw new Error(`[${label}] Expected 2xx but got HTTP ${status}: ${text.slice(0, 300)}`);
  }
  return res.json() as Promise<T>;
}

/** Assert a response status matches exactly. */
export function expectStatus(res: APIResponse, expected: number, label: string): void {
  const actual = res.status();
  if (actual !== expected) {
    throw new Error(`[${label}] Expected HTTP ${expected} but got ${actual}`);
  }
}

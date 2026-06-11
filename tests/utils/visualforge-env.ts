export type VisualForgeEnvironment = 'test' | 'uat' | 'prod';

export type VisualForgeEnvConfig = {
  environment: VisualForgeEnvironment;
  baseUrl: string;
  entryPath: string;
  email: string;
  password: string;
};

const ENVIRONMENT_URLS: Record<VisualForgeEnvironment, string> = {
  test: 'https://test.opsera.io/unifiedinsights',
  uat: 'https://portal.opsera-uat.opsera.io/unifiedinsights',
  prod: 'https://portal.opsera.io/unifiedinsights'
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

  if (env === 'prod') {
    return 'prod';
  }

  if (env === 'uat') {
    return 'uat';
  }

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

export function buildVisualForgeAppUrl(
  appPath: string,
  config: VisualForgeEnvConfig = resolveVisualForgeEnvConfig()
) {
  const normalizedPath = appPath.startsWith('/') ? appPath : `/${appPath}`;
  return `${config.entryPath}${normalizedPath}`;
}

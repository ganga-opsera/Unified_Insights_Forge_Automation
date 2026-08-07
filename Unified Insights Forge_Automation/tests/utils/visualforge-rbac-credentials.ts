import { resolveVisualForgeEnvironment, type VisualForgeEnvironment } from './visualforge-env';

export type RbacRole =
  | 'site-admin'
  | 'user'
  | 'security-manager'
  | 'auditor'
  | 'guest'
  | 'power-user';

export type RbacCredential = {
  role: RbacRole;
  label: string;
  email: string;
  password: string;
};

/**
 * Role metadata only — no secrets. Emails and passwords MUST come from .env
 * via VISUAL_FORGE_RBAC_{ENV}_{ROLE}_{EMAIL|PASSWORD} env vars.
 */
const RBAC_ROLE_DEFS: ReadonlyArray<{ role: RbacRole; label: string }> = [
  { role: 'site-admin',       label: 'Site Admin' },
  { role: 'user',             label: 'User' },
  { role: 'security-manager', label: 'Security Manager' },
  { role: 'auditor',          label: 'Auditor' },
  { role: 'guest',            label: 'Guest' },
  { role: 'power-user',       label: 'Power User' },
];

function envKey(role: RbacRole, field: 'EMAIL' | 'PASSWORD', environment: VisualForgeEnvironment) {
  const roleKey = role.toUpperCase().replace(/-/g, '_');
  return `VISUAL_FORGE_RBAC_${environment.toUpperCase()}_${roleKey}_${field}`;
}

function readRbacCredential(
  roleDef: { role: RbacRole; label: string },
  environment: VisualForgeEnvironment
): RbacCredential {
  const emailKey    = envKey(roleDef.role, 'EMAIL',    environment);
  const passwordKey = envKey(roleDef.role, 'PASSWORD', environment);

  // test → falls back to UAT env vars; playground → falls back to PROD
  const fallbackEnv: VisualForgeEnvironment | undefined =
    environment === 'test'       ? 'uat'  :
    environment === 'playground' ? 'prod' : undefined;
  const fbEmailKey  = fallbackEnv ? envKey(roleDef.role, 'EMAIL',    fallbackEnv) : undefined;
  const fbPwdKey    = fallbackEnv ? envKey(roleDef.role, 'PASSWORD', fallbackEnv) : undefined;

  const email    = process.env[emailKey]    ?? (fbEmailKey ? process.env[fbEmailKey] : undefined);
  const password = process.env[passwordKey] ?? (fbPwdKey   ? process.env[fbPwdKey]  : undefined);

  if (!email || !password) {
    throw new Error(
      `Missing RBAC credentials for ${roleDef.label} (${environment}). ` +
      `Set ${emailKey} and ${passwordKey} in your .env file.`
    );
  }

  return { role: roleDef.role, label: roleDef.label, email, password };
}

export function resolveRbacCredentials(environment = resolveVisualForgeEnvironment()): RbacCredential[] {
  const credentials = RBAC_ROLE_DEFS.map(def =>
    readRbacCredential(def, environment)
  );

  const roleFilter = process.env.VISUAL_FORGE_RBAC_ROLE?.trim().toLowerCase();

  if (!roleFilter) {
    return credentials;
  }

  return credentials.filter(credential => credential.role === roleFilter);
}

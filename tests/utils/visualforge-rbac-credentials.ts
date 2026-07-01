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

const RBAC_DEFAULTS: Record<VisualForgeEnvironment, RbacCredential[]> = {
  // test env shares RBAC accounts with UAT.
  // Credentials resolve as: VISUAL_FORGE_RBAC_TEST_* → VISUAL_FORGE_RBAC_UAT_* → hardcoded default.
  // Set VISUAL_FORGE_RBAC_UAT_* in .env to override both TEST and UAT in one place.
  test: [
    { role: 'site-admin',       label: 'Site Admin',       email: 'qaadmin_uat@opsera.us',          password: 'DevOpsAdmin@2026' },
    { role: 'user',             label: 'User',             email: 'qauser_uat@opsera.us',            password: 'DevOpsUser@2026' },
    { role: 'security-manager', label: 'Security Manager', email: 'qasecuritymanager_uat@opsera.us', password: 'DevOpsSecurity@2026' },
    { role: 'auditor',          label: 'Auditor',          email: 'qaauditor_uat@opsera.us',         password: 'DevOpsAuditor@2026' },
    { role: 'guest',            label: 'Guest',            email: 'qaguest_uat@opsera.us',           password: 'DevOpsGuest@2026' },
    { role: 'power-user',       label: 'Power User',       email: 'qapoweruser_uat@opsera.us',       password: 'DevOpsPower@2026' }
  ],
  uat: [
    {
      role: 'site-admin',
      label: 'Site Admin',
      email: 'qaadmin_uat@opsera.us',
      password: 'DevOpsAdmin@2026'
    },
    {
      role: 'user',
      label: 'User',
      email: 'qauser_uat@opsera.us',
      password: 'DevOpsUser@2026'
    },
    {
      role: 'security-manager',
      label: 'Security Manager',
      email: 'qasecuritymanager_uat@opsera.us',
      password: 'DevOpsSecurity@2026'
    },
    {
      role: 'auditor',
      label: 'Auditor',
      email: 'qaauditor_uat@opsera.us',
      password: 'DevOpsAuditor@2026'
    },
    {
      role: 'guest',
      label: 'Guest',
      email: 'qaguest_uat@opsera.us',
      password: 'DevOpsGuest@2026'
    },
    {
      role: 'power-user',
      label: 'Power User',
      email: 'qapoweruser_uat@opsera.us',
      password: 'DevOpsPower@2026'
    }
  ],
  prod: [
    {
      role: 'site-admin',
      label: 'Site Admin',
      email: 'qaadmin_prod@protonmail.com',
      password: 'Opser@Admin2025'
    },
    {
      role: 'user',
      label: 'User',
      email: 'qauser_prod@protonmail.com',
      password: 'Opser@User2025'
    },
    {
      role: 'security-manager',
      label: 'Security Manager',
      email: 'qasecuritymanager_prod@protonmail.com',
      password: 'Opser@SecurityManager2025'
    },
    {
      role: 'auditor',
      label: 'Auditor',
      email: 'qaauditor_prod@protonmail.com',
      password: 'Opser@Auditor2025'
    },
    {
      role: 'guest',
      label: 'Guest',
      email: 'qaguest_prod@protonmail.com',
      password: 'Opser@Guest2025'
    },
    {
      role: 'power-user',
      label: 'Power User',
      email: 'qapoweruser_prod@protonmail.com',
      password: 'Opser@PowerUser2025'
    }
  ]
};

function envKey(role: RbacRole, field: 'EMAIL' | 'PASSWORD', environment: VisualForgeEnvironment) {
  const roleKey = role.toUpperCase().replace(/-/g, '_');
  return `VISUAL_FORGE_RBAC_${environment.toUpperCase()}_${roleKey}_${field}`;
}

function readRbacCredential(
  defaults: RbacCredential,
  environment: VisualForgeEnvironment
): RbacCredential {
  // TEST shares accounts with UAT — look up TEST-specific overrides first,
  // then fall through to UAT overrides, then the hardcoded default.
  const emailKey     = envKey(defaults.role, 'EMAIL',    environment);
  const passwordKey  = envKey(defaults.role, 'PASSWORD', environment);
  const uatEmailKey  = environment === 'test' ? envKey(defaults.role, 'EMAIL',    'uat') : undefined;
  const uatPwdKey    = environment === 'test' ? envKey(defaults.role, 'PASSWORD', 'uat') : undefined;

  return {
    ...defaults,
    email:    process.env[emailKey]    ?? (uatEmailKey  ? process.env[uatEmailKey]  : undefined) ?? defaults.email,
    password: process.env[passwordKey] ?? (uatPwdKey    ? process.env[uatPwdKey]    : undefined) ?? defaults.password,
  };
}

export function resolveRbacCredentials(environment = resolveVisualForgeEnvironment()): RbacCredential[] {
  const credentials = RBAC_DEFAULTS[environment].map(credential =>
    readRbacCredential(credential, environment)
  );

  const roleFilter = process.env.VISUAL_FORGE_RBAC_ROLE?.trim().toLowerCase();

  if (!roleFilter) {
    return credentials;
  }

  return credentials.filter(credential => credential.role === roleFilter);
}

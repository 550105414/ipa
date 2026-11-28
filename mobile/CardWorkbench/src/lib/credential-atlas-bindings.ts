import type { CredentialBinding, CredentialSecret } from '../types/credential';

export const MAX_CREDENTIAL_BINDINGS = 16;
export const atlasKindLabels = { email: '邮箱', phone: '手机号', wechat: '微信', qq: 'QQ' } as const;
type Kind = CredentialBinding['kind'];
type IdentityFields = Pick<CredentialSecret, 'bindings' | 'email' | 'account'>;
type AtlasSource = IdentityFields & { id: string; platformName: string; nickname: string };
type AtlasApp = { platformName: string; accounts: { id: string; label: string }[] };
export type AtlasCard = { key: string; kind: Kind; value: string; apps: AtlasApp[] };

// Infer only international numbers or mainland mobile numbers, not arbitrary numeric member IDs.
function phoneNumber(value: string): string | null {
  const compact = value.replace(/[\s()（）-]/g, '').replace(/^00/, '+');
  if (/^(?:\+?86)?1[3-9]\d{9}$/.test(compact)) return '+86' + compact.slice(-11);
  return /^\+[1-9]\d{6,14}$/.test(compact) ? compact : null;
}

function canonical(kind: Kind, raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > 254 || Array.from(value).some((c) => c.charCodeAt(0) < 32)) return null;
  switch (kind) {
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value.toLowerCase() : null;
    case 'phone': return phoneNumber(value);
    case 'qq': return /^[1-9]\d{4,11}$/.test(value) ? value : null;
    case 'wechat': return value.length <= 64 && !/\s/.test(value) ? value : null;
    default: return null;
  }
}

export function isValidCredentialBinding(binding: CredentialBinding): boolean {
  return typeof binding?.value === 'string' && canonical(binding.kind, binding.value) !== null;
}

function uniqueBindings(raw: unknown[]): CredentialBinding[] {
  const seen = new Map<string, CredentialBinding>();
  for (const row of raw) {
    if (!row || typeof row !== 'object' || !('kind' in row) || !('value' in row)) continue;
    const { kind, value } = row;
    if (kind !== 'email' && kind !== 'phone' && kind !== 'qq' && kind !== 'wechat') continue;
    if (typeof value !== 'string') continue;
    const name = canonical(kind, value);
    if (name !== null) seen.set(kind + ':' + name, { kind, value: name });
  }
  return [...seen.values()];
}

export function normalizeCredentialBindings(raw: unknown): CredentialBinding[] {
  return Array.isArray(raw) ? uniqueBindings(raw).slice(0, MAX_CREDENTIAL_BINDINGS) : [];
}

export function getCredentialBindings(entry: IdentityFields): CredentialBinding[] {
  return uniqueBindings([
    { kind: 'email', value: entry.email },
    { kind: 'email', value: entry.account },
    { kind: 'phone', value: entry.account },
    ...normalizeCredentialBindings(entry.bindings),
  ]);
}

// Never put a full decrypted record (including password and notes) in a card.
export function buildCredentialAtlas(entries: readonly AtlasSource[]): AtlasCard[] {
  const index = new Map<string, { kind: Kind; value: string; apps: Map<string, AtlasApp> }>();
  for (const entry of entries) {
    for (const { kind, value } of getCredentialBindings(entry)) {
      const key = kind + ':' + value;
      const card = index.get(key) ?? { kind, value, apps: new Map<string, AtlasApp>() };
      index.set(key, card);
      const platformName = entry.platformName.trim();
      const appKey = platformName.toLowerCase();
      const app = card.apps.get(appKey) ?? { platformName, accounts: [] };
      card.apps.set(appKey, app);
      app.accounts.push({ id: entry.id, label: entry.account || entry.nickname || value });
    }
  }
  return Array.from(index, ([key, { kind, value, apps }]) => ({ key, kind, value, apps: [...apps.values()] }));
}

export function maskAtlasValue(value: string): string {
  const chars = Array.from(value);
  return chars.length < 4 ? '•••' : chars[0] + '•••' + chars[chars.length - 1];
}

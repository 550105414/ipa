import type { CredentialBinding } from '@/types/credential';

import { MAX_CREDENTIAL_BINDINGS, normalizeCredentialBindings } from './credential-atlas-bindings';

/** Never silently strip malformed identities from an authenticated vault. */
export function readBindingPayload(raw: unknown): CredentialBinding[] {
  if (raw === undefined) return [];
  const invalid = () => new Error('账号绑定字段无效；已停止操作，原记录未被覆盖。');
  if (!Array.isArray(raw) || raw.length > MAX_CREDENTIAL_BINDINGS) throw invalid();
  const normalized = normalizeCredentialBindings(raw);
  if (normalized.length !== raw.length) throw invalid();
  for (const [i, value] of raw.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).sort().join(',') !== 'kind,value'
      || value.kind !== normalized[i].kind || value.value !== normalized[i].value) throw invalid();
  }
  return normalized;
}

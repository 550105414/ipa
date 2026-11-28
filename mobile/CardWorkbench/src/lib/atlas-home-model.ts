import type { CredentialBinding, CredentialEntry } from '../types/credential';
import { getCredentialBindings } from './credential-atlas-bindings';

export type AtlasHomeRecord = {
  id: string;
  platformName: string;
  website: string;
  account: string;
  bindings: CredentialBinding[];
};

// Only the hostname is needed to match a bundled icon. Never send URL userinfo,
// share links, tokens, query parameters or fragments across the DOM bridge.
function hostname(raw: string): string {
  if (!raw.trim()) return '';
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? raw.trim() : 'https://' + raw.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.hostname : '';
  } catch { return ''; }
}

export function toAtlasHomeRecord(entry: Pick<CredentialEntry, 'id' | 'platformName' | 'account' | 'email' | 'nickname' | 'website' | 'bindings'>): AtlasHomeRecord {
  return { id: entry.id, platformName: entry.platformName, account: entry.account || entry.nickname || entry.email,
    website: hostname(entry.website), bindings: getCredentialBindings(entry) };
}

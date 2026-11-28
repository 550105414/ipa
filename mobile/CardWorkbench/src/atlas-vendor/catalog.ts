import services from './platforms.generated.json';

export interface AtlasPlatformPreset {
  name: string;
  domain: string;
  category: string;
  color: string;
  icon: string;
}

// All art is shipped with the app. Never send credential names or sites to a
// favicon service. Artwork only identifies the service, not a trusted URL.
export const platformCatalog: readonly AtlasPlatformPreset[] = services;
const normalizeName = (value: string) => value.trim().toLowerCase().replace(/\s+/g, '');
const byName = new Map(platformCatalog.map((p) => [normalizeName(p.name), p]));
const byDomain = new Map(platformCatalog.map((p) => [p.domain, p]));
const aliases: ReadonlyMap<string, string> = new Map([
  ['wechat', 'weixin.qq.com'], ['微信号', 'weixin.qq.com'], ['腾讯qq', 'qq.com'],
  ['apple', 'apple.com'], ['苹果', 'apple.com'], ['苹果账号', 'apple.com'],
  ['苹果id', 'apple.com'], ['github账号', 'github.com'], ['谷歌', 'google.com'],
  ['微软', 'microsoft.com'], ['b站', 'bilibili.com'], ['推特', 'x.com'],
]);

function hostname(value: string): string | null {
  const raw = value.trim();
  if (!raw || !raw.includes('.') || /[\s\\]/.test(raw)) return null;
  try {
    const url = new URL(raw.includes('://') ? raw : 'https://' + raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  } catch {
    return null;
  }
}

export function resolvePlatform(name: string, website = ''): AtlasPlatformPreset | null {
  const host = hostname(website || name);
  const key = normalizeName(name);
  // Exact domains handle independently branded services on the same domain;
  // never map an arbitrary subdomain or a URL merely containing "qq.com".
  return (host ? byDomain.get(host) : undefined) ?? byName.get(key) ?? byDomain.get(aliases.get(key) ?? '') ?? null;
}

import type { AtlasHomeRecord } from './atlas-home-model';
import type { AtlasTodoRow } from './atlas-todos';

type Binding = AtlasHomeRecord['bindings'][number];
export type IdentityNode = Binding & { key: string; apps: Set<string> };
export type SiteNode = { key: string; name: string; website: string; records: AtlasHomeRecord[]; identities: Set<string> };
export const identityKey = (b: Binding) => b.kind + ':' + b.value;
export function atlasIndex(records: readonly AtlasHomeRecord[], todos: readonly AtlasTodoRow[] = []) {
  const byIdentity = new Map<string, IdentityNode>();
  const bySite = new Map<string, SiteNode>();
  const siteTodos = new Map<string, AtlasTodoRow[]>();
  const todayTodos: AtlasTodoRow[] = [];
  for (const entry of records) {
    const name = entry.platformName.trim() || '未命名平台';
    const key = name.toLowerCase();
    const site = bySite.get(key) ?? { key, name, website: entry.website, records: [], identities: new Set<string>() };
    bySite.set(key, site);
    site.records.push(entry);
    for (const b of entry.bindings) {
      const id = identityKey(b);
      const node = byIdentity.get(id) ?? { ...b, key: id, apps: new Set<string>() };
      byIdentity.set(id, node);
      node.apps.add(key);
      site.identities.add(id);
    }
  }
  for (const todo of todos) {
    if (todo.period === 'overdue' || todo.period === 'today') todayTodos.push(todo);
    const key = todo.platformKey;
    if (!key || !todo.platformName) continue;
    if (!bySite.has(key)) {
      // A linked task does not assert that the user owns an account here.
      bySite.set(key, { key, name: todo.platformName, website: '', records: [], identities: new Set() });
    }
    const linked = siteTodos.get(key);
    if (linked) linked.push(todo); else siteTodos.set(key, [todo]);
  }
  return { identities: [...byIdentity.values()], sites: [...bySite.values()], bySite, siteTodos, todayTodos };
}

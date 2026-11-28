'use dom';

// Adapted from Account Atlas 2.5 index.html / styles.css (Ckxkx, GPL-3.0).
// The display tree is local and read-only. All account mutations go through native vault screens.
import { useEffect, useMemo, useRef, useState } from 'react';
import { platformCatalog, resolvePlatform } from '@/atlas-vendor/catalog';
import { atlasControlSvg } from '@/atlas-vendor/controls';
import legal from '@/atlas-vendor/legal.generated.json';
import type { AtlasHomeRecord } from '@/lib/atlas-home-model';
import type { AtlasTodoRow } from '@/lib/atlas-todos';
import { atlasIndex, type IdentityNode, type SiteNode } from '@/lib/atlas-home-ui';
import { atlasKindLabels, maskAtlasValue } from '@/lib/credential-atlas-bindings';
import './atlas-home.css';

type Props = {
  records: AtlasHomeRecord[];
  todos: AtlasTodoRow[];
  todoState: 'ready' | 'loading' | 'error';
  onEditTodo: (id: number) => Promise<void>;
  onCompleteTodo: (id: number) => Promise<void>;
  onAddTodo: (platform: string) => Promise<void>;
  onOpen: (id: string) => Promise<void>;
  onAdd: (platform: string) => Promise<void>;
  onSync: () => Promise<void>;
  dom?: import('expo/dom').DOMProps;
};
type Tab = 'wallet' | 'sites' | 'graph';
const titles: Record<Tab, string> = { wallet: '卡包', sites: '网站与 App', graph: '关系图' };
const lower = (s: string) => s.trim().toLowerCase();
const PAGE = 6;

function Glyph({ name }: { name: keyof typeof atlasControlSvg }) {
  // Only SVG literals extracted from the upstream toolbar are permitted here.
  return <span className="aa-glyph" aria-hidden dangerouslySetInnerHTML={{ __html: atlasControlSvg[name] }} />;
}
function PlatformIcon({ name, website = '' }: { name: string; website?: string }) {
  const preset = resolvePlatform(name, website);
  return preset ? <img className="aa-icon" alt="" src={preset.icon} /> :
    <span className="aa-icon fallback" aria-hidden>{Array.from(name)[0] || '·'}</span>;
}
const todoPeriod = { overdue: '逾期', today: '今天', future: '未来', undated: '未设日期' } as const;
const todoBatch = 4;
type TodoActions = {
  edit: (id: number) => void;
  complete: (id: number) => Promise<boolean>;
};
function TodoLine({ row, edit, complete, showPlatform }: TodoActions & { row: AtlasTodoRow; showPlatform: boolean }) {
  const claimed = useRef(false);
  const [pending, setPending] = useState(false);
  const mark = async () => {
    if (claimed.current) return;
    claimed.current = true;
    setPending(true);
    // On success the native provider removes this row. Keep it disarmed until
    // then, even if the bridge promise settles before new props arrive.
    if (!await complete(row.id)) { claimed.current = false; setPending(false); }
  };
  return <li className="aa-todo-row" aria-busy={pending}>
    <button className="aa-todo-check" disabled={pending} aria-label={'完成待办：' + row.title} onClick={() => void mark()}>
      <span aria-hidden>{pending ? '✓' : ''}</span>
    </button>
    <button className="aa-todo-edit" disabled={pending} aria-label={'编辑待办：' + row.title} onClick={() => edit(row.id)}>
      <b>{row.title}</b>
      <small><span data-period={row.period}>{todoPeriod[row.period]}</span>
        {row.period !== 'undated' && row.dueLabel ? ' · ' + row.dueLabel : ''}
        {showPlatform && row.platformName ? ' · ' + row.platformName : ''}
      </small>
    </button>
  </li>;
}
function TodoList({ rows, state, platform, add, edit, complete }: TodoActions & {
  rows: AtlasTodoRow[]; state: Props['todoState']; platform?: string; add: () => void;
}) {
  const [limit, setLimit] = useState(todoBatch);
  const heading = platform ? '关联待办' : '今日待办';
  const platformTooLong = Boolean(platform && platform.length > 120);
  return <section className="aa-todos" aria-label={heading}>
    <div className="aa-todo-head">
      <h2>{heading}{state === 'ready' && <small aria-label={rows.length + ' 项未完成'}>{rows.length}</small>}</h2>
      <button className="aa-pill" disabled={platformTooLong} aria-describedby={platformTooLong ? 'aa-platform-name-limit' : undefined}
        aria-label={platform ? '为' + platform + '添加待办' : '添加待办'} onClick={add}>＋ 待办</button>
    </div>
    {platformTooLong && <p className="aa-todo-hint" id="aa-platform-name-limit">此平台名称超过 120 个字符，请先缩短名称。</p>}
    {state !== 'ready' ? <p className="aa-todo-hint" role="status">{state === 'loading' ? '正在读取待办…' : '暂时无法读取待办，请到「计划」重试。'}</p>
      : !rows.length ? <p className="aa-todo-hint">{platform ? '这个平台还没有未完成的待办。' : '没有今日或逾期的待办。'}</p>
      : <><ul className="aa-todo-list">{rows.slice(0, limit).map(row =>
        <TodoLine key={row.id} row={row} showPlatform={!platform} edit={edit} complete={complete} />)}</ul>
        {rows.length > limit && <button className="aa-todo-more" onClick={() => setLimit(v => v + todoBatch)}>
          再显示 {Math.min(todoBatch, rows.length - limit)} 条待办</button>}</>}
  </section>;
}
function PageControls({ page, size, update, label }: { page: number; size: number; update: (p: number) => void; label: string }) {
  const count = Math.ceil(size / PAGE);
  if (count <= 1) return null;
  return <div className="aa-pages">
    <button aria-label={label + '上一页'} disabled={page === 0} onClick={() => update(page - 1)}>‹</button>
    <span>{page + 1} / {count}</span>
    <button aria-label={label + '下一页'} disabled={page + 1 >= count} onClick={() => update(page + 1)}>›</button>
  </div>;
}

function MapBoard({ identities, sites, present, onSite }: { identities: IdentityNode[]; sites: SiteNode[];
  present: (v: string) => string; onSite: (site: SiteNode) => void }) {
  const [left, pageLeft] = useState(0);
  const [right, pageRight] = useState(0);
  const [focus, setFocus] = useState('');
  const current = identities.find(n => n.key === focus);
  const related = current ? sites.filter(n => current.apps.has(n.key)) : sites.filter(n => n.identities.size > 0);
  const l = Math.max(0, Math.min(left, Math.ceil(identities.length / PAGE) - 1));
  const r = Math.max(0, Math.min(right, Math.ceil(related.length / PAGE) - 1));
  const ids = identities.slice(l * PAGE, (l + 1) * PAGE);
  const apps = related.slice(r * PAGE, (r + 1) * PAGE);
  if (!ids.length) return <p className="aa-empty">还没有绑定关系。在账号详情里添加邮箱、手机号或第三方登录身份后，连线会自动出现。</p>;
  const height = Math.max(ids.length, apps.length, 2) * 70;
  const y = (i: number, n: number) => height * (i + .5) / n;
  return <>
    <p className="aa-note">点左侧身份只看它的连接，点右侧 App 查看账号。</p>
    {current && <button className="aa-pill" onClick={() => { setFocus(''); pageRight(0); }}>取消筛选</button>}
    <div className="aa-map" style={{ height }}>
      <svg aria-hidden viewBox={'0 0 100 ' + height} preserveAspectRatio="none">
        {ids.flatMap((id, i) => apps.map((app, j) => {
          if (!id.apps.has(app.key)) return null;
          const y1 = y(i, ids.length), y2 = y(j, apps.length);
          return <path key={JSON.stringify([id.key, app.key])} className={current && current !== id ? 'muted' : ''}
            d={'M 35 ' + y1 + ' C 53 ' + y1 + ' 47 ' + y2 + ' 65 ' + y2} vectorEffect="non-scaling-stroke" />;
        }))}
      </svg>
      {ids.map((id, i) => <button key={id.key} className={'aa-node ident ' + (current === id ? 'on' : '')}
        style={{ top: y(i, ids.length) }} aria-pressed={current === id}
        onClick={() => { setFocus(current === id ? '' : id.key); pageRight(0); }}>
        <small>{atlasKindLabels[id.kind]}</small><span>{present(id.value)}</span>
      </button>)}
      {apps.map((app, i) => <button key={app.key} className="aa-node app" style={{ top: y(i, apps.length) }} onClick={() => onSite(app)}>
        <PlatformIcon name={app.name} website={app.website} /><span>{app.name}</span>
      </button>)}
    </div>
    <div className="aa-map-pages">
      <PageControls label="身份" page={l} size={identities.length} update={p => { pageLeft(p); setFocus(''); pageRight(0); }} />
      <PageControls label="平台" page={r} size={related.length} update={pageRight} />
    </div>
  </>;
}

export default function AtlasHomeDom({ records, todos, todoState, onEditTodo, onCompleteTodo, onAddTodo, onOpen, onAdd, onSync }: Props) {
  const model = useMemo(() => atlasIndex(records, todoState === 'ready' ? todos : []), [records, todos, todoState]);
  const [tab, setTab] = useState<Tab>('wallet');
  const [layer, setLayer] = useState<'search' | 'add' | null>(null);
  const [query, setQuery] = useState('');
  const [clear, setClear] = useState(false);
  const [selected, setSelected] = useState('');
  const [siteKey, setSiteKey] = useState('');
  const [error, setError] = useState('');
  const busy = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const deck = useRef<HTMLDivElement>(null);
  const active = model.identities.find(v => v.key === selected) ?? model.identities[0];
  const site = model.bySite.get(siteKey);
  const present = (s: string) => clear ? s : maskAtlasValue(s);
  const close = () => { setLayer(null); setQuery(''); };
  useEffect(() => {
    const hide = () => { if (document.visibilityState !== 'visible') { setClear(false); setQuery(''); setLayer(null); } };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  useEffect(() => {
    if (!layer) return;
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setLayer(null); setQuery(''); } };
    document.addEventListener('keydown', escape);
    searchInput.current?.focus();
    return () => document.removeEventListener('keydown', escape);
  }, [layer]);
  const act = async (action: () => Promise<void>, failure = '无法打开请求的页面，请重试。') => {
    if (busy.current) return false;
    busy.current = true; setClear(false); setError(''); close();
    try { await action(); return true; } catch { setError(failure); return false; } finally { busy.current = false; }
  };
  const todoActions: TodoActions = {
    edit: id => void act(() => onEditTodo(id)),
    complete: id => act(() => onCompleteTodo(id), '未能完成这条待办，请重试。'),
  };
  const selectSite = (s: SiteNode) => { setSiteKey(s.key); setTab('sites'); close(); };
  const search = lower(query);
  const found = records.filter(rec => !search || [rec.platformName, rec.account, rec.website, ...rec.bindings.map(b => b.value)]
    .some(v => lower(v).includes(search)));
  const presets = platformCatalog.filter(p => !search || lower(p.name + ' ' + p.domain).includes(search));
  const exactPreset = search && resolvePlatform(query);
  const visiblePresets = exactPreset && !presets.some(p => p.name === exactPreset.name) ? [exactPreset, ...presets] : presets;
  const row = (rec: AtlasHomeRecord) => <button className="aa-reel" key={rec.id} onClick={() => void act(() => onOpen(rec.id))}>
    <PlatformIcon name={rec.platformName} website={rec.website} />
    <span><b>{rec.platformName}</b><small>{rec.account ? present(rec.account) : rec.bindings[0] ? present(rec.bindings[0].value) : '查看账号详情'}</small></span>
    <span aria-hidden>›</span>
  </button>;
  const start = (mode: 'search' | 'add') => { setQuery(''); setLayer(mode); };
  const track = () => {
    const el = deck.current;
    if (!el || !el.children.length) return;
    const center = el.getBoundingClientRect().left + el.clientWidth / 2;
    let delta = Infinity, best = 0;
    Array.from(el.children).forEach((child, i) => {
      const box = child.getBoundingClientRect(), d = Math.abs(box.left + box.width / 2 - center);
      if (d < delta) { delta = d; best = i; }
    });
    setSelected(model.identities[best]?.key ?? '');
  };
  return <div className="aa-root">
    <div aria-hidden={layer ? true : undefined} inert={layer ? true : undefined} className="aa-screen">
      <header className="aa-top">
        <span>个人工作台 · 密码库</span><div className="aa-tools">
          <button aria-label={clear ? '隐藏账号' : '显示账号'} aria-pressed={clear} onClick={() => setClear(!clear)}><Glyph name="privacy" /></button>
          <button aria-label="搜索" onClick={() => start('search')}><Glyph name="search" /></button>
          <button aria-label="添加账号" onClick={() => start('add')}><Glyph name="add" /></button>
        </div>
      </header>
      <main className="aa-main" key={tab}>
        <h1>{tab === 'wallet' ? '账号' : titles[tab]}</h1>
        <p className="aa-summary">{model.identities.length} 个身份 · {model.sites.length} 个平台 · {records.length} 个账号</p>
        {error && <p role="alert">{error}</p>}
        {tab === 'wallet' && <>
          <TodoList key="today" rows={model.todayTodos} state={todoState} add={() => void act(() => onAddTodo(''))} {...todoActions} />
          {active ? <>
            <div className="aa-wallet" ref={deck} onScroll={track}>
              {model.identities.map((node,i) => <button className={'aa-wcard ' + node.kind} key={node.key} aria-pressed={active.key === node.key}
                onClick={e => { setSelected(node.key); e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'center' }); }}>
                {/* Port of app.js walletCard/CHIP and its capped, reversed platform stack. */}
                <span className="wc-top"><span className="wc-kind">
                  {node.kind === 'phone' ? <svg className="chip" viewBox="0 0 40 30" aria-hidden><rect x=".5" y=".5" width="39" height="29" rx="6" /><path d="M13 .5v9M27 .5v9M13 20.5v9M27 20.5v9M.5 10h12.5c2 0 2 10 0 10H.5M39.5 10H27c-2 0-2 10 0 10h12.5M13 15h14" /></svg> :
                    node.kind === 'email' ? <svg viewBox="0 0 24 24" aria-hidden><rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="m4 7.5 8 5.5 8-5.5"/></svg> :
                      <PlatformIcon name={node.kind === 'wechat' ? '微信' : 'QQ'} />}
                  {atlasKindLabels[node.kind]}</span><span className="wc-count"><b>{node.apps.size}</b><small>个网站与 App</small></span></span>
                <span className="wc-value"><span className="wc-v">{present(node.value)}</span></span>
                <span className="wc-foot"><span className="wc-note">身份卡 {i + 1} / {model.identities.length}</span>
                  <span className="stack" aria-hidden>
                    {node.apps.size > 4 && <span className="more">+{node.apps.size - 4}</span>}
                    {[...node.apps].slice(0,4).reverse().map(k => { const app = model.bySite.get(k)!; return <PlatformIcon key={k} name={app.name} website={app.website} />; })}
                  </span>
                </span>
              </button>)}
            </div>
            <div className="aa-block-head"><h2>关联的 App</h2><button className="aa-pill" onClick={() => start('add')}>＋ 添加</button></div>
            <div className="aa-grid">
              {[...active.apps].map(k => model.bySite.get(k)!).map(s => <button key={s.key} onClick={() => selectSite(s)}>
                <PlatformIcon name={s.name} website={s.website} /><span>{s.name}</span></button>)}
            </div>
          </> : <button className="aa-intro" onClick={() => start('add')}><Glyph name="wallet" /><b>从一个邮箱或手机号开始</b>
            <small>每张卡片记着它注册、绑定过的网站与 App</small><span>＋ 添加账号</span></button>}
          <div className="aa-block-head"><h2>最近更新</h2><button className="aa-link" onClick={() => { setTab('sites'); setSiteKey(''); }}>全部平台 ›</button></div>
          {records.length ? records.slice(0,5).map(row) : <p className="aa-empty">还没有保存的账号</p>}
        </>}
        {tab === 'sites' && <>
          {site ? <><div className="aa-block-head"><h2>{site.name}</h2><button className="aa-link" onClick={() => setSiteKey('')}>全部平台</button></div>
            <TodoList key={site.key} rows={model.siteTodos.get(site.key) ?? []} state={todoState} platform={site.name} add={() => void act(() => onAddTodo(site.name))} {...todoActions} />
            {site.records.length ? site.records.map(row) : <p className="aa-empty">这个平台还没有保存的账号。</p>}</> : model.sites.length ? model.sites.map(s => <button className="aa-reel" key={s.key} onClick={() => selectSite(s)}>
              <PlatformIcon name={s.name} website={s.website} /><span><b>{s.name}</b><small>{s.records.length} 个账号 · {s.identities.size} 个绑定身份{todoState === 'ready' && model.siteTodos.has(s.key) ? ' · ' + model.siteTodos.get(s.key)!.length + ' 项待办' : ''}</small></span><span aria-hidden>›</span>
            </button>) : <p className="aa-empty">还没有平台，点击右上角＋添加。</p>}
        </>}
        {tab === 'graph' && <MapBoard identities={model.identities} sites={model.sites} present={present} onSite={selectSite} />}
        <button className="aa-sync" onClick={() => void act(onSync)}>工作台加密同步 ›</button>
        <details className="aa-legal"><summary>开源与图标说明</summary>
          <p>本界面改编自 Ckxkx 的 Account Atlas 2.5，不是官方客户端。平台图标仅用于识别对应服务。</p>
          <p>工作台本版源码：github.com/550105414/ipa</p>
          <details><summary>作者声明与 GNU GPL v3 许可证</summary><pre>{legal['NOTICE.md']}{'\n'}{legal.LICENSE}</pre></details>
        </details>
      </main>
      <nav className="aa-tabs" aria-label="账号导航">{(Object.keys(titles) as Tab[]).map(t =>
        <button key={t} aria-current={t === tab ? 'page' : undefined} onClick={() => { setTab(t); setSiteKey(''); }}>
          <Glyph name={t} /><small>{titles[t]}</small></button>)}</nav>
    </div>
    {layer && <section role="dialog" aria-modal="true" aria-label={layer === 'add' ? '选择平台' : '搜索账号'} className="aa-dialog">
      <h2>{layer === 'add' ? '选择平台' : '搜索账号'}</h2>
      <div className="aa-spot"><Glyph name="search" /><input ref={searchInput} maxLength={layer === 'add' ? 120 : 254} aria-label={layer === 'add' ? '搜索预设平台' : '搜索账号'} autoCapitalize="none" autoComplete="off"
        placeholder={layer === 'add' ? '平台名称或域名' : '网站名、邮箱，或号码后四位'} value={query} onChange={e => setQuery(e.target.value)} />
        <button className="aa-link" onClick={close}>取消</button></div>
      {layer === 'search' ? found.length ? found.map(row) : <p className="aa-empty">没有匹配的账号</p> : <>
        <button className="aa-custom" onClick={() => void act(() => onAdd(query.trim()))}>＋ {query.trim() ? '添加自定义平台：' + query.trim() : '添加自定义平台'}</button>
        <div className="aa-grid">{visiblePresets.map(p => <button key={p.name} onClick={() => void act(() => onAdd(p.name))}>
          <img alt="" className="aa-icon" src={p.icon} /><span>{p.name}</span></button>)}</div>
      </>}
    </section>}
  </div>;
}

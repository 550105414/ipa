import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadTypeScript } from './helpers/load-typescript.mjs';

const jsonAsset = async (name) => JSON.parse(await readFile(new URL('../src/atlas-vendor/' + name, import.meta.url)));
const presets = await jsonAsset('platforms.generated.json');
const glyphs = await jsonAsset('controls.generated.json');
const legal = await jsonAsset('legal.generated.json');
const catalog = await loadTypeScript('src/atlas-vendor/catalog.ts', { './platforms.generated.json': { default: presets } });
const controls = await loadTypeScript('src/atlas-vendor/controls.ts', { './controls.generated.json': { default: glyphs } });
const binding = await loadTypeScript('src/lib/credential-atlas-bindings.ts');
const ui = await loadTypeScript('src/lib/atlas-home-ui.ts');
const { toAtlasHomeRecord } = await loadTypeScript('src/lib/atlas-home-model.ts', { './credential-atlas-bindings': binding });
const account = (id, platformName, login, email) => toAtlasHomeRecord({
  id, platformName, account: login, email, nickname: '', website: '',
  // The presentation projection must never read these fields.
  get password() { throw Error('read private password'); }, get notes() { throw Error('read private notes'); },
});
const records = [
  account('fake-1', 'GitHub', 'member-alpha', 'one@example.test'),
  account('fake-2', 'GitHub', 'member-beta', 'two@example.test'),
  account('fake-3', '微信', 'member-social', 'one@example.test'),
  account('legacy', 'Uncatalogued service', 'old-alias', ''),
];

// Render the real JSX functions with independent hook slots per component.
// The host DOM and native bridge are test doubles; the catalog, glyphs, grouping,
// handlers, filtering and masking code are the production modules.
async function mount(t, initial = {}) {
  const actions = [], state = new Map(), listeners = new Map(), disposals = [];
  let frame;
  const jsx = (type, props, key) => ({ type, props, key });
  const doc = { visibilityState: 'visible',
    addEventListener(type, fn) { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
  };
  const previousDocument = globalThis.document;
  globalThis.document = doc;
  t.after(() => { for (const fn of disposals) fn?.(); if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument; });
  const hooks = {
    useState(initial) {
      const cell = frame.slots[frame.cursor++] ??= { value: initial };
      return [cell.value, v => { cell.value = typeof v === 'function' ? v(cell.value) : v; }];
    },
    useMemo(fn) { return fn(); }, useRef(value) { return frame.slots[frame.cursor++] ??= { current: value }; },
    useEffect(fn, deps) {
      const cell = frame.slots[frame.cursor++] ??= {};
      if (!cell.deps || deps.some((v, i) => cell.deps[i] !== v)) {
        cell.dispose?.(); cell.deps = deps; cell.dispose = fn();
        if (cell.dispose) disposals.push(cell.dispose);
      }
    },
  };
  const { default: Page } = await loadTypeScript('src/components/atlas-home-dom.tsx', {
    react: hooks, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('fragment') },
    './atlas-home.css': {}, '@/lib/atlas-home-ui': ui, '@/lib/credential-atlas-bindings': binding,
    '@/atlas-vendor/controls': controls, '@/atlas-vendor/catalog': catalog,
    '@/atlas-vendor/legal.generated.json': { default: legal },
  });
  const callbacks = Object.fromEntries(['onOpen','onAdd','onSync','onEditTodo','onCompleteTodo','onAddTodo'].map(name => [name, async (...args) => { actions.push([name,...args]); }]));
  const props = { records, todos: [], todoState: 'ready', ...callbacks, ...initial };
  function expand(element, path) {
    if (Array.isArray(element)) return element.flatMap((el,i) => expand(el, path + ':' + (el?.key ?? i)));
    if (element === undefined || element === null || typeof element === 'boolean') return [];
    if (typeof element !== 'object') return [String(element)];
    if (typeof element.type === 'function') {
      const id = path + '.' + element.type.name, slots = state.get(id) ?? [];
      state.set(id, slots); const outer = frame; frame = { slots, cursor: 0 };
      const child = element.type(element.props); frame = outer;
      return expand(child, id);
    }
    const kids = expand(element.props.children, path + '.c');
    return typeof element.type === 'symbol' ? kids : [{ ...element, kids }];
  }
  const text = node => typeof node === 'string' ? node : node.kids.map(text).join('');
  function view() {
    const all = [];
    function visit(elem) { if (typeof elem !== 'string') { all.push(elem); elem.kids.forEach(visit); } }
    const content = expand(jsx(Page, props), 'root'); content.forEach(visit);
    return { all, text: content.map(text).join(''), visibleText: text };
  }
  const find = (test) => { const node = view().all.find(test); assert.ok(node, 'missing UI element'); return node; };
  const click = (pred) => find(n => n.type === 'button' && pred(n, text(n))).props.onClick({currentTarget:{scrollIntoView() {}}});
  return { view, find, click, actions, update(changes) { Object.assign(props, changes); }, hide() { doc.visibilityState = 'hidden'; listeners.get('visibilitychange')?.forEach(f => f()); } };
}

test('wallet uses six exact upstream glyphs, local service PNGs, and masks accounts again on background', async t => {
  const s = await mount(t);
  const visible = s.view();
  const icons = visible.all.flatMap(n => n.props.dangerouslySetInnerHTML ? [n.props.dangerouslySetInnerHTML.__html] : []);
  for (const svg of Object.values(glyphs)) assert.ok(icons.includes(svg), 'missing original toolbar/tab glyph');
  for (const name of ['GitHub','微信']) assert.ok(visible.all.some(n => n.type === 'img' && n.props.src === catalog.resolvePlatform(name).icon));
  assert.doesNotMatch(visible.text, /member-alpha|one@example/);
  s.click(n => n.props['aria-label'] === '显示账号');
  assert.match(s.view().text, /one@example.test/);
  s.hide();
  assert.doesNotMatch(s.view().text, /member-alpha|one@example/);
});

test('search can find unbound legacy accounts and opens only their original native record ID', async t => {
  const s = await mount(t);
  s.click(n => n.props['aria-label'] === '搜索');
  s.find(n => n.type === 'input').props.onChange({ target: { value: 'OLD-ALIAS' } });
  const dialog = s.find(n => n.props.role === 'dialog');
  assert.match(s.view().visibleText(dialog), /Uncatalogued service/);
  assert.doesNotMatch(s.view().visibleText(dialog), /member-alpha|GitHub/);
  // Scope the click to the result dialog (the background is inert).
  const row = dialog.kids.flat(Infinity).find(n => n.type === 'button' && n.props.className === 'aa-reel');
  assert.ok(row); row.props.onClick();
  assert.deepEqual(s.actions,[['onOpen','legacy']]);
});

test('map edges connect actual identities/apps and filter to selectable native account details', async t => {
  const s = await mount(t);
  s.click((_n, name) => name === '关系图');
  assert.equal(s.view().all.filter(n => n.type === 'path').length, 3);
  const second = s.view().all.filter(n => n.type === 'button' && n.props.className?.includes('aa-node ident'))[1];
  assert.ok(second); second.props.onClick();
  assert.deepEqual(s.view().all.filter(n => n.props.className === 'aa-node app').map(s.view().visibleText), ['GitHub']);
  s.click(n => n.props.className === 'aa-node app');
  const rows = s.view().all.filter(n => n.props.className === 'aa-reel');
  assert.equal(rows.length, 2); rows[1].props.onClick();
  assert.deepEqual(s.actions,[['onOpen','fake-2']]);
});

test('catalog choice passes the canonical local preset, or accepts a custom name; no URL lookup', async t => {
  const s = await mount(t);
  s.click(n => n.props['aria-label'] === '添加账号');
  assert.ok(s.view().all.filter(n => n.type === 'img').every(n => n.props.src.startsWith('data:image/png;base64,')));
  s.find(n => n.type === 'input').props.onChange({ target: { value: '苹果' } });
  s.click((_n, name) => name === 'Apple ID');
  await Promise.resolve();
  s.click(n => n.props['aria-label'] === '添加账号');
  s.find(n => n.type === 'input').props.onChange({ target: { value: '测试新平台' } });
  s.click(n => n.props.className === 'aa-custom');
  assert.deepEqual(s.actions,[['onAdd','Apple ID'],['onAdd','测试新平台']]);
  assert.equal(catalog.resolvePlatform('unrecognized','https://qq.com.example.test/'),null);
  assert.equal(catalog.resolvePlatform('QQ').domain,'qq.com');
});

const todo = (id, title, period, platformName = null, dueLabel = '') => ({
  id, title, period, platformName, platformKey: platformName?.trim().toLowerCase() ?? null, dueLabel,
});
const exampleTodos = [
  todo(41, '昨天寄合同', 'overdue', null, '11月27日'),
  todo(42, '今天审补丁', 'today', 'GitHub', '11月28日 21:00'),
  todo(43, '续年度订阅', 'future', 'GitHub', '12月1日'),
  todo(44, '清理仓库', 'undated', 'GitHub'),
  todo(45, '查另一平台', 'undated', '微信'),
  todo(46, '更新耳机保修', 'future', 'Apple ID', '12月8日'),
];
const byLabel = label => n => n.props['aria-label'] === label;
const sectionText = (s, name) => s.view().visibleText(s.find(n => n.type === 'section' && n.props['aria-label'] === name));
const nextTick = () => new Promise(resolve => setImmediate(resolve));

test('wallet agenda uses native view rows: late and today only, with independent edit, complete and unlinked new actions', async t => {
  const s = await mount(t, { todos: exampleTodos });
  const shown = sectionText(s, '今日待办');
  assert.match(shown, /昨天寄合同/); assert.match(shown, /今天审补丁/);
  assert.match(shown, /逾期/); assert.match(shown, /21:00/);
  assert.doesNotMatch(shown, /续年度订阅|清理仓库|查另一平台|更新耳机保修/);
  s.click(byLabel('编辑待办：昨天寄合同')); await nextTick();
  s.click(byLabel('完成待办：今天审补丁')); await nextTick();
  s.click(byLabel('添加待办')); await nextTick();
  assert.deepEqual(s.actions, [['onEditTodo',41],['onCompleteTodo',42],['onAddTodo','']]);
  s.update({ todos: exampleTodos.filter(r => r.id !== 42) });
  assert.doesNotMatch(sectionText(s, '今日待办'), /今天审补丁/);
});

test('platform detail shows all and only explicitly linked pending tasks; task-only platforms do not make accounts or graph edges', async t => {
  const s = await mount(t, { todos: exampleTodos });
  s.click((_n, name) => name === '网站与 App');
  s.click((n, name) => n.props.className === 'aa-reel' && name.startsWith('GitHub'));
  const shown = sectionText(s, '关联待办');
  assert.match(shown, /今天审补丁/); assert.match(shown, /续年度订阅/); assert.match(shown, /清理仓库/);
  assert.doesNotMatch(shown, /昨天寄合同|查另一平台|更新耳机保修/);
  s.click(byLabel('为GitHub添加待办')); await nextTick();
  s.click(byLabel('编辑待办：清理仓库')); await nextTick();
  assert.deepEqual(s.actions, [['onAddTodo','GitHub'],['onEditTodo',44]]);
  s.click((_n, name) => name === '全部平台');
  s.click((n, name) => n.props.className === 'aa-reel' && name.startsWith('Apple ID0 个账号'));
  assert.match(sectionText(s, '关联待办'), /更新耳机保修/);
  assert.equal(s.view().all.filter(n => n.props.className === 'aa-reel').length, 0);
  s.click((_n, name) => name === '关系图');
  assert.equal(s.view().all.filter(n => n.type === 'path').length, 3);
  assert.ok(!s.view().all.filter(n => n.props.className === 'aa-node app').some(n => s.view().visibleText(n).includes('Apple ID')));
});

test('task buttons suppress double completion including a stale click before the native rows refresh, and recover after failure', async t => {
  let calls = 0, reject, resolve;
  const onCompleteTodo = () => { calls++; return new Promise((ok, fail) => { resolve = ok; reject = fail; }); };
  const s = await mount(t, { todos: exampleTodos, onCompleteTodo });
  const first = s.find(byLabel('完成待办：昨天寄合同'));
  first.props.onClick(); first.props.onClick();
  assert.equal(calls,1); assert.equal(s.find(byLabel('完成待办：昨天寄合同')).props.disabled, true);
  reject(Error('synthetic internal detail')); await nextTick();
  assert.equal(s.find(byLabel('完成待办：昨天寄合同')).props.disabled, false);
  assert.match(s.view().text, /未能完成/); assert.doesNotMatch(s.view().text, /synthetic internal detail/);
  s.click(byLabel('完成待办：昨天寄合同')); resolve(); await nextTick();
  first.props.onClick(); assert.equal(calls,2);
});

test('legacy overlength platform remains readable but explains why a new task link cannot be saved', async t => {
  const name = '长'.repeat(121);
  const s = await mount(t, { records:[account('legacy-long',name,'user','')] });
  s.click((_n, label) => label === '网站与 App');
  s.click(n => n.props.className === 'aa-reel');
  const add = s.find(byLabel('为' + name + '添加待办'));
  assert.equal(add.props.disabled, true);
  assert.match(s.view().visibleText(s.find(n => n.props.id === add.props['aria-describedby'])), /超过 120 个字符/);
});

test('agenda paginates and never labels unavailable or stale data as a successful empty list', async t => {
  const todos = Array.from({length:10},(_,i) => todo(i+1, '事项-' + i, 'today'));
  const s = await mount(t, { todos });
  assert.doesNotMatch(sectionText(s, '今日待办'), /事项-4/);
  s.click((_n,name) => name === '再显示 4 条待办');
  assert.match(sectionText(s, '今日待办'), /事项-7/);
  s.update({ todoState: 'loading' });
  assert.match(sectionText(s,'今日待办'), /正在读取/); assert.doesNotMatch(sectionText(s,'今日待办'), /事项|没有今日/);
  s.update({ todoState: 'error' });
  assert.match(sectionText(s,'今日待办'), /无法读取/); assert.doesNotMatch(sectionText(s,'今日待办'), /事项|没有今日/);
  s.update({ todoState:'ready', todos: [] });
  assert.match(sectionText(s,'今日待办'), /没有今日或逾期/);
});

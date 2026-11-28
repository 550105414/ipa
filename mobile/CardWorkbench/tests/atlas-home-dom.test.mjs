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
async function mount(t) {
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
  const callbacks = Object.fromEntries(['onOpen','onAdd','onSync'].map(name => [name, async (...args) => { actions.push([name,...args]); }]));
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
    const content = expand(jsx(Page, { records,...callbacks }), 'root'); content.forEach(visit);
    return { all, text: content.map(text).join(''), visibleText: text };
  }
  const find = (test) => { const node = view().all.find(test); assert.ok(node, 'missing UI element'); return node; };
  const click = (pred) => find(n => n.type === 'button' && pred(n, text(n))).props.onClick({currentTarget:{scrollIntoView() {}}});
  return { view, find, click, actions, hide() { doc.visibilityState = 'hidden'; listeners.get('visibilitychange')?.forEach(f => f()); } };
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

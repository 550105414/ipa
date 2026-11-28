import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

const atlas = await loadTypeScript('src/lib/credential-atlas-bindings.ts');
const rows = [
  { id: 'id-1', platformName: 'First App', email: 'fixture@example.test', account: 'private-user', nickname: '' },
  { id: 'id-2', platformName: 'Second App', account: 'synthetic-login', email: '', nickname: '', bindings: [{ kind: 'wechat', value: 'fixture-wechat' }] },
  { id: 'id-3', platformName: 'Second App', account: 'other-login', email: '', nickname: '', bindings: [{ kind: 'wechat', value: 'fixture-wechat' }] },
];

async function panel(records = rows) {
  const slots = [], opens = [];
  let cursor = 0, stateChange, cleanup;
  const make = (type, props) => ({ type, ...props });
  const { CredentialAtlasPanel } = await loadTypeScript('src/components/credential-atlas-panel.tsx', {
    react: {
      useState(initial) {
        const index = cursor++;
        const slot = slots[index] ??= { value: initial };
        return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
      },
      useEffect(fn, deps) { assert.deepEqual(deps, []); cleanup ??= fn(); },
    },
    'react/jsx-runtime': { jsx: make, jsxs: make },
    'react-native': { StyleSheet: { create: (v) => v }, View: 'View', Pressable: 'Pressable', Text: 'Text', ScrollView: 'ScrollView',
      AppState: { addEventListener(name, listener) {
        assert.equal(name, 'change'); stateChange = listener;
        return { remove: () => { stateChange = null; } };
      } } },
    '@/lib/credential-atlas-bindings': atlas, '@/components/symbol-icon': { SymbolIcon: 'Icon' }, '@/theme/colors': { colors: {} },
  });
  const cards = atlas.buildCredentialAtlas(records);
  function render() {
    cursor = 0;
    const all = [], text = [];
    function visit(node) {
      if (Array.isArray(node)) node.forEach(visit);
      else if (node && typeof node === 'object') { all.push(node); visit(node.children); }
      else if (typeof node === 'string' || typeof node === 'number') text.push(String(node));
    }
    visit(CredentialAtlasPanel({ cards, onOpenEntry: (...args) => opens.push(args) }));
    return { all, visible: text.join(' '), labels: all.map((n) => n.accessibilityLabel).filter(Boolean).join(' ') };
  }
  return { render, opens, appState: (v) => stateChange(v), unmount: () => { cleanup(); assert.equal(stateChange, null); } };
}

test('identities and account names are masked in text and screen-reader labels by default', async () => {
  const screen = await panel();
  const { all, visible, labels } = screen.render();
  assert.equal(all.find((n) => n.accessibilityRole === 'switch').accessibilityState.checked, false);
  for (const surface of [visible, labels]) {
    assert.match(surface, /f•••t/);
    assert.match(surface, /p•••r/);
    assert.doesNotMatch(surface, /fixture@example|private-user|fixture-wechat/);
  }
  screen.unmount();
});

test('selecting a card switches the app and opens distinct accounts using only their ID', async () => {
  const screen = await panel();
  const card = (view) => view.all.find((n) => n.accessibilityLabel?.includes('张，微信'));
  const first = screen.render();
  assert.match(first.visible, /First App/);
  card(first).onPress();
  const selected = screen.render();
  assert.equal(card(selected).accessibilityState.selected, true);
  assert.match(selected.visible, /Second App/);
  assert.doesNotMatch(selected.visible, /First App/);
  const accounts = selected.all.filter((n) => n.accessibilityLabel?.includes('查看详情'));
  assert.equal(accounts.length, 2);
  for (const account of accounts) account.onPress();
  assert.deepEqual(screen.opens, [['id-2'], ['id-3']]);
});

test('backgrounding clears an explicit reveal and returning does not reveal again', async () => {
  const screen = await panel();
  screen.render().all.find((n) => n.accessibilityRole === 'switch').onPress();
  for (const key of ['visible', 'labels']) assert.match(screen.render()[key], /private-user/);
  screen.appState('background');
  screen.appState('active');
  for (const key of ['visible', 'labels']) assert.doesNotMatch(screen.render()[key], /private-user|fixture@example/);
  screen.unmount();
});

test('an account without identifiable bindings renders the empty state and no detail buttons', async () => {
  const screen = await panel([{ id: 'plain', platformName: 'Plain', email: '', nickname: '', account: 'unbound-handle' }]);
  const { all, visible } = screen.render();
  assert.match(visible, /还没有身份卡/);
  assert.doesNotMatch(visible, /unbound-handle/);
  assert.equal(all.some((n) => n.onPress), false);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

// Exercise the form's actual edit/save handlers using only synthetic records.
// JSX children and state updates do not require a native UI in this test.
async function form(entry) {
  const slots = [], effects = [], saves = [];
  let cursor = 0;
  const element = (type, props) => ({ type, ...props });
  const atlas = await loadTypeScript('src/lib/credential-atlas-bindings.ts');
  const { CredentialForm } = await loadTypeScript('src/components/credential-form.tsx', {
    react: {
      useRef(value) { return slots[cursor++] ??= { current: value }; },
      useState(value) {
        const i = cursor++, box = slots[i] ??= { value };
        return [box.value, (next) => { box.value = typeof next === 'function' ? next(box.value) : next; }];
      },
      useEffect(effect) { effects.push(effect); },
    },
    'react/jsx-runtime': { jsx: element, jsxs: element },
    'react-native': { StyleSheet: { create: (s) => s }, Pressable: 'Pressable', Text: 'Text', View: 'View', TextInput: 'TextInput', ScrollView: 'ScrollView', Switch: 'Switch' },
    'expo-clipboard': {}, 'expo-router': { useRouter: () => ({ replace() {} }) },
    'expo-sqlite': { useSQLiteContext: () => ({}) }, '@/components/symbol-icon': { SymbolIcon: 'Icon' },
    '@/lib/credential-vault': {
      getCredential: async () => entry, getCredentialCategories: async () => [],
      saveCredential: async (_, value) => { saves.push(value); return 'fake-id'; },
    },
    '@/lib/credential-atlas-bindings': atlas,
    '@/theme/colors': { colors: {}, layout: { horizontalPadding: 16 } },
  });
  const render = () => { cursor = 0; return CredentialForm({ credentialId: entry?.id }); };
  render();
  effects[0]();
  await new Promise((resolve) => setImmediate(resolve));
  function nodes(node, out) {
    if (Array.isArray(node)) for (const child of node) nodes(child, out);
    else if (node && typeof node === 'object') { out.push(node); nodes(node.children, out); }
    return out;
  }
  return {
    saves,
    find(predicate) { const el = nodes(render(), []).find(predicate); assert.ok(el, 'expected form control'); return el; },
    save() { this.find((el) => el.type === 'Pressable' && el.children?.children === '安全保存').onPress(); },
  };
}

test('editing an old credential preserves its secret and does not invent explicit bindings', async () => {
  const credential = { id: 'old', platformName: 'Demo', categoryId: 'work', icon: 'key.fill', account: 'synthetic',
    password: 'fixture-only', email: 'demo@example.test', nickname: '', website: '', tags: [], notes: 'keep me' };
  const screen = await form(credential);
  screen.save();
  const value = screen.saves[0];
  assert.equal(value.id, 'old');
  assert.equal(value.secret.password, credential.password);
  assert.equal(value.secret.email, credential.email);
  assert.equal(value.secret.notes, credential.notes);
  assert.equal(Object.hasOwn(value.secret, 'bindings'), false);
});

test('new relationship-only credential validates the unfinished draft and saves no password', async () => {
  const screen = await form(null);
  screen.find((el) => el.label === '平台名称').onChangeText('Synthetic Platform');
  screen.save();
  assert.equal(screen.saves.length, 0);
  screen.find((el) => el.type === 'Pressable' && el.children?.children === '＋ 添加绑定身份').onPress();
  screen.save();
  assert.equal(screen.saves.length, 0);
  screen.find((el) => el.type === 'Pressable' && el.children?.children === '微信').onPress();
  screen.find((el) => el.accessibilityLabel?.includes('个绑定身份：微信')).onChangeText('test_wechat');
  screen.save();
  assert.deepEqual(screen.saves[0].secret.bindings, [{ kind: 'wechat', value: 'test_wechat' }]);
  assert.equal(screen.saves[0].secret.password, '');
  assert.equal(screen.saves[0].secret.account, '');
});

test('duplicate draft blocks saving; removing just that row and updating another preserves the password', async () => {
  const credential = { id: 'edit', platformName: 'Demo', categoryId: 'work', icon: 'key.fill',
    account: 'fake-user', password: 'existing-fixture-only', email: '', nickname: '', website: '', tags: [], notes: '',
    bindings: [{ kind: 'email', value: 'a@example.test' }, { kind: 'qq', value: '12345678' }] };
  const screen = await form(credential);
  screen.find((el) => el.type === 'Pressable' && el.children?.children === '＋ 添加绑定身份').onPress();
  screen.find((el) => el.accessibilityLabel === '第 3 个绑定身份：邮箱').onChangeText('A@example.test');
  screen.save();
  assert.equal(screen.saves.length, 0);
  screen.find((el) => el.accessibilityLabel === '移除第 3 个绑定身份').onPress();
  screen.find((el) => el.accessibilityLabel === '第 2 个绑定身份：QQ').onChangeText('87654321');
  screen.save();
  assert.deepEqual(screen.saves[0].secret.bindings, [
    { kind: 'email', value: 'a@example.test' }, { kind: 'qq', value: '87654321' },
  ]);
  assert.equal(screen.saves[0].secret.password, credential.password);
});

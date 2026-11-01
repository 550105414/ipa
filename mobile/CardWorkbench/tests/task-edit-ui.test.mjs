import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTypeScript } from './helpers/load-typescript.mjs';

const jsx = (type, props) => ({ type, props });
const text = (node) => Array.isArray(node) ? node.map(text).join(' ')
  : typeof node === 'string' || typeof node === 'number' ? String(node) : text(node?.props?.children ?? []);
function findAll(node, predicate) {
  if (!node || typeof node !== 'object') return [];
  const children = Array.isArray(node) ? node : [node.props?.children];
  return [...(predicate(node) ? [node] : []), ...children.flatMap((child) => findAll(child, predicate))];
}
const control = (tree, label) => findAll(tree, (node) => node.props?.accessibilityLabel === label)[0];
const button = (tree, label) => findAll(tree, (node) => node.type === 'Pressable' && text(node).trim() === label)[0];
const native = Object.fromEntries(['Pressable', 'Text', 'View', 'ScrollView', 'TextInput', 'Switch', 'KeyboardAvoidingView'].map((name) => [name, name]));
const theme = { colors: new Proxy({}, { get: () => '#000000' }), layout: { horizontalPadding: 16 } };
const task = (patch = {}) => ({ id: 7, title: '原来的待办', notes: '原备注', categoryId: 'inbox', categoryName: '收集箱',
  categoryColor: '#3B78B9', categoryTint: '#EDF4FF', categoryIcon: 'tray', label: null, isStarred: true,
  dueAt: '2099-11-07T12:00:27+08:00', repeatRule: 'monthly', completedAt: null,
  createdAt: '2026-10-01', updatedAt: '2026-11-01', ...patch });
const categories = [{ id: 'inbox', name: '收集箱', color: '#000', tint: '#fff', icon: 'tray' },
  { id: 'work', name: '工作', color: '#123', tint: '#abc', icon: 'building.2' }];
const flush = () => new Promise((resolve) => setImmediate(resolve));

async function editor(patch = {}) {
  const state = { params: { task: '7' }, tasks: [task()], categories, isLoading: false, errorMessage: null,
    updates: [], adds: [], alerts: [], backs: 0, replacements: [], canGoBack: true, permissionCalls: 0, ...patch };
  const slots = [];
  const effects = [];
  let cursor = 0, dirty = false;
  const same = (a, b) => a?.length === b?.length && a.every((value, index) => Object.is(value, b[index]));
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[index].value, (value) => {
        const next = typeof value === 'function' ? value(slots[index].value) : value;
        if (!Object.is(next, slots[index].value)) dirty = true;
        slots[index].value = next;
      }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useMemo(factory, deps) {
      const index = cursor++;
      if (!slots[index] || !same(slots[index].deps, deps)) slots[index] = { value: factory(), deps };
      return slots[index].value;
    },
    useEffect(callback, deps) {
      const index = cursor++;
      if (!slots[index] || !same(slots[index].deps, deps)) effects.push(callback);
      slots[index] = { deps };
    },
  };
  const date = await loadTypeScript('src/lib/date.ts');
  const { default: Screen } = await loadTypeScript('src/app/add-task.tsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    '@expo/ui/datetimepicker': { DateTimePicker: 'DateTimePicker' },
    'expo-router': { useRouter: () => ({ back: () => state.backs++, canGoBack: () => state.canGoBack,
      replace: (route) => state.replacements.push(route) }), useLocalSearchParams: () => state.params },
    'react-native': { ...native, StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
      Alert: { alert: (...args) => state.alerts.push(args) } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    '@/components/symbol-icon': { SymbolIcon: 'SymbolIcon' },
    '@/lib/date': date,
    '@/providers/todo-provider': { useTodos: () => ({ ...state,
      updateTask: async (input) => { state.updates.push(input); await state.update?.(); },
      addTask: async (input) => { state.adds.push(input); await state.add?.(); return 8; },
    }) },
    '@/lib/todo-notifications': { getTaskReminderDate: date.parseTodoDueDate, requestReminderPermission: async () => {
      state.permissionCalls++;
      return state.permission ? await state.permission() : { granted: true };
    } },
    '@/theme/colors': theme,
  });
  return {
    state,
    render() {
      let tree;
      for (let attempt = 0; attempt < 10; attempt++) {
        cursor = 0; dirty = false;
        tree = Screen();
        for (const effect of effects.splice(0)) effect();
        if (!dirty) return tree;
      }
      assert.fail('Editor did not stabilize');
    },
  };
}

test('task content and pencil edit without completing or starring, including completed and compact rows', async () => {
  const date = await loadTypeScript('src/lib/date.ts');
  const { TaskRow } = await loadTypeScript('src/components/task-row.tsx', {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { ...native, StyleSheet: { create: (styles) => styles } },
    '@/components/symbol-icon': { SymbolIcon: 'SymbolIcon' },
    '@/lib/date': date,
    '@/lib/task-recurrence': { REPEAT_RULE_LABELS: { monthly: '每月' } },
    '@/theme/colors': theme,
  });
  for (const completed of [false, true]) for (const compact of [false, true]) {
    const calls = [];
    const value = task({ completedAt: completed ? '2026-11-01T00:00:00Z' : null });
    const row = TaskRow({ task: value, compact, onEdit: (id) => calls.push(['edit', id]),
      onToggleCompleted: (id) => calls.push(['complete', id]), onToggleStarred: (id) => calls.push(['star', id]) });
    const body = control(row, `编辑待办：${value.title}`);
    body.props.onPress();
    control(row, `编辑内容和日期：${value.title}`).props.onPress();
    assert.deepEqual(calls, [['edit', 7], ['edit', 7]]);
    assert.equal(findAll(body, (node) => node.props?.selectable === true).length, 0,
      'selectable Android child text must not steal taps from the edit pressable');
    findAll(row, (node) => node.props?.accessibilityRole === 'checkbox')[0].props.onPress();
    control(row, `取消星标：${value.title}`).props.onPress();
    assert.deepEqual(calls.slice(2), [['complete', 7], ['star', 7]]);
  }
});

test('editing title and notes saves existing ID and preserves exact timestamp, repeat rule and starred value', async () => {
  const fixture = await editor();
  let tree = fixture.render();
  assert.equal(control(tree, '待办标题').props.value, '原来的待办');
  control(tree, '待办标题').props.onChangeText('新的待办内容');
  control(tree, '备注').props.onChangeText('新的说明');
  tree = fixture.render();
  button(tree, '保存修改').props.onPress();
  await flush();
  assert.deepEqual(fixture.state.updates, [{ id: 7, title: '新的待办内容', notes: '新的说明', categoryId: 'inbox',
    dueAt: '2099-11-07T12:00:27+08:00', repeatRule: 'monthly', isStarred: true }]);
  assert.equal(fixture.state.adds.length, 0);
  assert.equal(fixture.state.backs, 1);
});

test('home cards, plan and completed screens all open the existing task editor by ID', async () => {
  const date = await loadTypeScript('src/lib/date.ts');
  for (const path of ['src/components/category-card.tsx', 'src/app/plan.tsx', 'src/app/completed.tsx']) {
    const routes = [];
    const value = task({ completedAt: path.includes('completed') ? '2026-11-01T00:00:00Z' : null });
    const module = await loadTypeScript(path, {
      'react/jsx-runtime': { jsx, jsxs: jsx }, react: { useState: (initial) => [initial, () => {}] },
      'react-native': { ...native, RefreshControl: 'RefreshControl', Alert: { alert() {} },
        StyleSheet: { create: (styles) => styles, hairlineWidth: 1 } },
      'expo-router': { useRouter: () => ({ push: (route) => routes.push(route) }) },
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
      '@/lib/date': date, '@/theme/colors': theme,
      '@/components/task-row': { TaskRow: 'TaskRow' },
      '@/components/symbol-icon': { SymbolIcon: 'SymbolIcon' },
      '@/components/bottom-navigation': { BottomNavigation: 'BottomNavigation' },
      '@/components/floating-add-button': { FloatingAddButton: 'FloatingAddButton' },
      '@/components/reminder-status-card': { ReminderStatusCard: 'ReminderStatusCard' },
      '@/components/screen-state': { ScreenState: 'ScreenState' },
      '@/providers/todo-provider': { useTodos: () => ({ tasks: [value], categories, isLoading: false,
        syncMetrics: { widgetCount: 1 }, refresh() {}, toggleCompleted() {}, toggleStarred() {} }) },
    });
    const tree = module.CategoryCard ? module.CategoryCard({ category: categories[0], tasks: [value],
      completedCount: 0, onToggleCompleted() {}, onToggleStarred() {} }) : module.default();
    // PlanSection is local to the actual screen; evaluate that component too.
    const nestedSections = findAll(tree, (node) => typeof node.type === 'function').map((node) => node.type(node.props));
    const row = findAll([tree, ...nestedSections], (node) => node.type === 'TaskRow')[0];
    assert.ok(row, `task row is reachable in ${path}`);
    row.props.onEdit(value.id);
    assert.deepEqual(routes, [{ pathname: '/add-task', params: { task: '7' } }]);
  }
});

test('editing date, time, category and star produces one existing-record update', async () => {
  const fixture = await editor();
  let tree = fixture.render();
  control(tree, '选择自定义日期').props.onPress();
  tree = fixture.render();
  findAll(tree, (node) => node.type === 'DateTimePicker' && node.props.mode === 'date')[0]
    .props.onValueChange(null, new Date(2099, 10, 10, 12));
  tree = fixture.render();
  control(tree, '选择提醒时分').props.onPress();
  tree = fixture.render();
  findAll(tree, (node) => node.type === 'DateTimePicker' && node.props.mode === 'time')[0]
    .props.onValueChange(null, new Date(2099, 10, 10, 18, 45));
  button(tree, '工作').props.onPress();
  control(tree, '加入星标').props.onValueChange(false);
  tree = fixture.render();
  button(tree, '保存修改').props.onPress();
  await flush();
  assert.equal(fixture.state.updates.length, 1);
  assert.equal(fixture.state.updates[0].dueAt, new Date(2099, 10, 10, 18, 45).toISOString());
  assert.equal(fixture.state.updates[0].categoryId, 'work');
  assert.equal(fixture.state.updates[0].isStarred, false);
  assert.equal(fixture.state.updates[0].repeatRule, 'monthly');
});

test('loading, missing and invalid edit IDs never render a create form or save buttons', async () => {
  for (const patch of [{ isLoading: true, tasks: [] }, { tasks: [] },
    ...['', 'abc', '-1', '0', '1.5', '1e2', '9007199254740992'].map((id) => ({ params: { task: id } }))]) {
    const fixture = await editor(patch);
    const tree = fixture.render();
    assert.equal(findAll(tree, (node) => node.type === 'TextInput').length, 0);
    assert.equal(button(tree, '保存'), undefined);
    assert.equal(button(tree, '添加待办'), undefined);
    assert.match(text(tree), /编辑待办/);
  }
  const fixture = await editor({ isLoading: true, tasks: [] });
  fixture.render();
  fixture.state.tasks = [task()]; fixture.state.isLoading = false;
  assert.equal(control(fixture.render(), '待办标题').props.value, '原来的待办');
});

test('rapid taps across both save buttons create only one write even before the permission prompt resolves', async () => {
  let permit;
  const fixture = await editor({ permission: () => new Promise((resolve) => { permit = resolve; }) });
  const tree = fixture.render();
  button(tree, '保存').props.onPress();
  button(tree, '保存修改').props.onPress();
  assert.equal(fixture.state.permissionCalls, 1);
  assert.equal(fixture.state.updates.length, 0);
  permit({ granted: true });
  await flush();
  assert.equal(fixture.state.updates.length, 1);
  button(tree, '保存').props.onPress();
  await flush();
  assert.equal(fixture.state.updates.length, 1, 'navigation animation cannot submit the saved form again');
});

test('clearing a date clears recurrence, while editing a completed task does not reopen it or request a reminder', async () => {
  const fixture = await editor({ tasks: [task({ completedAt: '2026-11-01T00:00:00Z' })] });
  let tree = fixture.render();
  button(tree, '不设日期').props.onPress();
  tree = fixture.render();
  button(tree, '保存修改').props.onPress();
  await flush();
  assert.equal(fixture.state.updates[0].dueAt, null);
  assert.equal(fixture.state.updates[0].repeatRule, 'none');
  assert.equal(Object.hasOwn(fixture.state.updates[0], 'completedAt'), false);
  assert.equal(fixture.state.permissionCalls, 0);
});

test('editor preserves imported long text and a background refresh does not replace the unsaved draft', async () => {
  const original = task({ title: '很长的标题'.repeat(30), notes: '长备注'.repeat(120) });
  const fixture = await editor({ tasks: [original] });
  let tree = fixture.render();
  assert.equal(control(tree, '待办标题').props.maxLength, original.title.length);
  assert.equal(control(tree, '备注').props.maxLength, original.notes.length);
  control(tree, '待办标题').props.onChangeText('尚未保存的修改');
  fixture.state.tasks = [{ ...original, title: '后台下载的新内容' }];
  tree = fixture.render();
  assert.equal(control(tree, '待办标题').props.value, '尚未保存的修改');
  assert.equal(control(tree, '备注').props.value, original.notes);
  button(tree, '保存修改').props.onPress();
  await flush();
  assert.equal(fixture.state.updates[0].notes, original.notes);
});

test('a different edit route reinitializes its own values and a failed save keeps the draft retryable', async () => {
  let fail = true;
  const fixture = await editor({ update: async () => { if (fail) throw new Error('synthetic failure'); } });
  fixture.render();
  fixture.state.tasks = [task(), task({ id: 8, title: '另一条待办', dueAt: null, repeatRule: 'none' })];
  fixture.state.params = { task: '8' };
  let tree = fixture.render();
  assert.equal(control(tree, '待办标题').props.value, '另一条待办');
  button(tree, '保存修改').props.onPress();
  await flush();
  assert.equal(fixture.state.backs, 0);
  assert.equal(fixture.state.alerts[0][0], '保存失败');
  fail = false;
  tree = fixture.render();
  assert.equal(control(tree, '待办标题').props.value, '另一条待办');
  button(tree, '保存修改').props.onPress();
  await flush();
  assert.equal(fixture.state.updates.at(-1).id, 8);
  assert.equal(fixture.state.updates.at(-1).dueAt, null);
  assert.equal(fixture.state.backs, 1);
});

test('cold-start widget and notification edit routes return to plan after save, cancel or missing-record exit', async () => {
  for (const action of ['save', 'cancel', 'missing']) {
    const fixture = await editor({ canGoBack: false, ...(action === 'missing' ? { tasks: [] } : {}) });
    const tree = fixture.render();
    button(tree, action === 'save' ? '保存修改' : action === 'cancel' ? '取消' : '返回列表').props.onPress();
    await flush();
    assert.equal(fixture.state.backs, 0);
    assert.deepEqual(fixture.state.replacements, ['/plan']);
    assert.equal(fixture.state.updates.length, action === 'save' ? 1 : 0);
  }
});

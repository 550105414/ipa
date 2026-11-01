import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTypeScript } from './helpers/load-typescript.mjs';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const task = (overrides = {}) => ({ id: 1, title: '本机待办', notes: null, label: null,
  categoryId: 'inbox', categoryName: '收集箱', categoryColor: '#5D8FCB',
  categoryTint: '#EAF1FB', categoryIcon: 'tray', isStarred: true,
  dueAt: '2026-11-06', completedAt: null, createdAt: '2026-10-07',
  updatedAt: '2026-10-07', repeatRule: 'none', ...overrides });
const cloudResult = { paired: true, pulled: 0, pushed: 0, remoteCount: 1 };

// A minimal hook adapter executes the actual provider's async callbacks and
// state transitions without loading React Native into Node or copying its logic.
async function providerHarness({ readTasks = async () => [task()], synchronize = async () => cloudResult,
  widget = async () => ({ total: 1, updatedAt: '2026-10-07T02:00:00.000Z' }),
  notifications = async () => undefined, databaseWrites = {}, unlocked = true, appState = 'active' } = {}) {
  const slots = [];
  let cursor = 0;
  const react = {
    createContext: () => ({}),
    use: (context) => context.value,
    useCallback: (callback) => callback,
    useEffect: () => undefined,
    useMemo: (factory) => factory(),
    useRef(initial) {
      const index = cursor++;
      return slots[index] ??= { current: initial };
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
  };
  const provider = await loadTypeScript('src/providers/todo-provider.tsx', {
    react,
    'react/jsx-runtime': { jsx: (_, props) => props },
    'react-native': { AppState: { currentState: appState, addEventListener: () => ({ remove() {} }) } },
    'expo-sqlite': { useSQLiteContext: () => ({}) },
    '@/lib/database': { getCategories: async () => [], getTasks: readTasks, ...databaseWrites },
    '@/lib/date': { formatDueDate: (value) => value },
    '@/lib/task-sync': { syncWorkspaceTasks: synchronize },
    '@/lib/account-sync': { syncAccountData: async () => undefined },
    '@/lib/face-id-session': { loadValidFaceIdSession: async () => unlocked ? Date.now() + 60000 : null, subscribeToFaceIdSessionGranted: () => () => {} },
    '@/lib/todo-notifications': { syncTaskNotifications: notifications },
    '@/widgets/todo-widget': { syncTodoWidget: widget },
  });
  return {
    render() {
      cursor = 0;
      return provider.TodoProvider({ children: null }).value;
    },
  };
}

async function eventually(predicate) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail('Timed out waiting for the provider state');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

test('existing SQLite tasks are visible before a delayed cloud request completes', async () => {
  const cloud = deferred();
  const cloudStarted = deferred();
  const harness = await providerHarness({ synchronize: () => {
    cloudStarted.resolve();
    return cloud.promise;
  } });
  const operation = harness.render().refresh();
  await cloudStarted.promise;
  const local = harness.render();
  assert.equal(local.isLoading, false);
  assert.equal(local.tasks[0].title, '本机待办');
  assert.equal(local.errorMessage, null);
  assert.equal(local.syncStatus, 'syncing');
  cloud.resolve(cloudResult);
  await operation;
  assert.equal(harness.render().syncStatus, 'ready');
});

test('a locked or background app renders local SQLite data without starting automatic core sync', async () => {
  let requests = 0;
  for (const options of [{ unlocked: false }, { appState: 'background' }]) {
    const harness = await providerHarness({ ...options, synchronize: async () => { requests += 1; return cloudResult; } });
    await harness.render().refresh();
    assert.equal(harness.render().syncStatus, 'paused');
    assert.equal(harness.render().isLoading, false);
    assert.equal(harness.render().tasks[0].title, '本机待办');
  }
  assert.equal(requests, 0);
});

test('WidgetKit latency does not hide the local task list behind loading', async () => {
  const widget = deferred();
  const harness = await providerHarness({ widget: () => widget.promise });
  const operation = harness.render().refresh();
  await eventually(() => harness.render().widgetStatus === 'updating');
  assert.equal(harness.render().isLoading, false);
  assert.equal(harness.render().tasks.length, 1);
  widget.resolve({ total: 1, updatedAt: '2026-10-07T03:00:00.000Z' });
  await operation;
  assert.equal(harness.render().widgetStatus, 'updated');
  assert.equal(harness.render().widgetUpdatedAt, '2026-10-07T03:00:00.000Z');
});

test('offline refresh and a cloud-required failure retain the editable local screen', async () => {
  const harness = await providerHarness({ synchronize: async () => { throw new Error('network offline'); } });
  await harness.render().refresh();
  assert.equal(harness.render().syncStatus, 'offline');
  assert.equal(harness.render().errorMessage, null);
  assert.equal(harness.render().tasks.length, 1);
  await assert.rejects(harness.render().refresh({ requireCloud: true }), /network offline/);
  assert.equal(harness.render().errorMessage, null);
  assert.equal(harness.render().isLoading, false);
  assert.equal(harness.render().tasks[0].title, '本机待办');
});

test('a stale generation cannot replace newer local task data or refresh status', async () => {
  const firstRead = deferred();
  let reads = 0;
  const harness = await providerHarness({ readTasks: () => {
    if (reads++ === 0) return firstRead.promise;
    return Promise.resolve([task({ title: '最新待办' })]);
  } });
  const old = harness.render().refresh();
  const latest = harness.render().refresh();
  await latest;
  firstRead.resolve([task({ title: '已过期快照' })]);
  await old;
  assert.equal(harness.render().tasks[0].title, '最新待办');
  assert.equal(harness.render().syncStatus, 'ready');
});

test('widget write and reminder scheduling errors remain visible independently of cloud success', async () => {
  const harness = await providerHarness({
    widget: async () => { throw new Error('共享容器不可用'); },
    notifications: async () => { throw new Error('提醒容量不足'); },
  });
  await harness.render().refresh();
  await eventually(() => harness.render().reminderError !== null);
  const value = harness.render();
  assert.equal(value.widgetStatus, 'error');
  assert.equal(value.widgetError, '共享容器不可用');
  assert.equal(value.reminderError, '提醒容量不足');
  assert.equal(value.syncStatus, 'widget-error');
  assert.equal(value.errorMessage, null);
  assert.equal(value.isLoading, false);
});

test('editing publishes new text and reschedules the same reminder before cloud completion, hiding future widget tasks', async () => {
  const dates = await loadTypeScript('src/lib/date.ts');
  const widgetSchedule = await loadTypeScript('src/widgets/widget-schedule.ts', { '../lib/date': dates });
  const reminders = await loadTypeScript('src/lib/notification-schedule.ts', { './date': dates });
  const now = new Date('2026-11-01T10:00:00+08:00');
  const cloud = deferred();
  const pending = new Map();
  const scheduler = reminders.createTaskReminderScheduler({
    canSchedule: async () => true,
    getScheduled: async () => [...pending.values()],
    schedule: async (item) => { pending.set(item.identifier, { ...item, source: reminders.TASK_NOTIFICATION_SOURCE }); },
    cancel: async (identifier) => { pending.delete(identifier); },
  }, () => now.getTime());
  let local = task({ title: '修改前', dueAt: '2026-11-07T12:00:00+08:00' });
  let snapshot;
  const harness = await providerHarness({
    readTasks: async () => [{ ...local }],
    synchronize: () => cloud.promise,
    databaseWrites: { updateTask: async (_, input) => { local = { ...local, ...input }; } },
    notifications: (tasks) => scheduler.sync(tasks),
    widget: async (tasks) => {
      snapshot = widgetSchedule.createWidgetSnapshot(tasks, 'ready', now);
      return { total: snapshot.total, updatedAt: snapshot.updatedAt };
    },
  });
  await scheduler.sync([local]);
  const edited = { id: 1, title: '修改后的完整待办', notes: '新的提醒内容',
    categoryId: 'inbox', dueAt: '2026-11-08T13:30:00+08:00', isStarred: true, repeatRule: 'none' };
  await harness.render().updateTask(edited);
  await scheduler.waitForIdle();
  assert.equal(harness.render().tasks[0].title, edited.title);
  assert.equal(snapshot.tasks[0].title, edited.title);
  assert.equal(snapshot.tasks[0].dueAt, edited.dueAt);
  assert.equal(snapshot.total, 0, 'future tasks stay hidden in widget');
  assert.equal(pending.size, 1, 'editing replaces rather than duplicates reminder');
  const reminder = pending.get('cardworkbench-todo-1');
  assert.equal(reminder.title, edited.title);
  assert.equal(reminder.body, edited.notes);
  assert.equal(reminder.scheduledAt, Date.parse(edited.dueAt));
  const atDue = widgetSchedule.getVisibleWidgetTasks(snapshot, new Date(edited.dueAt));
  assert.equal(atDue[0].title, edited.title, 'new text appears at the new due time');
  await harness.render().updateTask({ ...edited, dueAt: null });
  await scheduler.waitForIdle();
  assert.equal(snapshot.total, 1, 'undated task is visible immediately');
  assert.equal(pending.size, 0, 'clearing date cancels the old reminder');
  cloud.resolve(cloudResult);
  await eventually(() => harness.render().syncStatus === 'ready');
});

test('failed database edit neither publishes unsaved text nor schedules reminders', async () => {
  let writes = 0;
  const harness = await providerHarness({
    databaseWrites: { updateTask: async () => { throw new Error('这条待办已不存在'); } },
    widget: async () => { writes += 1; return { total: 0, updatedAt: '' }; },
    notifications: async () => { writes += 1; },
  });
  await assert.rejects(harness.render().updateTask({ id: 1, title: '未保存' }), /已不存在/);
  assert.equal(writes, 0);
});

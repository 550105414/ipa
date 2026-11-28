import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import AtlasHome from '@/components/atlas-home-dom';
import { syncCredentialVault } from '@/lib/account-sync';
import { subscribeAccountSyncChanges } from '@/lib/account-sync-events';
import { toAtlasHomeRecord, type AtlasHomeRecord } from '@/lib/atlas-home-model';
import { nextAtlasCalendarDay, projectAtlasTodos } from '@/lib/atlas-todos';
import { getCredentials } from '@/lib/credential-vault';
import { loadValidFaceIdSession, subscribeToFaceIdSessionGranted, subscribeToFaceIdSessionRevocation } from '@/lib/face-id-session';
import { colors } from '@/theme/colors';
import { useTodos } from '@/providers/todo-provider';

export default function PasswordsScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const [records, setRecords] = useState<AtlasHomeRecord[] | null>(null);
  const [error, setError] = useState(false);
  const { tasks, isLoading, errorMessage, completeTask } = useTodos();
  const [calendarClock, setCalendarClock] = useState(() => Date.now());
  const todoState = errorMessage ? 'error' : isLoading ? 'loading' : 'ready';
  const todos = useMemo(() => records !== null && todoState === 'ready'
    ? projectAtlasTodos(tasks, new Date(calendarClock)) : [], [records, todoState, tasks, calendarClock]);
  const visible = useRef(false);
  const focusEpoch = useRef(0);
  const allowedTasks = useRef(new Set<number>());
  const allowedPlatforms = useRef(new Set<string>());
  const completing = useRef(new Set<number>());
  useLayoutEffect(() => {
    allowedTasks.current = new Set(todos.map(t => t.id));
    allowedPlatforms.current = new Set((records ?? []).map(r => r.platformName.trim()).filter(Boolean));
    for (const t of todos) if (t.platformName) allowedPlatforms.current.add(t.platformName);
  }, [records, todos]);
  const generation = useRef(0);
  const allowedIds = useRef(new Set<string>());
  const expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = useCallback(() => {
    if (expiry.current !== null) clearTimeout(expiry.current);
    expiry.current = null;
    visible.current = false;
    ++focusEpoch.current;
    allowedTasks.current.clear();
    allowedPlatforms.current.clear();
    ++generation.current;
    allowedIds.current.clear();
    setRecords(null);
    setError(false);
  }, []);

  const load = useCallback(async () => {
    if (!visible.current) return;
    const ticket = ++generation.current;
    const current = () => visible.current && ticket === generation.current;
    try {
      const granted = await loadValidFaceIdSession();
      if (!current()) return;
      if (!granted) { clear(); return; }
      const rows = await getCredentials(database, async () => {
        if (!current()) throw new Error('已离开密码库');
      });
      const expires = await loadValidFaceIdSession();
      if (!current()) return;
      if (!expires || expires <= Date.now()) { clear(); return; }
      if (expiry.current !== null) clearTimeout(expiry.current);
      expiry.current = setTimeout(clear, expires - Date.now());
      const view = rows.map(toAtlasHomeRecord);
      allowedIds.current = new Set(view.map(row => row.id));
      setRecords(view);
      setError(false);
    } catch {
      if (visible.current && ticket === generation.current) {
        allowedIds.current.clear();
        setRecords(null);
        setError(true);
      }
    }
  }, [database, clear]);

  useFocusEffect(useCallback(() => {
    let dayTimer: ReturnType<typeof setTimeout> | undefined;
    const syncClock = () => {
      clearTimeout(dayTimer);
      const now = new Date();
      setCalendarClock(now.getTime());
      dayTimer = setTimeout(syncClock, nextAtlasCalendarDay(now));
    };
    const activate = () => {
      visible.current = true;
      syncClock();
      void load();
      void syncCredentialVault(database).catch(() => undefined);
    };
    if (AppState.currentState == null || AppState.currentState === 'active') activate();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') activate(); else { clearTimeout(dayTimer); clear(); }
    });
    const unsub = subscribeAccountSyncChanges(event => {
      if (event === 'imported' || event === 'local-changed') void load();
    });
    const revoke = subscribeToFaceIdSessionRevocation(clear);
    const grant = subscribeToFaceIdSessionGranted(() => {
      if (AppState.currentState === 'active') activate();
    });
    return () => { clearTimeout(dayTimer); clear(); sub.remove(); unsub(); revoke(); grant(); };
  }, [database, load, clear]));

  const canNavigate = async () => {
    const epoch = focusEpoch.current;
    return visible.current && !!(await loadValidFaceIdSession()) && visible.current && epoch === focusEpoch.current;
  };

  return (
    <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: colors.background }}>
      {records !== null ? (
        <AtlasHome records={records}
          todos={todos} todoState={todoState}
          onAddTodo={async platform => {
            if (typeof platform !== 'string' || platform.length > 120 || !(await canNavigate())) return;
            if (platform && !allowedPlatforms.current.has(platform)) return;
            router.push({ pathname: '/add-task', params: platform ? { atlasPlatform: platform } : {} });
          }}
          onEditTodo={async id => {
            if (!(await canNavigate()) || !allowedTasks.current.has(id)) return;
            router.push({ pathname: '/add-task', params: { task: String(id) } });
          }}
          onCompleteTodo={async id => {
            if (!(await canNavigate()) || !allowedTasks.current.has(id) || completing.current.has(id))
              throw new Error('这项待办当前不可操作。');
            completing.current.add(id);
            try { await completeTask(id); } finally { completing.current.delete(id); }
          }}
          onOpen={async (id) => {
            if (typeof id === 'string' && await canNavigate() && allowedIds.current.has(id))
              router.push({ pathname: '/credential/[id]', params: { id } } as never);
          }}
          onAdd={async (platform) => {
            if (typeof platform === 'string' && platform.length <= 120 && await canNavigate())
              router.push({ pathname: '/credential/new', params: platform ? { platform } : {} } as never);
          }}
          onSync={async () => { if (await canNavigate()) router.push('/sync' as Href); }}
          dom={{
            style: { flex: 1 },
            contentInsetAdjustmentBehavior: 'never',
            domStorageEnabled: false,
            allowingReadAccessToURL: 'www.bundle',
            onOpenWindow: () => {},
            allowsLinkPreview: false,
            javaScriptCanOpenWindowsAutomatically: false,
            allowUniversalAccessFromFileURLs: false,
            mixedContentMode: 'never',
            onShouldStartLoadWithRequest: ({ url }) => {
              if (url === 'about:blank') return true;
              if (__DEV__ && /^https?:\/\//.test(url)) return url.includes('/_expo/@dom/');
              return /^(?:file:\/\/\/[^?#]*\/|)www\.bundle\/[^?#]*\.html(?:[?#].*)?$/.test(url);
            },
          }}
        />
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <Text style={{ color: colors.secondaryLabel }}>{error ? '账号读取失败，原密码库未改动。' : '正在打开账号卡包…'}</Text>
          {error && <Pressable accessibilityRole="button" onPress={() => void load()}><Text style={{ color: colors.blue }}>重新读取</Text></Pressable>}
        </View>
      )}
    </SafeAreaView>
  );
}

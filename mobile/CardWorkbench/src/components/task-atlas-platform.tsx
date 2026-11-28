import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useRef, useState } from 'react';
import { AppState, Pressable, Text, TextInput, View } from 'react-native';

import { loadValidFaceIdSession, subscribeToFaceIdSessionRevocation } from '@/lib/face-id-session';
import { colors } from '@/theme/colors';

type Props = { value: string | null; onChange: (platform: string | null) => void; disabled: boolean };
type Picker = { status: 'loading' | 'failed' | 'ready'; names: string[] };

// Platform labels are already separate SQLite metadata. Never select an account
// identifier or decrypt a credential to populate a task editor.
export function TaskAtlasPlatform({ value, onChange, disabled }: Props) {
  const db = useSQLiteContext();
  const [picker, setPicker] = useState<Picker | null>(null);
  const [query, setQuery] = useState('');
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const close = useCallback(() => {
    ++generation.current;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    setPicker(null);
    setQuery('');
  }, []);
  useFocusEffect(useCallback(() => {
    const unsubscribe = subscribeToFaceIdSessionRevocation(close);
    const sub = AppState.addEventListener('change', state => { if (state !== 'active') close(); });
    return () => { unsubscribe(); sub.remove(); close(); };
  }, [close]));

  async function open() {
    close();
    const ticket = generation.current;
    setPicker({ status: 'loading', names: [] });
    try {
      if (!await loadValidFaceIdSession()) throw new Error('locked');
      if (ticket !== generation.current) return;
      const rows = await db.getAllAsync<{ platform_name: string }>(
        `SELECT platform_name FROM (
            SELECT DISTINCT platform_name, 0 AS source_order FROM credential_entries
            UNION ALL
            SELECT DISTINCT atlas_platform AS platform_name, 1 AS source_order
              FROM todo_items WHERE atlas_platform IS NOT NULL
          ) ORDER BY source_order, platform_name COLLATE NOCASE, platform_name`,
      );
      const expires = await loadValidFaceIdSession();
      if (ticket !== generation.current) return;
      if (!expires || expires <= Date.now()) throw new Error('locked');
      const seen = new Set<string>();
      const names = rows.map(row => row.platform_name.trim()).filter(name => {
        const key = name.toLowerCase();
        if (!key || name.length > 120 || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      timer.current = setTimeout(close, expires - Date.now());
      setPicker({ status: 'ready', names });
    } catch {
      if (ticket === generation.current) setPicker({ status: 'failed', names: [] });
    }
  }

  const draft = query.trim();
  const needle = draft.toLowerCase();
  const exact = picker?.names.find(name => name.toLowerCase() === needle);
  const candidate = draft.length > 0 && draft.length <= 120 ? exact ?? draft : null;
  const matches = picker?.names.filter(name => name !== exact && name.toLowerCase().includes(needle)) ?? [];
  const choose = (name: string) => { close(); onChange(name); };
  const action = (label: string, run: () => void, accessibilityLabel = label) =>
    <Pressable key={accessibilityLabel} accessibilityLabel={accessibilityLabel} accessibilityRole="button"
      disabled={disabled} onPress={run} style={{ minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' }}>
      <Text style={{ color: colors.blue, fontWeight: '600' }}>{label}</Text>
    </Pressable>;

  return <View style={{ gap: 6 }}>
    <Text selectable style={{ color: colors.label, fontSize: 16, fontWeight: '700' }}>关联星图平台（可选）</Text>
    <View style={{ padding: 10, borderRadius: 16, backgroundColor: colors.card, gap: 4 }}>
      <Text selectable style={{ color: colors.secondaryLabel }}>{value || '未关联平台'}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {picker ? action('收起', close) : action(value ? '更换平台' : '选择平台', () => { void open(); })}
        {value && action('解除关联', () => { close(); onChange(null); })}
      </View>
      {picker?.status === 'loading' && <Text style={{ color: colors.secondaryLabel }}>正在读取平台名称…</Text>}
      {picker?.status === 'failed' && <>
        <Text style={{ color: colors.secondaryLabel }}>未能读取星图平台，请确认工作台已解锁后重试。</Text>
        {action('重试读取平台', () => { void open(); })}
      </>}
      {picker?.status === 'ready' && <>
        <TextInput accessibilityLabel="搜索星图平台" value={query}
          onChangeText={setQuery} maxLength={120} placeholder="搜索或输入自定义平台名称" autoCapitalize="none" autoCorrect={false}
          style={{ minHeight: 44, color: colors.label, paddingHorizontal: 10 }} />
        {candidate && action('关联此平台：' + candidate, () => choose(candidate))}
        {!picker.names.length && !candidate && <Text style={{ color: colors.secondaryLabel }}>
          没有已保存的平台。可输入自定义平台名称，或不关联。
        </Text>}
        {matches.slice(0, 12).map(name => action(name, () => choose(name), '关联平台：' + name))}
        {matches.length > 12 && <Text style={{ color: colors.secondaryLabel }}>输入名称可查找其余平台。</Text>}
      </>}
    </View>
  </View>;
}

import { useEffect, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { SymbolIcon } from '@/components/symbol-icon';
import { maskAtlasValue, type AtlasCard } from '@/lib/credential-atlas-bindings';
import { colors } from '@/theme/colors';

const kinds = {
  email: { name: '邮箱', color: '#355887', tint: '#E8F0FA', icon: 'tray' },
  phone: { name: '手机号', color: '#23625B', tint: '#E2F2EC', icon: 'phone.fill' },
  wechat: { name: '微信', color: '#446836', tint: '#EAF2E4', icon: 'message.fill' },
  qq: { name: 'QQ', color: '#654A80', tint: '#F1EBF7', icon: 'person.2.fill' },
} as const;

export function CredentialAtlasPanel({ cards, onOpenEntry }: {
  cards: readonly AtlasCard[];
  onOpenEntry: (id: string) => void;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const selected = cards.find((card) => card.key === selectedKey) ?? cards[0];
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setRevealed(false);
    });
    return () => sub.remove();
  }, []);

  if (!selected) {
    return (
      <View style={s.group}>
        <Text accessibilityRole="header" style={s.title}>还没有身份卡</Text>
        <Text style={s.caption}>为账号填写邮箱、使用手机号作为账号，或在编辑时添加绑定身份，这里就会显示它关联的 App。</Text>
      </View>
    );
  }
  const present = (v: string) => revealed ? v : maskAtlasValue(v);
  return (
    <View style={{ gap: 12 }}>
      <View style={s.row}>
        <View style={{ flex: 1, gap: 3 }}>
          <Text accessibilityRole="header" style={s.title}>我的身份卡</Text>
          <Text style={s.caption}>{cards.length} 张卡 · 点选查看绑定关系</Text>
        </View>
        <Pressable accessibilityRole="switch" accessibilityLabel="显示身份和账号原文"
          accessibilityState={{ checked: revealed }} onPress={() => setRevealed(!revealed)} style={s.toggle}>
          <SymbolIcon name={revealed ? 'eye.slash' : 'eye'} size={16} color={colors.blue} />
          <Text style={s.link}>{revealed ? '隐藏' : '显示'}</Text>
        </Pressable>
      </View>
      <ScrollView horizontal contentContainerStyle={{ gap: 10, paddingBottom: 5 }}>
        {cards.map((card, i) => {
          const kind = kinds[card.kind];
          const active = selected.key === card.key;
          return (
            <Pressable key={card.key} accessibilityRole="button" accessibilityState={{ selected: active }}
              accessibilityLabel={`第 ${i+1} 张，${kind.name}，${present(card.value)}，关联 ${card.apps.length} 个 App`}
              onPress={() => setSelectedKey(card.key)}
              style={({ pressed }) => [s.card, { backgroundColor: kind.tint, borderColor: active ? kind.color : 'transparent', opacity: pressed ? 0.7 : 1 }]}>
              <View style={s.row}>
                <SymbolIcon name={kind.icon} size={16} color={kind.color} />
                <Text style={{ flex: 1, color: kind.color }}>{kind.name}</Text>
                {active && <SymbolIcon name="checkmark.circle.fill" size={16} color={kind.color} />}
              </View>
              <Text numberOfLines={2} style={{ color: kind.color, fontSize: 17, fontWeight: '800' }}>{present(card.value)}</Text>
              <Text style={{ color: kind.color }}>{card.apps.length} 个 App</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={s.group}>
        <Text accessibilityRole="header" style={s.appName}>这张{kinds[selected.kind].name}卡绑定的 App</Text>
        {selected.apps.map((app) => (
          <View key={app.platformName} style={[s.branch, { borderLeftColor: kinds[selected.kind].tint }]}>
            <View style={s.row}>
              <Text style={s.appName}>{app.platformName}</Text>
              <Text style={s.caption}>{app.accounts.length} 个账号</Text>
            </View>
            {app.accounts.map((account, i) => {
              const label = account.label ? present(account.label) : `账号 ${i+1}`;
              return (
                <Pressable key={account.id} accessibilityRole="button"
                  accessibilityLabel={`${app.platformName}，账号 ${i+1}，${label}，查看详情`}
                  onPress={() => { setRevealed(false); onOpenEntry(account.id); }}
                  style={({ pressed }) => [s.row, { minHeight: 44, opacity: pressed ? 0.7 : 1 }]}>
                  <Text style={[s.link, { flex: 1 }]}>{label}</Text>
                  <SymbolIcon name="chevron.right" color={colors.secondaryLabel} size={14} />
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 20, fontWeight: '800', color: colors.label },
  caption: { fontSize: 14, color: colors.secondaryLabel, lineHeight: 21 },
  toggle: { borderRadius: 14, minHeight: 44, alignItems: 'center', justifyContent: 'center', gap: 5, flexDirection: 'row', paddingHorizontal: 12, backgroundColor: colors.blueTint },
  card: { width: 198, padding: 14, gap: 8, borderWidth: 2, borderRadius: 18, borderCurve: 'continuous' },
  group: { backgroundColor: colors.card, borderRadius: 20, borderCurve: 'continuous', gap: 12, padding: 16 },
  branch: { borderLeftWidth: 3, paddingLeft: 12 },
  link: { color: colors.blue, fontSize: 15, fontWeight: '600' },
  appName: { color: colors.label, flexShrink: 1, fontSize: 16, fontWeight: '700' },
});

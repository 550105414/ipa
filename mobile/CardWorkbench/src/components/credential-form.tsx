import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import type { ComponentProps, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';

import { SymbolIcon } from '@/components/symbol-icon';
import {
  atlasKindLabels,
  isValidCredentialBinding,
  MAX_CREDENTIAL_BINDINGS,
  normalizeCredentialBindings,
} from '@/lib/credential-atlas-bindings';
import {
  generateStrongPassword,
  getCredential,
  getCredentialCategories,
  saveCredential,
} from '@/lib/credential-vault';
import { colors, layout } from '@/theme/colors';
import type { CredentialBinding, CredentialCategory } from '@/types/credential';

const ICONS = [
  'key.fill',
  'message.fill',
  'gamecontroller.fill',
  'building.columns.fill',
  'briefcase.fill',
  'cart.fill',
  'globe',
  'lock.shield.fill',
] as const;

type DraftBinding = CredentialBinding & { rowKey: number };
const bindingKinds = ['email', 'phone', 'wechat', 'qq'] as const;
const bindingHints: Record<CredentialBinding['kind'], string> = {
  email: '输入绑定的邮箱', phone: '输入绑定的手机号', wechat: '输入微信号', qq: '输入 QQ 号',
};

export function CredentialForm({ credentialId, initialPlatform = '' }: { credentialId?: string; initialPlatform?: string }) {
  const database = useSQLiteContext();
  const router = useRouter();
  const [categories, setCategories] = useState<CredentialCategory[]>([]);
  const [platformName, setPlatformName] = useState(initialPlatform);
  const [categoryId, setCategoryId] = useState('other');
  const [icon, setIcon] = useState<string>('key.fill');
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [nickname, setNickname] = useState('');
  const [website, setWebsite] = useState('');
  const [tags, setTags] = useState('');
  const [notes, setNotes] = useState('');
  const [bindings, setBindings] = useState<DraftBinding[]>([]);
  const nextRowKey = useRef(0);
  const [ready, setReady] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [length, setLength] = useState(20);
  const [useSymbols, setUseSymbols] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setReady(false);
    void Promise.all([
      getCredentialCategories(database),
      credentialId ? getCredential(database, credentialId) : Promise.resolve(null),
    ])
      .then(([nextCategories, entry]) => {
        if (!active) return;
        setCategories(nextCategories);
        if (!entry) {
          if (credentialId) setErrorMessage('这条密码记录已删除或不存在，请返回密码库。');
          else setReady(true);
          return;
        }
        setPlatformName(entry.platformName);
        setCategoryId(entry.categoryId);
        setIcon(entry.icon);
        setAccount(entry.account);
        setPassword(entry.password);
        setEmail(entry.email);
        setNickname(entry.nickname);
        setWebsite(entry.website);
        setTags(entry.tags.join('，'));
        setNotes(entry.notes);
        setBindings((entry.bindings ?? []).map((binding) => ({ ...binding, rowKey: nextRowKey.current++ })));
        setReady(true);
      })
      .catch((error) => {
        if (active) setErrorMessage(error instanceof Error ? error.message : '密码资料读取失败');
      });
    return () => {
      active = false;
      setPassword('');
    };
  }, [credentialId, database]);

  const generate = async () => {
    try {
      const value = await generateStrongPassword(length, {
        uppercase: true,
        lowercase: true,
        numbers: true,
        symbols: useSymbols,
      });
      setPassword(value);
      setShowPassword(true);
      await Clipboard.setStringAsync(value);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '密码生成失败');
    }
  };

  const save = async () => {
    if (!ready || isSaving) return;
    if (!platformName.trim()) {
      setErrorMessage('请填写平台名称。');
      return;
    }
    const invalidIndex = bindings.findIndex((binding) => !isValidCredentialBinding(binding));
    if (invalidIndex !== -1) {
      setErrorMessage(`第 ${invalidIndex + 1} 个绑定身份未填写完整或格式不正确，请修改或移除后再保存。`);
      return;
    }
    const cleanBindings = normalizeCredentialBindings(bindings.map(({ kind, value }) => ({ kind, value })));
    if (cleanBindings.length !== bindings.length) {
      setErrorMessage('绑定身份有重复或超出数量限制，请检查后再保存。');
      return;
    }
    if ((!account.trim() || !password) && cleanBindings.length === 0) {
      setErrorMessage('请填写账号和密码；如果只想记录登录关系，请添加至少一个绑定身份。');
      return;
    }
    setIsSaving(true);
    setErrorMessage(null);
    try {
      const id = await saveCredential(database, {
        id: credentialId,
        platformName,
        categoryId,
        icon,
        secret: {
          account,
          password,
          email,
          nickname,
          website,
          notes,
          ...(cleanBindings.length ? { bindings: cleanBindings } : {}),
          tags: tags.split(/[，,]/).map((tag) => tag.trim()).filter(Boolean),
        },
      });
      setPassword('');
      router.replace({ pathname: '/credential/[id]', params: { id } } as never);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '密码资料保存失败');
    } finally {
      setIsSaving(false);
    }
  };

  if (!ready) {
    return <View style={styles.content}><Text selectable style={styles.fieldLabel}>{errorMessage ?? '正在读取密码库…'}</Text></View>;
  }

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.content}>
      <View style={styles.hero}>
        <View style={styles.heroCopy}>
          <Text selectable style={styles.heroTitle}>本机加密密码库</Text>
          <Text selectable style={styles.heroSubtitle}>
            {process.env.EXPO_OS === 'android'
              ? '指纹或密码解锁 · Keystore 密钥 · AES-GCM 加密'
              : 'Face ID 解锁 · Keychain 密钥 · AES-GCM 加密'}
          </Text>
        </View>
        <View style={styles.heroIcon}>
          <SymbolIcon name="lock.shield.fill" color="#3A2B16" size={24} />
        </View>
      </View>

      <FormSection title="基本信息">
        <Field label="平台名称" value={platformName} onChangeText={setPlatformName} placeholder="例如：微信、Steam、招商银行" />
        <Text selectable style={styles.fieldLabel}>分类</Text>
        <View style={styles.optionWrap}>
          {categories.map((category) => (
            <Pressable
              key={category.id}
              onPress={() => setCategoryId(category.id)}
              style={[
                styles.categoryChip,
                { backgroundColor: categoryId === category.id ? category.color : category.tint },
              ]}>
              <SymbolIcon
                name={category.icon}
                color={categoryId === category.id ? colors.white : category.color}
                size={15}
              />
              <Text style={{ color: categoryId === category.id ? colors.white : category.color, fontWeight: '700' }}>
                {category.name}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text selectable style={styles.fieldLabel}>图标</Text>
        <View style={styles.iconWrap}>
          {ICONS.map((name) => (
            <Pressable
              key={name}
              accessibilityLabel={`选择图标 ${name}`}
              onPress={() => setIcon(name)}
              style={[styles.iconChoice, icon === name && styles.iconChoiceActive]}>
              <SymbolIcon name={name} color={icon === name ? colors.white : colors.blue} size={20} />
            </Pressable>
          ))}
        </View>
      </FormSection>

      <FormSection title="登录资料">
        <Field label="账号" value={account} onChangeText={setAccount} autoCapitalize="none" placeholder="手机号、用户名或会员号" />
        <View style={styles.passwordHeader}>
          <Text selectable style={styles.fieldLabel}>密码</Text>
          <Pressable onPress={() => setShowPassword((value) => !value)}>
            <Text style={styles.link}>{showPassword ? '隐藏' : '显示'}</Text>
          </Pressable>
        </View>
        <TextInput
          value={password}
          onChangeText={setPassword}
          secureTextEntry={!showPassword}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="newPassword"
          placeholder="输入或生成强密码"
          placeholderTextColor={colors.tertiaryLabel}
          style={styles.input}
        />
        <View style={styles.generatorRow}>
          <View style={styles.lengthGroup}>
            {[16, 20, 24, 32].map((value) => (
              <Pressable
                key={value}
                onPress={() => setLength(value)}
                style={[styles.lengthChip, length === value && styles.lengthChipActive]}>
                <Text style={[styles.lengthText, length === value && styles.lengthTextActive]}>{value}</Text>
              </Pressable>
            ))}
          </View>
          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>符号</Text>
            <Switch value={useSymbols} onValueChange={setUseSymbols} />
          </View>
        </View>
        <Pressable onPress={() => void generate()} style={styles.generateButton}>
          <SymbolIcon name="wand.and.stars" color="#3A2B16" size={18} />
          <Text style={styles.generateText}>生成并复制强密码</Text>
        </Pressable>
        <Field label="邮箱" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" placeholder="选填" />
        <Field label="昵称" value={nickname} onChangeText={setNickname} placeholder="选填" />
        <Field label="网站" value={website} onChangeText={setWebsite} autoCapitalize="none" keyboardType="url" placeholder="https://example.com" />
        <Field label="标签" value={tags} onChangeText={setTags} placeholder="工作，常用，重要" />
        <Field label="备注" value={notes} onChangeText={setNotes} placeholder="选填" multiline />
      </FormSection>

      <FormSection title="星图 · 绑定身份">
        <Text style={styles.helper}>
          登录资料里的邮箱和可识别的手机号会自动出现在星图里。还绑定了其他身份？可以在这里补充。只记录登录关系时，添加绑定身份即可，不必填写密码。
        </Text>
        <Text style={styles.helper}>跨设备使用前，请先更新两台手机的工作台。手动绑定同步后，旧版将不能继续加密同步。</Text>
        {bindings.map((binding, index) => (
          <View key={binding.rowKey} style={styles.bindingRow}>
            <View style={styles.passwordHeader}>
              <Text style={styles.fieldLabel}>身份 {index + 1}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={`移除第 ${index + 1} 个绑定身份`} hitSlop={8}
                onPress={() => setBindings((rows) => rows.filter((row) => row.rowKey !== binding.rowKey))}>
                <Text style={styles.link}>移除</Text>
              </Pressable>
            </View>
            <View style={styles.optionWrap}>
              {bindingKinds.map((kind) => (
                <Pressable key={kind} accessibilityRole="radio" accessibilityState={{ selected: binding.kind === kind }}
                  style={[styles.kindChip, binding.kind === kind && styles.kindSelected]}
                  onPress={() => setBindings((rows) => rows.map((row) => row.rowKey === binding.rowKey ? { ...row, kind } : row))}>
                  <Text style={[styles.lengthText, binding.kind === kind && styles.lengthTextActive]}>{atlasKindLabels[kind]}</Text>
                </Pressable>
              ))}
            </View>
            <TextInput
              accessibilityLabel={`第 ${index + 1} 个绑定身份：${atlasKindLabels[binding.kind]}`}
              value={binding.value}
              onChangeText={(value) => setBindings((rows) => rows.map((row) => row.rowKey === binding.rowKey ? { ...row, value } : row))}
              autoCorrect={false} autoCapitalize="none"
              keyboardType={binding.kind === 'email' ? 'email-address' : binding.kind === 'phone' ? 'phone-pad' : binding.kind === 'qq' ? 'number-pad' : 'default'}
              placeholder={bindingHints[binding.kind]} placeholderTextColor={colors.tertiaryLabel} style={styles.input}
            />
          </View>
        ))}
        {bindings.length < MAX_CREDENTIAL_BINDINGS ? (
          <Pressable accessibilityRole="button" style={styles.addBinding} onPress={() => {
            const row: DraftBinding = { rowKey: nextRowKey.current++, kind: 'email', value: '' };
            setBindings((rows) => rows.length < MAX_CREDENTIAL_BINDINGS ? [...rows, row] : rows);
          }}>
            <Text style={styles.link}>＋ 添加绑定身份</Text>
          </Pressable>
        ) : <Text style={styles.helper}>最多可手动添加 {MAX_CREDENTIAL_BINDINGS} 个绑定身份。</Text>}
      </FormSection>

      {errorMessage ? <Text accessibilityRole="alert" selectable style={styles.error}>{errorMessage}</Text> : null}
      <Pressable disabled={isSaving} onPress={() => void save()} style={styles.saveButton}>
        <Text style={styles.saveText}>{isSaving ? '正在加密保存…' : '安全保存'}</Text>
      </Pressable>
    </ScrollView>
  );
}

function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text selectable style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

function Field({ label, multiline, ...props }: ComponentProps<typeof TextInput> & { label: string }) {
  return (
    <View style={styles.field}>
      <Text selectable style={styles.fieldLabel}>{label}</Text>
      <TextInput
        {...props}
        multiline={multiline}
        placeholderTextColor={colors.tertiaryLabel}
        style={[styles.input, multiline && styles.multiline]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { width: '100%', maxWidth: 600, alignSelf: 'center', gap: 18, padding: layout.horizontalPadding, paddingBottom: 44 },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 18, borderRadius: 24, borderCurve: 'continuous', backgroundColor: '#FFC229' },
  heroCopy: { flex: 1, gap: 4 },
  heroTitle: { color: '#2C2113', fontSize: 20, fontWeight: '900' },
  heroSubtitle: { color: '#6D511B', fontSize: 12, lineHeight: 17 },
  heroIcon: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.42)' },
  error: { color: colors.red, fontSize: 13, lineHeight: 19, paddingHorizontal: 4 },
  section: { gap: 12, padding: 17, borderRadius: 24, borderCurve: 'continuous', backgroundColor: colors.card, boxShadow: '0 4px 18px rgba(34,42,60,0.06)' },
  sectionTitle: { color: colors.label, fontSize: 18, fontWeight: '800' },
  field: { gap: 7 },
  fieldLabel: { color: colors.secondaryLabel, fontSize: 13, fontWeight: '600' },
  helper: { color: colors.secondaryLabel, fontSize: 13, lineHeight: 20 },
  bindingRow: { gap: 9, paddingTop: 12, borderTopColor: colors.separator, borderTopWidth: StyleSheet.hairlineWidth },
  kindChip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 12, backgroundColor: colors.cardMuted },
  kindSelected: { backgroundColor: colors.blue },
  addBinding: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: colors.blueTint },
  input: { minHeight: 48, borderRadius: 15, borderCurve: 'continuous', paddingHorizontal: 14, color: colors.label, fontSize: 16, backgroundColor: colors.cardMuted },
  multiline: { minHeight: 92, paddingTop: 13, textAlignVertical: 'top' },
  optionWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  categoryChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 14 },
  iconWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  iconChoice: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: colors.blueTint },
  iconChoiceActive: { backgroundColor: colors.blue },
  passwordHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  link: { color: colors.blue, fontSize: 13, fontWeight: '700' },
  generatorRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  lengthGroup: { flexDirection: 'row', gap: 6 },
  lengthChip: { minWidth: 38, alignItems: 'center', paddingVertical: 7, borderRadius: 12, backgroundColor: colors.cardMuted },
  lengthChipActive: { backgroundColor: '#3A2B16' },
  lengthText: { color: colors.secondaryLabel, fontWeight: '700', fontVariant: ['tabular-nums'] },
  lengthTextActive: { color: colors.white },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  switchLabel: { color: colors.secondaryLabel, fontSize: 12 },
  generateButton: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 15, backgroundColor: '#FFC229' },
  generateText: { color: '#3A2B16', fontSize: 15, fontWeight: '800' },
  saveButton: { minHeight: 54, alignItems: 'center', justifyContent: 'center', borderRadius: 18, borderCurve: 'continuous', backgroundColor: colors.blue },
  saveText: { color: colors.white, fontSize: 17, fontWeight: '800' },
});

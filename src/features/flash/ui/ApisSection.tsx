/**
 * Settings → APIs. The user's own RPC and swap APIs: named presets (prefilled URLs, paste only
 * the key) plus "+ Add custom API". Each entry has an HTTPS URL (calls, sends, fallback) and a
 * WSS URL (live block subscriptions), the chains it covers and an on/off switch. Keys are kept
 * in the phone's keychain only. The app tries these first per chain, then public nodes.
 */
import React, { useMemo, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';

import { ButtonPressAnimation } from '@/components/animations/ButtonPressAnimation';
import { Box, Stack, Text } from '@/design-system';
import { Menu } from '@/screens/SettingsSheet/components/Menu';
import { MenuContainer } from '@/screens/SettingsSheet/components/MenuContainer';
import { MenuItem } from '@/screens/SettingsSheet/components/MenuItem';
import { useTheme } from '@/theme/ThemeContext';

import { API_PRESETS, type ApiPreset } from '../core/apiPresets';
import { FLASH_CHAINS, FLASH_CHAIN_LIST, type FlashChainId } from '../core/chains';
import { testEndpoint } from '../core/rpc';
import { applyUserApis, useApiStore, userEndpoints, type UserApi } from '../data/apiStore';

type Draft = { id: string; preset: ApiPreset; name: string; https: string; wss: string; key: string; keyTouched: boolean; chains: FlashChainId[]; enabled: boolean; isNew: boolean };

const newDraft = (preset: ApiPreset): Draft => ({
  id: `api_${Date.now()}`,
  preset,
  name: preset.id === 'custom' ? '' : preset.name,
  https: preset.https,
  wss: preset.wss,
  key: '',
  keyTouched: false,
  chains: (Object.keys(preset.nets).map(Number) as FlashChainId[]).filter(id => FLASH_CHAINS[id]),
  enabled: true,
  isNew: true,
});

const draftFrom = (a: UserApi): Draft => {
  const preset = API_PRESETS.find(p => p.id === a.preset) ?? API_PRESETS[API_PRESETS.length - 1];
  return { id: a.id, preset, name: a.name, https: a.httpsUrl, wss: a.wssUrl, key: '', keyTouched: false, chains: a.chains, enabled: a.enabled, isNew: false };
};

export const ApisSection = () => {
  const { colors, isDarkMode } = useTheme();
  const apis = useApiStore(s => s.apis);
  const [draft, setDraft] = useState<Draft | null>(null);
  const input = useMemo(
    () => [styles.input, { color: colors.dark, backgroundColor: isDarkMode ? '#ffffff12' : '#0000000a' }],
    [colors.dark, isDarkMode]
  );

  const save = async () => {
    if (!draft) return;
    const name = draft.name.trim() || draft.preset.name;
    const https = draft.https.trim();
    const wss = draft.wss.trim();
    if (!https && !wss) return Alert.alert('Add a URL', 'Give at least an HTTPS or a WSS URL.');
    if (https && !/^https:\/\//i.test(https)) return Alert.alert('HTTPS URL', 'It must start with https://');
    if (wss && !/^wss:\/\//i.test(wss)) return Alert.alert('WSS URL', 'It must start with wss://');
    if (!draft.chains.length) return Alert.alert('Pick chains', 'Choose at least one chain this API covers.');
    const needsKey = (https + wss).includes('{key}') || !!draft.preset.header;
    if (needsKey && draft.isNew && !draft.key.trim()) return Alert.alert('Paste your key', `${draft.preset.name} needs your API key.`);
    const prev = apis.find(a => a.id === draft.id);
    const api: UserApi = {
      id: draft.id,
      preset: draft.preset.id,
      name,
      kind: draft.preset.kind,
      httpsUrl: https,
      wssUrl: wss,
      chains: draft.chains,
      enabled: draft.enabled,
      hasKey: prev?.hasKey ?? false,
    };
    try {
      await useApiStore.getState().save(api, draft.keyTouched || draft.isNew ? draft.key.trim() : undefined);
      await applyUserApis();
      setDraft(null);
      // Prove each ticked chain: the app only uses this API where it answers for that chain.
      const works: string[] = [];
      const fails: string[] = [];
      for (const c of api.chains) {
        const ep = userEndpoints(c, api.kind).find(e => e.id === api.id);
        if (api.kind !== 'rpc' || !ep?.https) continue;
        (await testEndpoint(ep.https, c) ? works : fails).push(FLASH_CHAINS[c].name);
      }
      Alert.alert(
        'API saved',
        api.kind !== 'rpc'
          ? `${name} is used for ${api.chains.map(c => FLASH_CHAINS[c].name).join(', ')}.`
          : `${works.length ? `Works on ${works.join(', ')}.` : 'No chain answered yet.'}${fails.length ? ` Not used on ${fails.join(', ')} (wrong chain or no answer).` : ''}`
      );
    } catch (e) {
      Alert.alert('Not saved', String((e as Error)?.message ?? e).slice(0, 160));
    }
  };

  const remove = () => {
    if (!draft) return;
    Alert.alert(`Remove ${draft.name || draft.preset.name}?`, 'Its key is deleted from this phone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          await useApiStore.getState().remove(draft.id);
          await applyUserApis();
          setDraft(null);
        },
      },
    ]);
  };

  if (draft) {
    const offered = (Object.keys(draft.preset.nets).map(Number) as FlashChainId[]).filter(id => FLASH_CHAINS[id]);
    return (
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled" testID="flash-api-form">
        <Stack space="16px">
          <Text color="label" size="20pt" weight="heavy">
            {draft.isNew ? `Add ${draft.preset.id === 'custom' ? 'custom API' : draft.preset.name}` : `Edit ${draft.name}`}
          </Text>
          {draft.isNew ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.chips}>
                {API_PRESETS.map(p => (
                  <ButtonPressAnimation key={p.id} onPress={() => setDraft(newDraft(p))} testID={`flash-api-preset-${p.id}`}>
                    <Box paddingHorizontal="10px" paddingVertical="6px" borderRadius={12} style={{ backgroundColor: p.id === draft.preset.id ? colors.appleBlue : '#8882' }}>
                      <Text color={p.id === draft.preset.id ? 'white' : 'labelSecondary'} size="13pt" weight="heavy">
                        {p.id === 'custom' ? '+ Custom' : p.name}
                      </Text>
                    </Box>
                  </ButtonPressAnimation>
                ))}
              </View>
            </ScrollView>
          ) : null}
          <Field label="Name" value={draft.name} onChange={v => setDraft({ ...draft, name: v })} style={input} placeholder={draft.preset.name} testID="flash-api-name" />
          {draft.preset.fullUrl || !draft.isNew ? (
            <>
              <Field label="HTTPS URL" hint="Calls, sends and fallback" value={draft.https} onChange={v => setDraft({ ...draft, https: v })} style={input} placeholder="https://…" testID="flash-api-https" />
              <Field label="WSS URL" hint="Live block subscriptions (optional)" value={draft.wss} onChange={v => setDraft({ ...draft, wss: v })} style={input} placeholder="wss://…" testID="flash-api-wss" />
            </>
          ) : (
            <Text color="labelTertiary" size="13pt" weight="bold">
              {`URLs are filled in for ${draft.preset.name}${draft.wss ? ' (HTTPS + WSS)' : ''}. Paste only your key.`}
            </Text>
          )}
          <Field
            label={draft.preset.header ? 'API key' : 'API key (if the URLs use one)'}
            hint={draft.isNew ? 'Kept in this phone\u2019s keychain only' : 'Leave empty to keep the saved key'}
            value={draft.key}
            onChange={v => setDraft({ ...draft, key: v, keyTouched: true })}
            style={input}
            secure
            testID="flash-api-key"
          />
          <Text color="label" size="15pt" weight="heavy">
            Chains
          </Text>
          <View style={styles.chips}>
            {offered.map(id => {
              const on = draft.chains.includes(id);
              return (
                <ButtonPressAnimation key={id} onPress={() => setDraft({ ...draft, chains: on ? draft.chains.filter(c => c !== id) : [...draft.chains, id] })}>
                  <Box paddingHorizontal="10px" paddingVertical="6px" borderRadius={12} style={{ backgroundColor: on ? FLASH_CHAINS[id].color : '#8882' }}>
                    <Text color={on ? 'white' : 'labelSecondary'} size="13pt" weight="heavy">
                      {`${on ? '✓ ' : ''}${FLASH_CHAINS[id].short}`}
                    </Text>
                  </Box>
                </ButtonPressAnimation>
              );
            })}
          </View>
          <View style={styles.rowBetween}>
            <Text color="label" size="15pt" weight="heavy">
              On
            </Text>
            <Switch value={draft.enabled} onValueChange={v => setDraft({ ...draft, enabled: v })} />
          </View>
          <ButtonPressAnimation onPress={save} testID="flash-api-save">
            <View style={[styles.button, { backgroundColor: colors.appleBlue }]}>
              <Text color="white" size="17pt" weight="heavy" align="center">
                Save
              </Text>
            </View>
          </ButtonPressAnimation>
          {!draft.isNew ? (
            <ButtonPressAnimation onPress={remove}>
              <Text color={{ custom: '#FA423C' }} size="15pt" weight="heavy" align="center">
                Remove
              </Text>
            </ButtonPressAnimation>
          ) : null}
          <ButtonPressAnimation onPress={() => setDraft(null)}>
            <Text color="labelTertiary" size="15pt" weight="heavy" align="center">
              Cancel
            </Text>
          </ButtonPressAnimation>
        </Stack>
      </ScrollView>
    );
  }

  return (
    <MenuContainer testID="flash-apis">
      <Menu description="Your own RPC and swap APIs are tried first on each chain; public nodes are the fallback. Keys stay in this phone's keychain.">
        {apis.length === 0 ? (
          <MenuItem size={52} testID="flash-apis-empty" titleComponent={<MenuItem.Title text="No APIs yet: using public nodes" />} />
        ) : (
          apis.map(a => (
            <MenuItem
              key={a.id}
              testID={`flash-api-item-${a.preset}`}
              size={60}
              onPress={() => setDraft(draftFrom(a))}
              titleComponent={<MenuItem.Title text={a.name} />}
              labelComponent={<MenuItem.Label text={`${a.chains.map(c => FLASH_CHAINS[c]?.short ?? c).join(' · ')}${a.wssUrl ? ' · WSS' : ''}${a.hasKey ? ' · key saved' : ''}`} />}
              rightComponent={<Switch value={a.enabled} onValueChange={v => useApiStore.getState().toggle(a.id, v)} />}
            />
          ))
        )}
      </Menu>
      <Menu description={`Presets: ${API_PRESETS.filter(p => p.id !== 'custom').map(p => p.name).join(', ')}. Chains: ${FLASH_CHAIN_LIST.map(c => c.name).join(', ')}.`}>
        <MenuItem
          size={52}
          leftComponent={<MenuItem.TextIcon icon="➕" isEmoji />}
          onPress={() => setDraft(newDraft(API_PRESETS[0]))}
          testID="flash-api-add"
          titleComponent={<MenuItem.Title text="Add API" />}
        />
        <MenuItem
          size={52}
          leftComponent={<MenuItem.TextIcon icon="🛠" isEmoji />}
          onPress={() => setDraft(newDraft(API_PRESETS[API_PRESETS.length - 1]))}
          testID="flash-api-add-custom"
          titleComponent={<MenuItem.Title text="Add custom API" />}
        />
      </Menu>
    </MenuContainer>
  );
};

function Field({
  label,
  hint,
  value,
  onChange,
  style,
  placeholder,
  secure,
  testID,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  style: object;
  placeholder?: string;
  secure?: boolean;
  testID?: string;
}) {
  return (
    <Stack space="8px">
      <Text color="label" size="15pt" weight="heavy">
        {label}
      </Text>
      {hint ? (
        <Text color="labelQuaternary" size="13pt" weight="bold">
          {hint}
        </Text>
      ) : null}
      <TextInput
        testID={testID}
        style={style}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor="#8888"
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry={secure}
      />
    </Stack>
  );
}

const styles = StyleSheet.create({
  form: { padding: 20, paddingBottom: 80 },
  input: { height: 44, borderRadius: 12, paddingHorizontal: 12, fontSize: 15 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  button: { height: 48, borderRadius: 24, justifyContent: 'center' },
});

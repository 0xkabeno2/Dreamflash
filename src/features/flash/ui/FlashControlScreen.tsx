import { useState } from 'react';
import { Alert, ScrollView, StyleSheet, Switch, TextInput } from 'react-native';

import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GenericCard } from '@/components/cards/GenericCard';
import { TintButton } from '@/components/cards/reusables/TintButton';
import { Inline, Stack, Text, useColorMode } from '@/design-system';
import { SPORTS_BACKGROUND_COLOR_DARK, SPORTS_BACKGROUND_COLOR_LIGHT } from '@/features/sports/ui/colors';
import { useTabBarOffset } from '@/hooks/useTabBarOffset';

import { FLASH_CHAIN_LIST, type FlashChainId } from '../core/chains';
import { useFlashStore } from '../data/flashStore';

function Row({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Inline alignHorizontal="justify" alignVertical="center">
      <Stack space="6px">
        <Text color="label" size="17pt" weight="heavy">
          {label}
        </Text>
        {hint ? (
          <Text color="labelQuaternary" size="13pt" weight="bold">
            {hint}
          </Text>
        ) : null}
      </Stack>
      <Switch value={value} onValueChange={onChange} />
    </Inline>
  );
}

/**
 * Discover tab → Dreamflash control: mode, auto-fire, kill switch, chains, limits and the VPS link.
 */
export function FlashControlScreen() {
  const { top } = useSafeAreaInsets();
  const bottom = useTabBarOffset();
  const { isDarkMode } = useColorMode();
  const s = useFlashStore();
  const [minProfit, setMinProfit] = useState(String(s.minProfitUsd));
  const [rent, setRent] = useState(s.rentGoalUsd ? String(s.rentGoalUsd) : '');
  const inputStyle = [styles.input, { color: isDarkMode ? '#fff' : '#000', backgroundColor: isDarkMode ? '#ffffff12' : '#0000000a' }];

  const toggleChain = (id: FlashChainId, on: boolean) => {
    const next = on ? [...new Set([...s.enabledChains, id])] : s.enabledChains.filter(c => c !== id);
    s.set({ enabledChains: next.length ? next : [8453] });
  };

  return (
    <ScrollView
      style={{ backgroundColor: isDarkMode ? SPORTS_BACKGROUND_COLOR_DARK : SPORTS_BACKGROUND_COLOR_LIGHT }}
      contentContainerStyle={[styles.content, { paddingTop: top + 16, paddingBottom: bottom + 40 }]}
      keyboardShouldPersistTaps="handled"
    >
      <Stack space="20px">
        <Text color="label" size="30pt" weight="heavy">
          Control
        </Text>

        <GenericCard type="stretch">
          <Stack space="16px">
            <Row
              label="Kill switch"
              hint="Stops all scanning and firing on this phone"
              value={s.killSwitch}
              onChange={v => s.set({ killSwitch: v, autoFire: v ? false : s.autoFire })}
            />
            <Row label="Auto-fire while open" hint="Fires liquidatable deals above your minimum" value={s.autoFire} onChange={v => s.set({ autoFire: v })} />
            <Inline alignHorizontal="justify" alignVertical="center">
              <Stack space="6px">
                <Text color="label" size="17pt" weight="heavy">
                  Mode
                </Text>
                <Text color="labelQuaternary" size="13pt" weight="bold">
                  Live unlocks after paper mode passes
                </Text>
              </Stack>
              <Text color="label" size="17pt" weight="heavy">
                {s.mode === 'paper' ? 'Paper' : 'Live'}
              </Text>
            </Inline>
          </Stack>
        </GenericCard>

        <GenericCard type="stretch">
          <Stack space="16px">
            <Text color="labelTertiary" size="13pt" weight="bold">
              Chains (phone feed)
            </Text>
            {FLASH_CHAIN_LIST.map(c => (
              <Row key={c.id} label={c.name} value={s.enabledChains.includes(c.id)} onChange={v => toggleChain(c.id, v)} />
            ))}
          </Stack>
        </GenericCard>

        <GenericCard type="stretch">
          <Stack space="12px">
            <Text color="labelTertiary" size="13pt" weight="bold">
              Settings
            </Text>
            <Text color="label" size="15pt" weight="heavy">
              Minimum profit per fire (USD)
            </Text>
            <TextInput style={inputStyle} keyboardType="decimal-pad" value={minProfit} onChangeText={setMinProfit} />
            <Text color="label" size="15pt" weight="heavy">
              Monthly rent goal (USD)
            </Text>
            <TextInput style={inputStyle} keyboardType="decimal-pad" value={rent} placeholder="e.g. 20" onChangeText={setRent} />
            <TintButton
              height={44}
              onPress={() => {
                const m = Number(minProfit);
                const r = Number(rent || 0);
                s.set({ minProfitUsd: Number.isFinite(m) && m >= 0 ? m : 1, rentGoalUsd: Number.isFinite(r) && r >= 0 ? r : 0 });
                Alert.alert('Saved');
              }}
            >
              Save
            </TintButton>
          </Stack>
        </GenericCard>

        <GenericCard type="stretch">
          <Stack space="12px">
            <Text color="labelTertiary" size="13pt" weight="bold">
              VPS bot
            </Text>
            <Text color="label" size="17pt" weight="heavy">
              Not connected
            </Text>
            <Text color="labelQuaternary" size="13pt" weight="bold">
              The VPS runs its own feed 24/7. Linking it here comes after the app is finished.
            </Text>
          </Stack>
        </GenericCard>

        <TintButton
          height={44}
          onPress={() =>
            Alert.alert('Clear paper results?', 'Live results are kept.', [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Clear', style: 'destructive', onPress: () => s.clearPaper() },
            ])
          }
        >
          Clear paper results
        </TintButton>
      </Stack>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20 },
  input: { height: 44, borderRadius: 12, paddingHorizontal: 14, fontSize: 17, fontWeight: '700' },
});

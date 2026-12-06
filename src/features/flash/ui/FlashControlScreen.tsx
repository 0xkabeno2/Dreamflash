import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Switch, TextInput } from 'react-native';

import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GenericCard } from '@/components/cards/GenericCard';
import { TintButton } from '@/components/cards/reusables/TintButton';
import { AccentColorProvider, Box, Inline, Stack, Text, useColorMode } from '@/design-system';
import { SPORTS_BACKGROUND_COLOR_DARK, SPORTS_BACKGROUND_COLOR_LIGHT } from '@/features/sports/ui/colors';
import { useAccountAccentColor } from '@/hooks/useAccountAccentColor';
import { useTabBarOffset } from '@/hooks/useTabBarOffset';

import { FLASH_CHAINS, FLASH_CHAIN_LIST, type FlashChainId } from '../core/chains';
import { useFlashStore } from '../data/flashStore';
import { vps, vpsToken, type VpsFill, type VpsStatus } from '../vps/vpsClient';
import { usd } from './FlashDealCard';

const GREEN = '#1DB954';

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

function Line({ left, right, color }: { left: string; right: string; color?: string }) {
  return (
    <Inline alignHorizontal="justify">
      <Text color="labelSecondary" size="15pt" weight="bold">
        {left}
      </Text>
      <Text color={color ? { custom: color } : 'label'} size="15pt" weight="heavy">
        {right}
      </Text>
    </Inline>
  );
}

function ago(ts?: number) {
  if (!ts) return '—';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

function uptime(sec?: number) {
  if (!sec) return '—';
  const h = Math.floor(sec / 3600);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${Math.floor((sec % 3600) / 60)}m`;
}

/** VPS control center: connect, turn the bot on/off, and see balances, wins and losses. */
function VpsCenter({ inputStyle }: { inputStyle: object }) {
  const vpsUrl = useFlashStore(s => s.vpsUrl);
  const setStore = useFlashStore(s => s.set);
  const [url, setUrl] = useState(vpsUrl);
  const [token, setToken] = useState('');
  const [status, setStatus] = useState<VpsStatus | null>(null);
  const [fills, setFills] = useState<VpsFill[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!vpsUrl) return;
    try {
      const [st, fl] = await Promise.all([vps.status(vpsUrl), vps.fills(vpsUrl).catch(() => [] as VpsFill[])]);
      setStatus(st);
      setFills(fl);
      setError(null);
    } catch (e) {
      setStatus(null);
      setError(String((e as Error)?.message ?? e).slice(0, 80));
    }
  }, [vpsUrl]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 20_000);
    return () => clearInterval(t);
  }, [refresh]);

  const connect = () => {
    setStore({ vpsUrl: url.trim() });
    if (token.trim()) vpsToken.set(token.trim());
    setToken('');
  };

  const toggle = async () => {
    if (!status) return;
    setBusy(true);
    try {
      setStatus(await vps.control(vpsUrl, status.running ? 'stop' : 'start'));
    } catch (e) {
      Alert.alert('VPS did not respond', String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  const online = !!status?.online;
  return (
    <Stack space="20px">
      <GenericCard type="stretch">
        <Stack space="14px">
          <Text color="labelTertiary" size="13pt" weight="bold">
            VPS bot
          </Text>
          <Inline alignHorizontal="justify" alignVertical="center">
            <Text color="label" size="22pt" weight="heavy">
              {!vpsUrl ? 'Not connected' : online ? (status?.running ? 'Running' : 'Stopped') : 'Offline'}
            </Text>
            <Box style={[styles.dot, { backgroundColor: online ? (status?.running ? GREEN : '#F5A623') : '#888' }]} />
          </Inline>
          {error && vpsUrl ? (
            <Text color="labelQuaternary" size="13pt" weight="bold">
              {error}
            </Text>
          ) : null}
          {online ? (
            <>
              <Line left="Uptime" right={uptime(status?.uptimeSec)} />
              <Line left="Last scan" right={ago(status?.lastScanAt)} />
              <Line left="Positions watched" right={String(status?.watching ?? 0)} />
              {status?.wallet ? <Line left="Gas wallet" right={`${status.wallet.slice(0, 6)}…${status.wallet.slice(-4)}`} /> : null}
              <TintButton height={44} onPress={busy ? () => undefined : toggle}>
                {busy ? '…' : status?.running ? 'Stop bot' : 'Start bot'}
              </TintButton>
            </>
          ) : null}
        </Stack>
      </GenericCard>

      {online ? (
        <GenericCard type="stretch">
          <Stack space="12px">
            <Text color="labelTertiary" size="13pt" weight="bold">
              VPS results
            </Text>
            <Line left="Won" right={String(status?.wins ?? 0)} color={GREEN} />
            <Line left="Lost (gas only)" right={String(status?.losses ?? 0)} />
            <Line left="Profit sent to phone wallet" right={usd(status?.profitUsd ?? 0)} color={GREEN} />
            <Line left="Gas spent" right={usd(status?.gasSpentUsd ?? 0)} />
            <Text color="labelTertiary" size="13pt" weight="bold">
              Gas balances
            </Text>
            {FLASH_CHAIN_LIST.map(c => {
              const b = status?.balances?.[String(c.id)];
              return <Line key={c.id} left={c.name} right={b === undefined ? '—' : `${b.toFixed(5)} ETH`} />;
            })}
          </Stack>
        </GenericCard>
      ) : null}

      {online && fills.length ? (
        <Stack space="10px">
          <Text color="labelTertiary" size="15pt" weight="heavy">
            VPS firings
          </Text>
          {fills.slice(0, 20).map(f => (
            <Box key={f.id} paddingVertical="6px">
              <Inline alignHorizontal="justify">
                <Text color="label" size="15pt" weight="bold">{`${f.pair} · ${FLASH_CHAINS[f.chainId]?.short ?? f.chainId}`}</Text>
                <Text color={f.ok ? { custom: GREEN } : 'labelTertiary'} size="15pt" weight="heavy">
                  {f.ok ? `+${usd(f.profitUsd)}` : `-${usd(f.gasUsd)}`}
                </Text>
              </Inline>
              <Text color="labelQuaternary" size="13pt" weight="bold">{`${new Date(f.at).toLocaleString()}${f.note ? ` · ${f.note}` : ''}`}</Text>
            </Box>
          ))}
        </Stack>
      ) : null}

      <GenericCard type="stretch">
        <Stack space="12px">
          <Text color="labelTertiary" size="13pt" weight="bold">
            Connect VPS
          </Text>
          <TextInput
            style={inputStyle}
            autoCapitalize="none"
            autoCorrect={false}
            value={url}
            placeholder="bot.example.com"
            placeholderTextColor="#8888"
            onChangeText={setUrl}
          />
          <TextInput
            style={inputStyle}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            value={token}
            placeholder={vpsToken.get() ? 'Access token saved' : 'Access token'}
            placeholderTextColor="#8888"
            onChangeText={setToken}
          />
          <TintButton height={44} onPress={connect}>
            {vpsUrl ? 'Update' : 'Connect'}
          </TintButton>
        </Stack>
      </GenericCard>
    </Stack>
  );
}

/**
 * Discover tab → Dreamflash Control: the VPS control center first, then this phone's own settings.
 */
export function FlashControlScreen() {
  const { top } = useSafeAreaInsets();
  const bottom = useTabBarOffset();
  const { isDarkMode } = useColorMode();
  const { accentColor } = useAccountAccentColor();
  const s = useFlashStore();
  const [minProfit, setMinProfit] = useState(String(s.minProfitUsd));
  const [rent, setRent] = useState(s.rentGoalUsd ? String(s.rentGoalUsd) : '');
  const inputStyle = [styles.input, { color: isDarkMode ? '#fff' : '#000', backgroundColor: isDarkMode ? '#ffffff12' : '#0000000a' }];

  const toggleChain = (id: FlashChainId, on: boolean) => {
    const next = on ? [...new Set([...s.enabledChains, id])] : s.enabledChains.filter(c => c !== id);
    s.set({ enabledChains: next.length ? next : [8453] });
  };

  return (
    <AccentColorProvider color={accentColor}>
      <ScrollView
        testID="flash-control-screen"
        style={{ backgroundColor: isDarkMode ? SPORTS_BACKGROUND_COLOR_DARK : SPORTS_BACKGROUND_COLOR_LIGHT }}
        contentContainerStyle={[styles.content, { paddingTop: top + 16, paddingBottom: bottom + 40 }]}
        keyboardShouldPersistTaps="handled"
      >
        <Stack space="20px">
          <Text color="label" size="30pt" weight="heavy">
            Control
          </Text>

          <VpsCenter inputStyle={inputStyle} />

          <GenericCard type="stretch">
            <Stack space="16px">
              <Text color="labelTertiary" size="13pt" weight="bold">
                This phone
              </Text>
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
                    Live unlocks after the contract is deployed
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
    </AccentColorProvider>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20 },
  input: { height: 44, borderRadius: 12, paddingHorizontal: 14, fontSize: 17, fontWeight: '700' },
  dot: { width: 12, height: 12, borderRadius: 6 },
});

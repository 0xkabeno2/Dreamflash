import { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';

import { ButtonPressAnimation } from '@/components/animations/ButtonPressAnimation';
import { GenericCard } from '@/components/cards/GenericCard';
import { TintButton } from '@/components/cards/reusables/TintButton';
import { AccentColorProvider, Box, Inline, Stack, Text } from '@/design-system';
import { useAccountAccentColor } from '@/hooks/useAccountAccentColor';
import { useAccountAddress } from '@/state/wallets/walletsStore';

import { FLASH_CHAINS, FLASH_CHAIN_LIST, FLASH_EVM_CHAINS, type FlashChainId, type FlashEvmChainId } from '../core/chains';
import { deployExecutor, estimateDeployUsd, hasBytecode, verifyExecutor } from '../core/executor';
import { useFlashStore } from '../data/flashStore';
import { usd } from './FlashDealCard';

const num = (v: string, fallback: number) => {
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

function Field({ label, hint, value, onChange, inputStyle, testID }: { label: string; hint?: string; value: string; onChange: (v: string) => void; inputStyle: object; testID?: string }) {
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
      <TextInput testID={testID} style={inputStyle} keyboardType="decimal-pad" value={value} onChangeText={onChange} />
    </Stack>
  );
}

function Toggle({ label, hint, value, onChange, testID }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void; testID?: string }) {
  // Text takes the free width and wraps; the switch keeps its own width on the right.
  return (
    <View style={toggleStyles.row}>
      <View style={toggleStyles.text}>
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
      </View>
      <Switch testID={testID} value={value} onValueChange={onChange} />
    </View>
  );
}

const toggleStyles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  text: { flex: 1, minWidth: 0 },
});

/**
 * The user's fire rules, one chain at a time. The scan ignores these and always shows every
 * chain's real deals; these only decide whether, how big and when a deal is fired.
 */
export function BorrowSettingsCard({ inputStyle }: { inputStyle: object }) {
  const [chainId, setChainId] = useState<FlashChainId>(8453);
  const borrow = useFlashStore(s => s.borrow);
  const rules = useFlashStore.getState().rules(chainId);
  const [form, setForm] = useState({ amount: '', minProfit: '', maxGas: '', slippage: '' });
  const [advanced, setAdvanced] = useState(false);

  useEffect(() => {
    setForm({
      amount: String(rules.borrowUsd),
      minProfit: String(rules.minProfitUsd),
      maxGas: String(rules.maxGasUsd),
      slippage: String(rules.slippagePct),
    });
  }, [chainId, borrow]); // eslint-disable-line react-hooks/exhaustive-deps

  const setBorrow = useFlashStore.getState().setBorrow;
  const save = () => {
    const amount = num(form.amount, rules.borrowUsd);
    setBorrow(chainId, {
      borrowUsd: amount > 0 ? amount : rules.borrowUsd,
      minProfitUsd: num(form.minProfit, rules.minProfitUsd),
      maxGasUsd: num(form.maxGas, rules.maxGasUsd),
      slippagePct: Math.min(5, num(form.slippage, rules.slippagePct)),
    });
    Alert.alert('Saved', `${FLASH_CHAINS[chainId].name} borrowing rules updated. Deals are re-quoted at your borrow amount when fired.`);
  };

  const { accentColor } = useAccountAccentColor();
  return (
    <AccentColorProvider color={accentColor}>
    <GenericCard type="stretch" testID="flash-borrow-settings">
      <Stack space="16px">
        <Text color="labelTertiary" size="13pt" weight="bold">
          Borrowing settings
        </Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <Inline space="8px" wrap={false}>
            {FLASH_CHAIN_LIST.map(c => (
              <ButtonPressAnimation key={c.id} onPress={() => setChainId(c.id)} testID={`flash-borrow-chain-${c.short}`}>
                <Box
                  paddingHorizontal="10px"
                  paddingVertical="6px"
                  borderRadius={12}
                  style={{ backgroundColor: c.id === chainId ? c.color : '#8882' }}
                >
                  <Text color={c.id === chainId ? 'white' : 'labelSecondary'} size="13pt" weight="heavy">
                    {c.short}
                  </Text>
                </Box>
              </ButtonPressAnimation>
            ))}
          </Inline>
        </ScrollView>
        <Toggle label={`Trade on ${FLASH_CHAINS[chainId].name}`} hint="Allow firing here. The scan always runs." value={rules.enabled} onChange={v => setBorrow(chainId, { enabled: v })} testID="flash-trade-toggle" />
        <Toggle label="Auto-fire" hint="Fire deals that pass every rule while the app is open" value={rules.autoFire} onChange={v => setBorrow(chainId, { autoFire: v })} testID="flash-autofire-toggle" />
        <Field label="Borrow amount (USD)" hint="Flash loan size when firing, any amount (e.g. 100000). Profit is re-quoted at this size first." value={form.amount} onChange={v => setForm(f => ({ ...f, amount: v }))} inputStyle={inputStyle} testID="flash-borrow-amount" />
        <Field label="Minimum profit (USD)" hint="The contract reverts below this, so only gas is at risk" value={form.minProfit} onChange={v => setForm(f => ({ ...f, minProfit: v }))} inputStyle={inputStyle} />
        <Field label="Max gas per trade (USD)" value={form.maxGas} onChange={v => setForm(f => ({ ...f, maxGas: v }))} inputStyle={inputStyle} />
        <ButtonPressAnimation onPress={() => setAdvanced(a => !a)} testID="flash-borrow-advanced">
          <Text color="labelTertiary" size="15pt" weight="heavy">
            {advanced ? 'Advanced ▾' : 'Advanced ▸'}
          </Text>
        </ButtonPressAnimation>
        {advanced ? <Field label="Slippage buffer (%)" value={form.slippage} onChange={v => setForm(f => ({ ...f, slippage: v }))} inputStyle={inputStyle} /> : null}
        <TintButton height={44} onPress={save} testID="flash-borrow-save">
          Save rules
        </TintButton>
      </Stack>
    </GenericCard>
    </AccentColorProvider>
  );
}

/** Deploy (once) or attach the ownerless executor on each EVM chain. */
export function ExecutorsCard({ inputStyle }: { inputStyle: object }) {
  const address = useAccountAddress();
  const executors = useFlashStore(s => s.executors);
  const [busy, setBusy] = useState<FlashEvmChainId | null>(null);
  const [paste, setPaste] = useState('');

  const deploy = async (chainId: FlashEvmChainId) => {
    if (!address) return Alert.alert('No wallet', 'Import a wallet first.');
    if (!hasBytecode()) return Alert.alert('Not in this build', 'This build has no executor bytecode.');
    const name = FLASH_CHAINS[chainId].name;
    setBusy(chainId);
    let cost = 0;
    try {
      cost = await estimateDeployUsd(chainId, address);
    } catch {
      setBusy(null);
      return Alert.alert('Cannot deploy yet', `Your wallet needs a little ${FLASH_CHAINS[chainId].nativeSymbol} on ${name} for gas.`);
    }
    setBusy(null);
    Alert.alert(`Deploy on ${name}?`, `One-time contract deploy from your wallet. Estimated gas: ${usd(cost)}. No other funds move.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Deploy',
        onPress: async () => {
          setBusy(chainId);
          try {
            const at = await deployExecutor(chainId, address);
            useFlashStore.getState().set({ executors: { ...useFlashStore.getState().executors, [chainId]: at } });
            Alert.alert('Deployed', `${name} executor live at ${at}`);
          } catch (e) {
            Alert.alert('Deploy failed', String((e as Error)?.message ?? e).slice(0, 160));
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  };

  const attach = async () => {
    const at = paste.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(at)) return Alert.alert('Not an address');
    for (const id of FLASH_EVM_CHAINS) {
      if (await verifyExecutor(id, at)) {
        useFlashStore.getState().set({ executors: { ...useFlashStore.getState().executors, [id]: at } });
        setPaste('');
        return Alert.alert('Attached', `Using ${at} on ${FLASH_CHAINS[id].name}.`);
      }
    }
    Alert.alert('Not found', 'That address is not a Dreamflash executor on any chain.');
  };

  const { accentColor } = useAccountAccentColor();
  return (
    <AccentColorProvider color={accentColor}>
    <GenericCard type="stretch" testID="flash-executors">
      <Stack space="12px">
        <Text color="labelTertiary" size="13pt" weight="bold">
          Executors (one-time deploy per chain)
        </Text>
        {FLASH_EVM_CHAINS.map(id => {
          const at = executors[id];
          return (
            <Inline key={id} alignHorizontal="justify" alignVertical="center">
              <Stack space="6px">
                <Text color="label" size="17pt" weight="heavy">
                  {FLASH_CHAINS[id].name}
                </Text>
                <Text color="labelQuaternary" size="13pt" weight="bold">
                  {at ? `${at.slice(0, 8)}…${at.slice(-6)}` : 'Not deployed'}
                </Text>
              </Stack>
              {at ? (
                <Text color={{ custom: '#1DB954' }} size="15pt" weight="heavy">
                  Live
                </Text>
              ) : (
                <ButtonPressAnimation onPress={() => deploy(id)} disabled={busy !== null}>
                  <Text color="accent" size="15pt" weight="heavy">
                    {busy === id ? '…' : 'Deploy'}
                  </Text>
                </ButtonPressAnimation>
              )}
            </Inline>
          );
        })}
        <Text color="labelQuaternary" size="13pt" weight="bold">
          Already have one? Paste its address.
        </Text>
        <TextInput style={inputStyle} autoCapitalize="none" autoCorrect={false} value={paste} placeholder="0x…" placeholderTextColor="#8888" onChangeText={setPaste} />
        <TintButton height={44} onPress={attach}>
          Attach executor
        </TintButton>
      </Stack>
    </GenericCard>
    </AccentColorProvider>
  );
}

export function RentCard({ inputStyle }: { inputStyle: object }) {
  const rentGoalUsd = useFlashStore(s => s.rentGoalUsd);
  const [rent, setRent] = useState(rentGoalUsd ? String(rentGoalUsd) : '');
  const { accentColor } = useAccountAccentColor();
  return (
    <AccentColorProvider color={accentColor}>
    <GenericCard type="stretch">
      <Stack space="12px">
        <Field label="Monthly rent goal (USD)" value={rent} onChange={setRent} inputStyle={inputStyle} />
        <TintButton
          height={44}
          onPress={() => {
            useFlashStore.getState().set({ rentGoalUsd: num(rent || '0', 0) });
            Alert.alert('Saved');
          }}
        >
          Save
        </TintButton>
      </Stack>
    </GenericCard>
    </AccentColorProvider>
  );
}

export { Toggle };

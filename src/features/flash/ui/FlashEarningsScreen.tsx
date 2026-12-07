import { useMemo } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';

import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GenericCard } from '@/components/cards/GenericCard';
import { TintButton } from '@/components/cards/reusables/TintButton';
import { AccentColorProvider, Inline, Stack, Text, useColorMode } from '@/design-system';
import { SPORTS_BACKGROUND_COLOR_DARK, SPORTS_BACKGROUND_COLOR_LIGHT } from '@/features/sports/ui/colors';
import { useAccountAccentColor } from '@/hooks/useAccountAccentColor';
import { useTabBarOffset } from '@/hooks/useTabBarOffset';
import { setClipboard } from '@/hooks/useClipboard';

import { FLASH_CHAINS, FLASH_CHAIN_LIST } from '../core/chains';
import { earningsSummary, useFlashStore } from '../data/flashStore';
import { usd } from './FlashDealCard';
import { useGasBalances } from './useGasBalances';

const GREEN = '#1DB954';
const pnlColor = (n: number) => (n > 0 ? { custom: GREEN } : n < 0 ? { custom: '#FA423C' } : ('label' as const));
const signed = (n: number) => `${n > 0 ? '+' : ''}${usd(n)}`;

/**
 * Earnings: PnL from every trade (overall and per chain), rent progress, and the gas balance on
 * each chain. The individual trades live in Activity (the clock on the wallet screen).
 */
export function FlashEarningsScreen() {
  const { top } = useSafeAreaInsets();
  const bottom = useTabBarOffset();
  const { isDarkMode } = useColorMode();
  const { accentColor } = useAccountAccentColor();
  const fills = useFlashStore(s => s.fills);
  const rentGoalUsd = useFlashStore(s => s.rentGoalUsd);
  const summary = useMemo(() => earningsSummary(fills), [fills]);
  const { address, solAddress, balances } = useGasBalances();
  const rentProgress = rentGoalUsd > 0 ? Math.max(0, Math.min(1, summary.month / rentGoalUsd)) : 0;

  return (
    <AccentColorProvider color={accentColor}>
      <ScrollView
        testID="flash-earnings-screen"
        style={{ backgroundColor: isDarkMode ? SPORTS_BACKGROUND_COLOR_DARK : SPORTS_BACKGROUND_COLOR_LIGHT }}
        contentContainerStyle={[styles.content, { paddingTop: top + 16, paddingBottom: bottom + 40 }]}
      >
        <Stack space="20px">
          <Text color="label" size="30pt" weight="heavy">
            Earnings
          </Text>

          <GenericCard type="stretch" testID="flash-pnl-card">
            <Stack space="16px">
              <Text color="labelTertiary" size="13pt" weight="bold">
                PnL · last 24 hours
              </Text>
              <Text color={pnlColor(summary.today)} size="34pt" weight="heavy">
                {signed(summary.today)}
              </Text>
              <Inline space="16px">
                <Text color="labelSecondary" size="15pt" weight="bold">{`30d ${signed(summary.month)}`}</Text>
                <Text color="labelSecondary" size="15pt" weight="bold">{`All ${signed(summary.total)}`}</Text>
              </Inline>
              <Text color="labelQuaternary" size="13pt" weight="bold">
                {`${summary.trades} trades · ${summary.wins} filled · ${summary.misses} reverted · gas ${usd(summary.gasSpent)}`}
              </Text>
            </Stack>
          </GenericCard>

          <GenericCard type="stretch" testID="flash-pnl-chains">
            <Stack space="12px">
              <Text color="labelTertiary" size="13pt" weight="bold">
                PnL by chain (all time, after gas)
              </Text>
              {summary.perChain.map(c => (
                <Inline key={c.chainId} alignHorizontal="justify" alignVertical="center">
                  <Inline space="8px" alignVertical="center">
                    <View style={[styles.dot, { backgroundColor: FLASH_CHAINS[c.chainId].color }]} />
                    <Text color="label" size="17pt" weight="heavy">
                      {FLASH_CHAINS[c.chainId].name}
                    </Text>
                    <Text color="labelQuaternary" size="13pt" weight="bold">
                      {`${c.trades} trades`}
                    </Text>
                  </Inline>
                  <Text color={pnlColor(c.total)} size="17pt" weight="heavy">
                    {signed(c.total)}
                  </Text>
                </Inline>
              ))}
            </Stack>
          </GenericCard>

          <GenericCard type="stretch">
            <Stack space="12px">
              <Text color="labelTertiary" size="13pt" weight="bold">
                Rent progress (30 days)
              </Text>
              {rentGoalUsd > 0 ? (
                <>
                  <Text color="label" size="20pt" weight="heavy">{`${usd(summary.month)} of ${usd(rentGoalUsd)}`}</Text>
                  <View style={[styles.track, { backgroundColor: isDarkMode ? '#ffffff14' : '#0000000d' }]}>
                    <View style={[styles.fill, { width: `${rentProgress * 100}%` }]} />
                  </View>
                </>
              ) : (
                <Text color="labelSecondary" size="15pt" weight="bold">
                  Set your monthly rent in Control to track it here.
                </Text>
              )}
            </Stack>
          </GenericCard>

          <GenericCard type="stretch" testID="flash-balances">
            <Stack space="12px">
              <Text color="labelTertiary" size="13pt" weight="bold">
                Flash Wallet · pays gas, receives profit
              </Text>
              <Text color="labelSecondary" size="13pt" weight="bold" numberOfLines={1}>
                {address ? `EVM ${address.slice(0, 6)}…${address.slice(-4)}` : 'No wallet'}
                {solAddress ? `   ·   SOL ${solAddress.slice(0, 4)}…${solAddress.slice(-4)}` : ''}
              </Text>
              {FLASH_CHAIN_LIST.map(c => {
                const b = balances[c.id];
                const missingSol = c.kind === 'solana' && !solAddress;
                return (
                  <Inline key={c.id} alignHorizontal="justify">
                    <Text color="label" size="17pt" weight="heavy">
                      {c.name}
                    </Text>
                    <Text color={missingSol ? 'labelQuaternary' : 'label'} size="17pt" weight="heavy">
                      {missingSol ? 'Set up in Wallets' : b === undefined ? '—' : `${b.toFixed(c.kind === 'solana' ? 4 : 5)} ${c.nativeSymbol}`}
                    </Text>
                  </Inline>
                );
              })}
              <TintButton
                height={44}
                onPress={() => {
                  if (!address) return;
                  setClipboard(address);
                  Alert.alert('Address copied', `${address}\n\nSend a little gas to it on each chain you trade (ETH on Base, Arbitrum and Ethereum; BNB on BNB Chain). Solana uses the SOL address in Wallets.`);
                }}
                testID="flash-fund-wallet"
              >
                Fund Wallet
              </TintButton>
            </Stack>
          </GenericCard>
        </Stack>
      </ScrollView>
    </AccentColorProvider>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20 },
  track: { height: 10, borderRadius: 5, overflow: 'hidden' },
  fill: { height: 10, borderRadius: 5, backgroundColor: GREEN },
  dot: { width: 10, height: 10, borderRadius: 5 },
});

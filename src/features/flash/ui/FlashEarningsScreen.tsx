import { useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GenericCard } from '@/components/cards/GenericCard';
import { TintButton } from '@/components/cards/reusables/TintButton';
import { AccentColorProvider, Box, Inline, Stack, Text, useColorMode } from '@/design-system';
import { SPORTS_BACKGROUND_COLOR_DARK, SPORTS_BACKGROUND_COLOR_LIGHT } from '@/features/sports/ui/colors';
import { useAccountAccentColor } from '@/hooks/useAccountAccentColor';
import { useTabBarOffset } from '@/hooks/useTabBarOffset';
import { navigate } from '@/navigation/Navigation';
import Routes from '@/navigation/routesNames';

import { FLASH_CHAINS, FLASH_CHAIN_LIST } from '../core/chains';
import { earningsSummary, useFlashStore } from '../data/flashStore';
import { usd } from './FlashDealCard';
import { useGasBalances } from './useGasBalances';

/**
 * Earnings: profit, rent progress and the Flash Wallet (gas per chain).
 */
export function FlashEarningsScreen() {
  const { top } = useSafeAreaInsets();
  const bottom = useTabBarOffset();
  const { isDarkMode } = useColorMode();
  const { accentColor } = useAccountAccentColor();
  const fills = useFlashStore(s => s.fills);
  const rentGoalUsd = useFlashStore(s => s.rentGoalUsd);
  const summary = useMemo(() => earningsSummary(fills), [fills]);
  const { address, balances } = useGasBalances();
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

        <GenericCard type="stretch">
          <Stack space="16px">
            <Text color="labelTertiary" size="13pt" weight="bold">
              Last 24 hours
            </Text>
            <Text color="label" size="34pt" weight="heavy">
              {usd(summary.today)}
            </Text>
            <Inline space="16px">
              <Text color="labelSecondary" size="15pt" weight="bold">{`30d ${usd(summary.month)}`}</Text>
              <Text color="labelSecondary" size="15pt" weight="bold">{`All ${usd(summary.total)}`}</Text>
            </Inline>
            <Text color="labelQuaternary" size="13pt" weight="bold">
              {`Paper ${usd(summary.paperTotal)} · Live ${usd(summary.liveTotal)} · ${summary.wins} fills · ${summary.misses} misses`}
            </Text>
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
                Set your monthly rent in Control → Settings to track it here.
              </Text>
            )}
          </Stack>
        </GenericCard>

        <GenericCard type="stretch">
          <Stack space="12px">
            <Text color="labelTertiary" size="13pt" weight="bold">
              Flash Wallet · pays gas, receives profit
            </Text>
            <Text color="labelSecondary" size="13pt" weight="bold" numberOfLines={1}>
              {address ? `${address.slice(0, 6)}…${address.slice(-4)}` : 'No wallet'}
            </Text>
            {FLASH_CHAIN_LIST.map(c => (
              <Inline key={c.id} alignHorizontal="justify">
                <Text color="label" size="17pt" weight="heavy">
                  {c.name}
                </Text>
                <Text color="label" size="17pt" weight="heavy">
                  {balances[c.id] === undefined ? '—' : `${balances[c.id]!.toFixed(5)} ETH`}
                </Text>
              </Inline>
            ))}
            <TintButton height={44} onPress={() => navigate(Routes.RECEIVE_MODAL)}>
              Fund Wallet
            </TintButton>
          </Stack>
        </GenericCard>

        <Stack space="12px">
          <Text color="labelTertiary" size="15pt" weight="heavy">
            Recent fills
          </Text>
          {fills.length === 0 ? (
            <Text color="labelQuaternary" size="15pt" weight="bold">
              Nothing fired yet.
            </Text>
          ) : (
            fills.slice(0, 30).map(f => (
              <Box key={f.id} paddingVertical="6px">
                <Inline alignHorizontal="justify">
                  <Text color="label" size="15pt" weight="bold">{`${f.pair} · ${FLASH_CHAINS[f.chainId].short} · ${f.mode}`}</Text>
                  <Text color={f.ok ? { custom: '#1DB954' } : 'labelTertiary'} size="15pt" weight="heavy">
                    {f.ok ? `+${usd(f.profitUsd)}` : `-${usd(f.gasUsd)}`}
                  </Text>
                </Inline>
                <Text color="labelQuaternary" size="13pt" weight="bold">{`${new Date(f.at).toLocaleString()} · ${f.note}`}</Text>
              </Box>
            ))
          )}
        </Stack>
      </Stack>
    </ScrollView>
    </AccentColorProvider>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20 },
  track: { height: 10, borderRadius: 5, overflow: 'hidden' },
  fill: { height: 10, borderRadius: 5, backgroundColor: '#1DB954' },
});

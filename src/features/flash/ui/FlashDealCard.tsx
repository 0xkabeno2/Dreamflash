import { memo } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';

import { ButtonPressAnimation } from '@/components/animations/ButtonPressAnimation';
import { Text } from '@/design-system/components/Text/Text';
import { LightningButton } from '@/features/polymarket/components/BetButton';
import { GameCardSurface, GameDivider } from '@/features/sports/ui/GameCard';

import { FLASH_CHAINS } from '../core/chains';
import { type FlashDeal } from '../core/aaveScanner';

export const usd = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n) >= 1000 ? Math.round(Math.abs(n)).toLocaleString() : Math.abs(n).toFixed(2)}`;

/**
 * A deal on the Rainbow game-card surface: header = protocol and chain, rows = collateral and debt,
 * the debt row's button is the one-tap lightning.
 */
export const FlashDealCard = memo(function FlashDealCard({
  deal,
  isDarkMode,
  width,
  firing,
  onFire,
  onPress,
  style,
}: {
  deal: FlashDeal;
  isDarkMode: boolean;
  width: number;
  firing: boolean;
  onFire: (dealId: string) => void;
  onPress?: (dealId: string) => void;
  style?: ViewStyle;
}) {
  const chain = FLASH_CHAINS[deal.chainId];
  const isArb = deal.kind === 'arb';
  const status = isArb ? (deal.liquidatable ? 'GAP OPEN' : 'SWAP') : deal.healthFactor < 1 ? 'LIQUIDATABLE' : `HF ${deal.healthFactor.toFixed(3)}`;
  const hot = deal.liquidatable || (!isArb && deal.healthFactor < 1);

  return (
    <ButtonPressAnimation onPress={() => onPress?.(deal.id)} scaleTo={0.98} style={style}>
      <GameCardSurface isDarkMode={isDarkMode} width={width} testID={`flash-deal-${deal.id}`}>
        <View style={styles.header}>
          <View style={[styles.chainBadge, { backgroundColor: chain.color }]}>
            <Text color="white" size="11pt" weight="heavy">
              {chain.short}
            </Text>
          </View>
          <Text color="label" size="17pt" weight="heavy" numberOfLines={1} style={styles.title}>
            {isArb ? `Swap · ${deal.user}` : deal.protocol}
          </Text>
          <Text color={hot ? { custom: isArb ? '#1DB954' : '#FA423C' } : 'labelTertiary'} size="13pt" weight="heavy">
            {status}
          </Text>
        </View>

        <GameDivider isDarkMode={isDarkMode} header />
        <View style={styles.row}>
          <View style={styles.side}>
            <Text color="labelTertiary" size="13pt" weight="bold">
              {isArb ? 'Route' : 'Collateral'}
            </Text>
            <Text color="label" size="17pt" weight="heavy" numberOfLines={1}>
              {isArb ? deal.protocol : `${deal.collateral.symbol}  ${usd(deal.collateralTotalUsd ?? deal.collateral.usd)}`}
            </Text>
          </View>
          <View style={styles.meta}>
            <Text color="labelSecondary" size="13pt" weight="heavy" align="right">
              {isArb ? `-${usd(deal.gasUsd)}` : `+${((deal.bonus - 1) * 100).toFixed(1)}%`}
            </Text>
            <Text color="labelQuaternary" size="11pt" weight="bold" align="right">
              {isArb ? 'gas' : 'bonus'}
            </Text>
          </View>
        </View>

        <GameDivider isDarkMode={isDarkMode} />
        <View style={styles.row}>
          <View style={styles.side}>
            <Text color="labelTertiary" size="13pt" weight="bold">
              {isArb ? 'Flash borrow' : 'Debt'}
            </Text>
            <Text color="label" size="17pt" weight="heavy" numberOfLines={1}>
              {`${deal.debt.symbol}  ${usd(isArb ? deal.debtToCoverUsd : deal.debtTotalUsd ?? deal.debt.usd)}`}
            </Text>
          </View>
          <LightningButton
            isDarkMode={isDarkMode}
            color={deal.liquidatable && deal.estProfitUsd > 0 ? '#1DB954' : undefined}
            disabled={firing || !deal.liquidatable}
            label={firing ? '…' : deal.partial ? '…' : `⚡ ${usd(deal.estProfitUsd)}`}
            sublabel={deal.partial ? 'watching' : `at ${usd(deal.debtToCoverUsd)}`}
            onPress={() => onFire(deal.id)}
          />
        </View>
      </GameCardSurface>
    </ButtonPressAnimation>
  );
});

const styles = StyleSheet.create({
  header: { height: 48, paddingTop: 12, paddingBottom: 8, paddingLeft: 12, paddingRight: 16, flexDirection: 'row', alignItems: 'center', gap: 10 },
  chainBadge: { height: 24, paddingHorizontal: 7, borderRadius: 9, borderCurve: 'continuous', justifyContent: 'center' },
  title: { flex: 1 },
  row: { height: 52, paddingHorizontal: 12, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 12 },
  side: { flex: 1, gap: 6, paddingLeft: 4 },
  meta: { width: 84, gap: 5 },
});

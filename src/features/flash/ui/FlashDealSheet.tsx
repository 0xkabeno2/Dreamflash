import { Linking, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ButtonPressAnimation } from '@/components/animations/ButtonPressAnimation';
import { Inline, Stack, Text, useColorMode } from '@/design-system';
import { setClipboard } from '@/hooks/useClipboard';

import { FLASH_CHAINS } from '../core/chains';
import { type FlashDeal } from '../core/aaveScanner';
import { useFlashStore } from '../data/flashStore';
import { usd } from './FlashDealCard';

const GREEN = '#1DB954';
const BLUE = '#268FFF';

function Line({ left, right, color, onPress }: { left: string; right: string; color?: string; onPress?: () => void }) {
  const body = (
    <Inline alignHorizontal="justify" alignVertical="center" wrap={false}>
      <Text color="labelSecondary" size="15pt" weight="bold">
        {left}
      </Text>
      <Text color={color ? { custom: color } : 'label'} size="15pt" weight="heavy" numberOfLines={1}>
        {right}
      </Text>
    </Inline>
  );
  return onPress ? <ButtonPressAnimation onPress={onPress}>{body}</ButtonPressAnimation> : body;
}

const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/**
 * Everything about one deal: the position or route, the full profit math, the user's rules
 * it was checked against, and the fire button.
 */
export function FlashDealSheet({
  deal,
  firing,
  onClose,
  onFire,
}: {
  deal: FlashDeal | null;
  firing: boolean;
  onClose: () => void;
  onFire: (id: string) => void;
}) {
  const { bottom } = useSafeAreaInsets();
  const { isDarkMode } = useColorMode();
  const executors = useFlashStore(s => s.executors);
  if (!deal) return null;
  const chain = FLASH_CHAINS[deal.chainId];
  const rules = useFlashStore.getState().rules(deal.chainId);
  const isArb = deal.kind === 'arb';
  const exec = chain.kind === 'evm' ? executors[deal.chainId as keyof typeof executors] : undefined;
  const bg = isDarkMode ? '#1C1D1F' : '#FFFFFF';
  const ghost = useFlashStore.getState().ghost;
  const canFire = (deal.liquidatable || (ghost && !deal.partial)) && !firing;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} />
      <View testID="flash-deal-sheet" style={[styles.sheet, { backgroundColor: bg, paddingBottom: bottom + 20 }]}>
        <View style={styles.grabber} />
        <ScrollView contentContainerStyle={styles.body}>
          <Stack space="16px">
            <Inline space="10px" alignVertical="center">
              <View style={[styles.badge, { backgroundColor: chain.color }]}>
                <Text color="white" size="11pt" weight="heavy">
                  {chain.short}
                </Text>
              </View>
              <Text color="label" size="22pt" weight="heavy">
                {isArb ? `Swap ${deal.user}` : `${deal.collateral.symbol} / ${deal.debt.symbol}`}
              </Text>
            </Inline>
            <Text color="labelTertiary" size="13pt" weight="bold">
              {isArb ? `Flash arbitrage · ${deal.protocol}` : `Aave V3 liquidation on ${chain.name}`}
            </Text>

            {isArb ? (
              <Stack space="10px">
                <Line left="Flash borrow" right={`${deal.debt.symbol} ${usd(deal.debtToCoverUsd)}`} />
                <Line left="Buy" right={`${deal.collateral.symbol} on ${deal.arb?.dex1 ?? '?'} ${(deal.arb?.fee1 ?? 0) / 10_000}%`} />
                {deal.hops?.length ? (
                  deal.hops.map((h, i) => <Line key={i} left={`Hop ${i + 1}`} right={`→ ${h.symbol} on ${h.dex} ${h.fee / 10_000}%`} />)
                ) : (
                  <Line left="Sell" right={`${deal.collateral.symbol} on ${deal.arb?.dex2 ?? deal.protocol.split('→')[1]?.trim() ?? '?'}`} />
                )}
              </Stack>
            ) : (
              <Stack space="10px">
                <Line
                  left="Borrower"
                  right={`${short(deal.user)} ⧉`}
                  color={BLUE}
                  onPress={() => setClipboard(deal.user)}
                />
                <Line left="Health factor" right={deal.healthFactor.toFixed(4)} color={deal.healthFactor < 1 ? '#FA423C' : undefined} />
                {deal.collateralTotalUsd !== undefined ? <Line left="Total collateral" right={usd(deal.collateralTotalUsd)} /> : null}
                {deal.debtTotalUsd !== undefined ? <Line left="Total debt" right={usd(deal.debtTotalUsd)} /> : null}
                {(deal.collaterals ?? []).map(c => (
                  <Line key={c.symbol} left={`  ${c.symbol}`} right={`${usd(c.usd)} · +${c.bonusPct.toFixed(1)}%`} />
                ))}
                <Line left="Seize" right={`${deal.collateral.symbol} ${usd(deal.collateral.usd)}`} />
                <Line left="Repay" right={`${deal.debt.symbol} ${usd(deal.debt.usd)}`} />
                <Line
                  left={deal.eModeBonus ? 'Liquidation bonus (e-mode)' : 'Liquidation bonus'}
                  right={`+${((deal.bonus - 1) * 100).toFixed(2)}%${deal.protocolFeeShare ? ` net of ${(deal.protocolFeeShare * 100).toFixed(0)}% Aave fee` : ''}`}
                />
                <Line left="Swap back on" right={deal.liq ? `${deal.liq.dex} ${deal.liq.fee / 10_000}%` : '—'} />
              </Stack>
            )}

            <View style={[styles.rule, { backgroundColor: isDarkMode ? '#ffffff14' : '#0000000d' }]} />

            <Stack space="10px">
              <Text color="labelTertiary" size="13pt" weight="bold">
                {`Calculator (at scan size ${usd(deal.debtToCoverUsd)})`}
              </Text>
              <Line left={isArb ? 'Loan size' : 'Debt to repay (flash loan)'} right={usd(deal.debtToCoverUsd)} />
              {!isArb ? <Line left="Collateral received" right={usd(deal.debtToCoverUsd * deal.bonus)} color={GREEN} /> : null}
              <Line left="Flash loan fee" right={`-${usd(deal.flashFeeUsd)}`} />
              <Line left={isArb ? 'Swap loss / slippage' : 'Swap cost + slippage'} right={`-${usd(deal.swapCostUsd)}`} />
              <Line left="Gas" right={`-${usd(deal.gasUsd)}`} />
              <Line left="Estimated profit" right={usd(deal.estProfitUsd)} color={deal.estProfitUsd > 0 ? GREEN : '#FA423C'} />
            </Stack>

            <View style={[styles.rule, { backgroundColor: isDarkMode ? '#ffffff14' : '#0000000d' }]} />

            <Stack space="10px">
              <Text color="labelTertiary" size="13pt" weight="bold">
                {`Your ${chain.name} rules`}
              </Text>
              <Line left="Trade" right={rules.enabled ? 'On' : 'Off'} />
              <Line left="Borrow amount at fire" right={usd(rules.borrowUsd)} />
              <Line left="Min profit" right={usd(rules.minProfitUsd)} />
              <Line left="Max gas" right={usd(rules.maxGasUsd)} />
              <Line left="Executor" right={chain.kind === 'solana' ? 'Kamino flash loan' : exec ? short(exec) : 'Not deployed'} />
              {chain.kind === 'solana' ? (
                <Text color="labelQuaternary" size="13pt" weight="bold">
                  Signs with your Solana address from the same phrase. Needs about 0.005 SOL for fees the first time.
                </Text>
              ) : null}
              {deal.blockedBy ? (
                <Text color="labelTertiary" size="13pt" weight="bold">
                  {`Waiting: ${deal.blockedBy}`}
                </Text>
              ) : null}
            </Stack>

            <ButtonPressAnimation disabled={!canFire} onPress={() => onFire(deal.id)} testID="flash-deal-fire">
              <View style={[styles.fire, { backgroundColor: canFire ? GREEN : isDarkMode ? '#ffffff1f' : '#0000001a' }]}>
                <Text color={canFire ? 'white' : 'labelTertiary'} size="17pt" weight="heavy" align="center">
                  {firing ? 'Firing…' : ghost && canFire ? '👻 Log in ghost mode' : canFire ? `⚡ Fire at ${usd(rules.borrowUsd)} (re-quoted)` : 'Not fireable right now'}
                </Text>
              </View>
            </ButtonPressAnimation>

            {!isArb && chain.kind === 'evm' ? (
              <ButtonPressAnimation onPress={() => Linking.openURL(`${chain.explorer}/address/${deal.user}`)}>
                <Text color={{ custom: BLUE }} size="15pt" weight="heavy" align="center">
                  View borrower on explorer
                </Text>
              </ButtonPressAnimation>
            ) : null}
          </Stack>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: '#0008' },
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, maxHeight: '85%' },
  grabber: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: '#8886', marginTop: 10 },
  body: { padding: 20 },
  badge: { height: 24, paddingHorizontal: 7, borderRadius: 9, justifyContent: 'center' },
  rule: { height: 1 },
  fire: { height: 52, borderRadius: 26, justifyContent: 'center' },
});

import { FlatList, Linking, StyleSheet, View } from 'react-native';

import { ButtonPressAnimation } from '@/components/animations/ButtonPressAnimation';
import { Inline, Stack, Text, useColorMode } from '@/design-system';

import { FLASH_CHAINS } from '../core/chains';
import { useFlashStore, type FlashFill } from '../data/flashStore';
import { usd } from './FlashDealCard';

const GREEN = '#1DB954';

function TradeRow({ f, isDarkMode }: { f: FlashFill; isDarkMode: boolean }) {
  const chain = FLASH_CHAINS[f.chainId];
  const net = f.profitUsd - f.gasUsd;
  const open = () => {
    if (f.txHash) Linking.openURL(`${chain.explorer}/tx/${f.txHash}`);
  };
  return (
    <ButtonPressAnimation onPress={open} disabled={!f.txHash} scaleTo={0.98}>
      <View style={[styles.row, { borderBottomColor: isDarkMode ? '#ffffff10' : '#0000000d' }]}>
        <Stack space="8px">
          <Inline alignHorizontal="justify" alignVertical="center">
            <Inline space="8px" alignVertical="center">
              <View style={[styles.badge, { backgroundColor: chain.color }]}>
                <Text color="white" size="11pt" weight="heavy">
                  {chain.short}
                </Text>
              </View>
              <Text color="label" size="17pt" weight="heavy">
                {f.pair}
              </Text>
            </Inline>
            <Text color={f.ok && net >= 0 ? { custom: GREEN } : { custom: '#FA423C' }} size="17pt" weight="heavy">
              {`${net >= 0 ? '+' : ''}${usd(net)}`}
            </Text>
          </Inline>
          <Text color="labelTertiary" size="13pt" weight="bold" numberOfLines={1}>
            {`${f.kind === 'arb' ? 'Swap' : 'Liquidation'} · ${f.route} · borrowed ${usd(f.borrowedUsd)}`}
          </Text>
          <Text color="labelQuaternary" size="13pt" weight="bold" numberOfLines={1}>
            {`${new Date(f.at).toLocaleString()} · profit ${usd(f.profitUsd)} · gas ${usd(f.gasUsd)} · ${f.ok ? 'filled' : 'reverted'}${f.txHash ? ' · tx ↗' : ''}`}
          </Text>
        </Stack>
      </View>
    </ButtonPressAnimation>
  );
}

/** Every flash trade this phone sent, newest first. */
export function FlashTradesList() {
  const { isDarkMode } = useColorMode();
  const fills = useFlashStore(s => s.fills);
  return (
    <FlatList
      testID="flash-trades-list"
      style={styles.list}
      data={fills}
      keyExtractor={f => f.id}
      renderItem={({ item }) => <TradeRow f={item} isDarkMode={isDarkMode} />}
      contentContainerStyle={styles.content}
      ListEmptyComponent={
        <View style={styles.empty}>
          <Text color="labelTertiary" size="17pt" weight="heavy" align="center">
            No flash trades yet
          </Text>
          <Text color="labelQuaternary" size="13pt" weight="bold" align="center">
            Every liquidation and swap you fire shows here, with its chain, profit, gas and transaction.
          </Text>
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingBottom: 60, flexGrow: 1 },
  list: { flex: 1 },
  row: { paddingVertical: 14, borderBottomWidth: 1 },
  badge: { height: 22, paddingHorizontal: 6, borderRadius: 8, justifyContent: 'center' },
  empty: { paddingTop: 80, paddingHorizontal: 32, gap: 10 },
});

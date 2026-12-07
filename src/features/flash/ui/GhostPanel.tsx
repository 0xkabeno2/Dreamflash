import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ButtonPressAnimation } from '@/components/animations/ButtonPressAnimation';
import { Text } from '@/design-system/components/Text/Text';

import { FLASH_CHAINS } from '../core/chains';
import { useFlashStore } from '../data/flashStore';
import { usd } from './FlashDealCard';

const GHOST = '#8E7CFF';

/** Header pill next to the wallet: ghost mode on = log only, never fire. */
export function GhostToggle() {
  const ghost = useFlashStore(s => s.ghost);
  return (
    <ButtonPressAnimation onPress={() => useFlashStore.getState().set({ ghost: !ghost })} testID="flash-ghost-toggle">
      <View style={[styles.pill, { backgroundColor: ghost ? GHOST : '#8882' }]}>
        <Text color={ghost ? 'white' : 'labelSecondary'} size="13pt" weight="heavy">
          {ghost ? '👻 Ghost on' : '👻 Ghost'}
        </Text>
      </View>
    </ButtonPressAnimation>
  );
}

/** Summary of what ghost mode logged and whether another bot took it. */
export function GhostPanel({ isDarkMode }: { isDarkMode: boolean }) {
  const ghost = useFlashStore(s => s.ghost);
  const log = useFlashStore(s => s.ghostLog);
  const [checking, setChecking] = useState(false);
  const stats = useMemo(() => {
    const checked = log.filter(e => e.check && e.check.taken !== null);
    return {
      count: log.length,
      profit: log.reduce((t, e) => t + Math.max(0, e.profitUsd), 0),
      simulated: log.filter(e => e.simulated).length,
      taken: checked.filter(e => e.check?.taken).length,
      open: checked.filter(e => e.check && !e.check.taken).length,
    };
  }, [log]);
  if (!ghost && !log.length) return null;

  return (
    <View testID="flash-ghost-panel" style={[styles.card, { backgroundColor: isDarkMode ? '#ffffff0d' : '#0000000a', borderColor: GHOST }]}>
      <Text color={{ custom: GHOST }} size="15pt" weight="heavy">
        {ghost ? '👻 Ghost mode: logging only, nothing is sent' : '👻 Ghost log (ghost mode is off)'}
      </Text>
      <Text color="label" size="17pt" weight="heavy">
        {`${stats.count} would-fire deals · ${usd(stats.profit)} total`}
      </Text>
      <Text color="labelTertiary" size="13pt" weight="bold">
        {`${stats.simulated} simulated on-chain, ${stats.count - stats.simulated} estimated · taken by others: ${stats.taken} · still open: ${stats.open}`}
      </Text>
      {log.slice(0, 8).map(e => (
        <Text key={e.id} color="labelSecondary" size="13pt" weight="bold" numberOfLines={2}>
          {`${new Date(e.at).toLocaleTimeString()} · ${FLASH_CHAINS[e.chainId].short} · ${e.pair} · ${usd(e.profitUsd)}${e.simulated ? ' sim' : ' est'}${e.check ? ` · ${e.check.note}` : ''}`}
        </Text>
      ))}
      <View style={styles.row}>
        <ButtonPressAnimation
          disabled={checking || !log.length}
          onPress={async () => {
            setChecking(true);
            await useFlashStore.getState().ghostCheck().catch(() => undefined);
            setChecking(false);
          }}
          testID="flash-ghost-check"
        >
          <Text color={{ custom: GHOST }} size="15pt" weight="heavy">
            {checking ? 'Checking…' : 'Check on-chain'}
          </Text>
        </ButtonPressAnimation>
        {log.length ? (
          <ButtonPressAnimation onPress={() => useFlashStore.getState().clearGhost()}>
            <Text color="labelTertiary" size="15pt" weight="heavy">
              Clear
            </Text>
          </ButtonPressAnimation>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { height: 30, paddingHorizontal: 10, borderRadius: 15, justifyContent: 'center', marginRight: 8 },
  card: { marginHorizontal: 12, marginBottom: 10, padding: 14, borderRadius: 20, borderWidth: 1, gap: 8 },
  row: { flexDirection: 'row', gap: 24, paddingTop: 4 },
});

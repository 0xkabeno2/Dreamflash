import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import Animated, { useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AccountImage } from '@/components/AccountImage';
import { RefreshControl } from '@/components/RefreshControl';
import { ScrollHeaderFade } from '@/components/scroll-header-fade/ScrollHeaderFade';
import { useScrollFadeHandler } from '@/components/scroll-header-fade/useScrollFadeHandler';
import { globalColors } from '@/design-system/color/palettes';
import { useColorMode } from '@/design-system/color/ColorMode';
import { Text } from '@/design-system/components/Text/Text';
import { SPORTS_BACKGROUND_COLOR_DARK, SPORTS_BACKGROUND_COLOR_LIGHT } from '@/features/sports/ui/colors';
import { LiveIndicator } from '@/features/sports/ui/LiveIndicator';
import { FloatingTabBar } from '@/framework/ui/components/FloatingTabBar';
import useDimensions from '@/hooks/useDimensions';
import { useTabBarOffset } from '@/hooks/useTabBarOffset';
import { useOnTabReselect } from '@/navigation/tabEvents';

import { FLASH_CHAINS, FLASH_CHAIN_LIST, type FlashChainId } from '../core/chains';
import { type FlashDeal } from '../core/aaveScanner';
import { useFlashStore, type ChainFilter } from '../data/flashStore';
import { FlashDealCard, usd } from './FlashDealCard';

/** How often the phone feed rescans while this tab is open. */
const SCAN_INTERVAL_MS = 30_000;

/**
 * Flash Deals: the Sports Live screen, fed by the phone's own on-chain scan.
 */
export function FlashDealsScreen() {
  const { top } = useSafeAreaInsets();
  const bottom = useTabBarOffset();
  const { width } = useDimensions();
  const { isDarkMode } = useColorMode();
  const scrollOffset = useSharedValue(0);
  const onScroll = useScrollFadeHandler(scrollOffset);
  const listRef = useRef<Animated.FlatList<FlashDeal>>(null);

  const deals = useFlashStore(s => s.deals);
  const filter = useFlashStore(s => s.filter);
  const mode = useFlashStore(s => s.mode);
  const scanning = useFlashStore(s => s.scanning);
  const killSwitch = useFlashStore(s => s.killSwitch);
  const scans = useFlashStore(s => s.scans);
  const enabledChains = useFlashStore(s => s.enabledChains);
  const [firingId, setFiringId] = useState<string | null>(null);

  useOnTabReselect(() => listRef.current?.scrollToOffset({ offset: 0, animated: true }));

  useEffect(() => {
    const run = () => useFlashStore.getState().scan();
    run();
    const t = setInterval(run, SCAN_INTERVAL_MS);
    return () => clearInterval(t);
  }, []);

  const visible = useMemo(() => (filter === 'all' ? deals : deals.filter(d => d.chainId === filter)), [deals, filter]);

  const onFire = useCallback(async (dealId: string) => {
    setFiringId(dealId);
    try {
      const fill = await useFlashStore.getState().fire(dealId);
      Alert.alert(fill.ok ? `⚡ ${usd(fill.profitUsd)} (${fill.mode})` : 'No fill', `${fill.pair} on ${FLASH_CHAINS[fill.chainId].name}\n${fill.note}`);
    } finally {
      setFiringId(null);
    }
  }, []);

  const tabs = useMemo(
    () => [{ key: 'all', label: 'All' }, ...FLASH_CHAIN_LIST.map(c => ({ key: String(c.id), label: c.name }))],
    []
  );

  const backgroundColor = isDarkMode ? SPORTS_BACKGROUND_COLOR_DARK : SPORTS_BACKGROUND_COLOR_LIGHT;
  const watchedCount = enabledChains.reduce((n, id) => n + (scans[id]?.borrowers.length ?? 0), 0);
  const lastError = enabledChains.map(id => scans[id]?.error).find(Boolean);

  const header = (
    <View style={styles.headerWrap}>
      <View style={styles.header}>
        <LiveIndicator />
        <View style={styles.headerText}>
          <Text color="label" size="30pt" weight="heavy" numberOfLines={1}>
            Flash Deals
          </Text>
        </View>
        <View style={styles.controls}>
          <AccountImage />
        </View>
      </View>
      <Text color="labelTertiary" size="13pt" weight="bold" style={styles.sub}>
        {killSwitch
          ? 'Kill switch on. Scanning stopped.'
          : `${mode === 'paper' ? 'Paper mode' : 'Live'} · watching ${watchedCount} borrowers${scanning ? ' · scanning…' : ''}`}
      </Text>
    </View>
  );

  return (
    <View testID="flash-deals-screen" style={[styles.container, { backgroundColor, paddingTop: top }]}>
      {header}
      <ScrollHeaderFade color={backgroundColor} scrollOffset={scrollOffset} style={styles.headerFade} />
      <Animated.FlatList
        ref={listRef}
        data={visible}
        keyExtractor={d => d.id}
        renderItem={({ item }) => (
          <FlashDealCard
            deal={item}
            isDarkMode={isDarkMode}
            width={width - 24}
            firing={firingId === item.id}
            onFire={onFire}
            style={styles.card}
          />
        )}
        onScroll={onScroll}
        contentContainerStyle={[styles.content, { paddingBottom: bottom + 80 }]}
        refreshControl={<RefreshControl onRefresh={() => useFlashStore.getState().scan()} />}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text color="labelTertiary" size="17pt" weight="heavy" align="center">
              {scanning ? 'Scanning lending markets…' : 'No positions near liquidation right now'}
            </Text>
            <Text color="labelQuaternary" size="13pt" weight="bold" align="center">
              {lastError ? `Feed error: ${lastError}` : 'Deals show up here when a borrower drops close to health factor 1.'}
            </Text>
          </View>
        }
      />
      <FloatingTabBar
        style={[styles.bar, { bottom: bottom + 20 }]}
        tabs={tabs}
        selectedKey={String(filter)}
        onSelect={(key: string) =>
          useFlashStore.getState().set({ filter: (key === 'all' ? 'all' : (Number(key) as FlashChainId)) as ChainFilter })
        }
        width={width - 40}
        isDarkMode={isDarkMode}
        shadowColor={isDarkMode ? SPORTS_BACKGROUND_COLOR_DARK : globalColors.grey100}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { flexGrow: 1, paddingTop: 5 },
  headerWrap: { paddingTop: 16, paddingBottom: 8 },
  header: { height: 44, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 14 },
  headerText: { flex: 1 },
  controls: { flexDirection: 'row', alignItems: 'center', marginRight: -10 },
  sub: { paddingHorizontal: 20, paddingTop: 8 },
  headerFade: { position: 'relative', height: 0 },
  card: { marginHorizontal: 12, marginBottom: 8 },
  empty: { paddingTop: 80, paddingHorizontal: 32, gap: 10 },
  bar: { position: 'absolute', left: 20, right: 20 },
});

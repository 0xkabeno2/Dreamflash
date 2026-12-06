import { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { ButtonPressAnimation } from '@/components/animations/ButtonPressAnimation';
import { Text } from '@/design-system';
import { setClipboard } from '@/hooks/useClipboard';

import { deriveFlashSolana, useFlashSolanaAddress } from '../solana/flashSolana';

const SOL = '#9945FF';

/**
 * Solana address derived from this account's recovery phrase, with one-tap copy.
 * First tap derives it (unlocks the phrase once); after that it copies.
 */
export function FlashSolanaChip({ walletId, index, evmAddress }: { walletId: string; index: number; evmAddress: string }) {
  const sol = useFlashSolanaAddress(evmAddress);
  const [busy, setBusy] = useState(false);

  const onPress = async () => {
    if (sol) {
      setClipboard(sol);
      Alert.alert('Solana address copied', sol);
      return;
    }
    setBusy(true);
    try {
      const addr = await deriveFlashSolana(walletId, index, evmAddress);
      setClipboard(addr);
      Alert.alert('Solana address ready and copied', `${addr}\n\nSame address Phantom, Solflare and Jupiter show for this phrase. Dreamflash only uses it to execute.`);
    } catch (e) {
      Alert.alert('No Solana address', String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ButtonPressAnimation onPress={onPress} scaleTo={0.9} testID="flash-sol-chip">
      <View style={styles.chip}>
        <Text color={{ custom: SOL }} size="12pt" weight="heavy" numberOfLines={1}>
          {busy ? 'SOL …' : sol ? `SOL ${sol.slice(0, 4)}…${sol.slice(-4)} ⧉` : 'SOL · tap to add'}
        </Text>
      </View>
    </ButtonPressAnimation>
  );
}

const styles = StyleSheet.create({
  chip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, backgroundColor: '#9945FF22' },
});

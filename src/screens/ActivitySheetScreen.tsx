import React, { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { useSharedValue } from 'react-native-reanimated';

import { ButtonPressAnimation } from '@/components/animations/ButtonPressAnimation';
import { ContactAvatar } from '@/components/contacts';
import ImageAvatar from '@/components/contacts/ImageAvatar';
import { Navbar } from '@/components/navbar/Navbar';
import * as i18n from '@/languages';
import Navigation from '@/navigation/Navigation';
import Routes from '@/navigation/routesNames';
import { useAccountProfileInfo } from '@/state/wallets/walletsStore';
import { useTheme } from '@/theme/ThemeContext';

import { Text } from '@/design-system';
import { FlashTradesList } from '@/features/flash/ui/FlashTradesList';

import { ActivityList } from '../components/activity-list';

export function ActivitySheetScreen() {
  const { accountSymbol, accountColor, accountImage, accountAddress } = useAccountProfileInfo();
  const scrollY = useSharedValue(0);
  const { colors } = useTheme();
  // Dreamflash: flash trades first, the wallet's on-chain history one tap away.
  const [tab, setTab] = useState<'trades' | 'wallet'>('trades');

  return (
    <View
      style={{
        backgroundColor: colors.white,
        flex: 1,
        // android border radius
        ...(Platform.OS === 'android' && {
          borderTopRightRadius: 40,
          borderTopLeftRadius: 40,
          overflow: 'hidden',
        }),
      }}
      testID="activity-sheet-screen"
    >
      <Navbar
        floating
        topInset={10}
        scrollY={scrollY}
        title={i18n.t(i18n.l.activity_list.title)}
        leftComponent={
          <ButtonPressAnimation onPress={onChangeWallet} scaleTo={0.8} testID="activity-change-wallet">
            {accountImage ? (
              <ImageAvatar image={accountImage} marginRight={10} size="header" />
            ) : (
              <ContactAvatar color={accountColor} marginRight={10} size="small" value={accountSymbol} />
            )}
          </ButtonPressAnimation>
        }
      />
      <View style={styles.tabs}>
        {(['trades', 'wallet'] as const).map(t => (
          <ButtonPressAnimation key={t} onPress={() => setTab(t)} scaleTo={0.94} testID={`activity-tab-${t}`}>
            <View style={[styles.tab, tab === t && styles.tabOn]}>
              <Text color={tab === t ? 'label' : 'labelTertiary'} size="15pt" weight="heavy">
                {t === 'trades' ? 'Flash trades' : 'Wallet activity'}
              </Text>
            </View>
          </ButtonPressAnimation>
        ))}
      </View>
      <View style={{ flex: 1 }}>
        {tab === 'trades' ? <FlashTradesList /> : <ActivityList key={accountAddress} scrollY={scrollY} />}
      </View>
    </View>
  );
}

function onChangeWallet(): void {
  Navigation.handleAction(Routes.CHANGE_WALLET_SHEET);
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', gap: 8, paddingHorizontal: 20, paddingTop: 76, paddingBottom: 8 },
  tab: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16 },
  tabOn: { backgroundColor: '#8883' },
});

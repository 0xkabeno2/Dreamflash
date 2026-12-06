import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ButtonPressAnimation } from '@/components/animations/ButtonPressAnimation';
import { ContactAvatar } from '@/components/contacts';
import ImageAvatar from '@/components/contacts/ImageAvatar';
import { Navbar } from '@/components/navbar/Navbar';
import { DelayedMount } from '@/components/utilities/DelayedMount';
import { time } from '@/framework/core/utils/time';
import styled from '@/framework/ui/styled-thing';
import * as i18n from '@/languages';
import Navigation from '@/navigation/Navigation';
import Routes from '@/navigation/routesNames';
import { useAccountProfileInfo } from '@/state/wallets/walletsStore';
import { position } from '@/styles';

import { Text } from '@/design-system';
import { FlashTradesList } from '@/features/flash/ui/FlashTradesList';

import { ActivityList } from '../components/activity-list';
import { Page } from '../components/layout';

const ProfileScreenPage = styled(Page)({
  ...position.sizeAsObject('100%'),
  flex: 1,
});

export function ProfileScreen() {
  const { accountSymbol, accountColor, accountImage } = useAccountProfileInfo();
  // Dreamflash: flash trades first, the wallet's on-chain history one tap away.
  const [tab, setTab] = useState<'trades' | 'wallet'>('trades');

  return (
    <ProfileScreenPage testID="profile-screen">
      <Navbar
        title={i18n.t(i18n.l.profile.title)}
        hasStatusBarInset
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

      {tab === 'trades' ? (
        <FlashTradesList />
      ) : (
        <DelayedMount delay="idle" maxWait={time.ms(300)}>
          <ActivityList />
        </DelayedMount>
      )}
    </ProfileScreenPage>
  );
}

function onChangeWallet(): void {
  Navigation.handleAction(Routes.CHANGE_WALLET_SHEET);
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', gap: 8, paddingHorizontal: 20, paddingBottom: 8 },
  tab: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16 },
  tabOn: { backgroundColor: '#8883' },
});

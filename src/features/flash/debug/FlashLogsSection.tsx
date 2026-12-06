/**
 * Settings → Logs. Shows everything the in-app recorder captured (this session, the previous
 * session, and the last crash) with Copy and Clear. Built from Rainbow's settings menu parts.
 */
import Clipboard from '@react-native-clipboard/clipboard';
import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, Text as RNText } from 'react-native';

import { Box, Stack, Text } from '@/design-system';
import { opacity } from '@/design-system/utils/opacity';
import { Menu } from '@/screens/SettingsSheet/components/Menu';
import { MenuContainer } from '@/screens/SettingsSheet/components/MenuContainer';
import { MenuItem } from '@/screens/SettingsSheet/components/MenuItem';
import { useTheme } from '@/theme/ThemeContext';

import { flashLog } from './flashLog';

export const FlashLogsSection = () => {
  const { colors } = useTheme();
  const [report, setReport] = useState(() => flashLog.getReport());
  const [copied, setCopied] = useState(false);
  const [hasCrash, setHasCrash] = useState(() => !!flashLog.getLastCrash());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = flashLog.subscribe(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        setReport(flashLog.getReport());
      }, 1000);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, []);

  const onCopy = useCallback(() => {
    Clipboard.setString(flashLog.getReport());
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  }, []);

  const onClear = useCallback(() => {
    flashLog.clear();
    flashLog.clearLastCrash();
    setHasCrash(false);
    setReport(flashLog.getReport());
  }, []);

  const lineCount = flashLog.getLines().length;

  return (
    <MenuContainer>
      <Stack space="24px">
        <Box background="surfaceSecondaryElevated" borderRadius={18} padding="20px">
          <Text color="label" size="17pt" weight="heavy">
            {hasCrash ? 'Last crash saved' : 'App logs'}
          </Text>
          <Box paddingTop="10px">
            <Text color="labelTertiary" size="13pt" weight="semibold">
              {`${lineCount} lines this session. Errors and crashes are kept across restarts. Seed phrases and keys are redacted.`}
            </Text>
          </Box>
        </Box>
        <Menu>
          <MenuItem
            leftComponent={<MenuItem.TextIcon icon="📋" isEmoji />}
            onPress={onCopy}
            size={52}
            testID="flash-logs-copy"
            titleComponent={<MenuItem.Title text={copied ? 'Copied ✓' : 'Copy logs'} />}
          />
          <MenuItem
            leftComponent={<MenuItem.TextIcon icon="🧹" isEmoji />}
            onPress={onClear}
            size={52}
            testID="flash-logs-clear"
            titleComponent={<MenuItem.Title text="Clear logs" />}
          />
        </Menu>
        <ScrollView
          nestedScrollEnabled
          style={{ height: 420, borderRadius: 18, backgroundColor: opacity(colors.blueGreyDark, 0.06) }}
          contentContainerStyle={{ padding: 12 }}
        >
          <RNText selectable style={{ color: opacity(colors.blueGreyDark, 0.8), fontSize: 10, fontFamily: 'monospace' }}>
            {report.length > 60000 ? `…${report.slice(report.length - 60000)}` : report}
          </RNText>
        </ScrollView>
      </Stack>
    </MenuContainer>
  );
};

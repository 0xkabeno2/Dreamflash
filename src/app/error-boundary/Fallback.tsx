import Clipboard from '@react-native-clipboard/clipboard';
import React, { useState } from 'react';
import { ScrollView, Text as RNText, View } from 'react-native';

import { Centered } from '@/components/layout';
import { SheetActionButton } from '@/components/sheet';
import Text from '@/components/text/Text';
import { opacity } from '@/design-system/utils/opacity';
import styled from '@/framework/ui/styled-thing';
import * as i18n from '@/languages';
import { flashLog } from '@/features/flash/debug/flashLog';
import { logger, RainbowError } from '@/logger';
import { type Colors } from '@/styles';

const Spacer = styled(View)({
  height: ({ height }: { height: number }) => height,
});

const Container = styled(View)({
  alignItems: 'center',
  flex: 1,
  height: '100%',
  justifyContent: 'center',
});

const Message = styled(View)({
  padding: 30,
  textAlign: 'center',
});

export function Fallback({
  colors,
  error,
  componentStack,
  resetError,
}: {
  colors: Colors;
  error: unknown;
  componentStack: string;
  resetError: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const errorText = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const handleCopy = () => {
    Clipboard.setString(flashLog.getReport());
    setCopied(true);
  };
  const handleRestart = () => {
    flashLog.clearLastCrash();
    logger.error(new RainbowError('[ErrorBoundary]: RainbowAppRestartFromErrorBoundary', error), {
      data: {
        componentStack,
      },
    });
    resetError();
  };
  return (
    <Container>
      <Message>
        <Centered>
          <Text align="center" color={colors.dark} size="bigger" weight="heavy">
            {i18n.t(i18n.l.error_boundary.error_boundary_oops)} 😅
          </Text>
        </Centered>
        <Spacer height={15} />
        <Centered>
          <Text align="center" color={opacity(colors.blueGreyDark, 0.7)} lineHeight="loose" size="large" weight="bold">
            {i18n.t(i18n.l.error_boundary.something_went_wrong)}
          </Text>
        </Centered>
        <Spacer height={21} />
        <Centered>
          <Text align="center" color={opacity(colors.blueGreyDark, 0.7)} lineHeight="loose" size="large" weight="bold">
            {i18n.t(i18n.l.error_boundary.wallets_are_safe)}
          </Text>
        </Centered>
        <Spacer height={21} />
        <ScrollView
          style={{ maxHeight: 220, borderRadius: 16, backgroundColor: opacity(colors.blueGreyDark, 0.06) }}
          contentContainerStyle={{ padding: 12 }}
        >
          <RNText selectable style={{ color: colors.red, fontSize: 13, fontWeight: '700' }}>
            {errorText}
          </RNText>
          <RNText selectable style={{ color: opacity(colors.blueGreyDark, 0.6), fontSize: 10, fontFamily: 'monospace', marginTop: 8 }}>
            {componentStack}
          </RNText>
        </ScrollView>
        <Spacer height={21} />
        <Centered>
          <SheetActionButton
            color={colors.appleBlue}
            label={copied ? 'Copied ✓' : 'Copy logs'}
            onPress={handleCopy}
            size="big"
            testID="dreamflash-copy-logs"
            weight="heavy"
          />
        </Centered>
        <Spacer height={12} />
        <Centered>
          <SheetActionButton
            color={opacity(colors.appleBlue, 0.06)}
            isTransparent
            label="⚡ Restart Dreamflash"
            onPress={handleRestart}
            size="big"
            textColor={colors.appleBlue}
            weight="heavy"
          />
        </Centered>
      </Message>
    </Container>
  );
}

import { useMemo } from 'react';

import { globalColors, useColorMode } from '@/design-system';
import { getHighContrastColor } from '@/design-system/color/getHighContrastColor';
import { usePersistentDominantColorFromImage } from '@/hooks/usePersistentDominantColorFromImage';
import { useAccountProfileInfo } from '@/state/wallets/walletsStore';
import { useTheme } from '@/theme/ThemeContext';

export function useAccountAccentColor() {
  const { accountAddress, accountColor, accountImage, accountSymbol } = useAccountProfileInfo();
  const { isDarkMode } = useColorMode();
  const { colors } = useTheme();

  const dominantColor = usePersistentDominantColorFromImage(accountImage);
  const fallbackColor = isDarkMode ? globalColors.blue50 : globalColors.blue60;

  // Dreamflash: one fixed Rainbow blue everywhere (matches the app icon), never the wallet avatar's color.
  const accentColor = fallbackColor;
  void dominantColor;
  void accountColor;
  void colors;

  const hasLoaded = Boolean(accountAddress && (accountSymbol || accountImage));

  return useMemo(() => {
    return {
      accentColor: hasLoaded ? accentColor : fallbackColor,
      highContrastAccentColor: hasLoaded ? (getHighContrastColor(accentColor, isDarkMode) ?? fallbackColor) : fallbackColor,
      loaded: hasLoaded,
    };
  }, [accentColor, fallbackColor, hasLoaded, isDarkMode]);
}

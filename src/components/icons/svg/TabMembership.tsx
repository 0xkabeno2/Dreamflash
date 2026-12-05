import React from 'react';

import { Path } from 'react-native-svg';

import { globalColors } from '@/design-system';

import Svg from '../Svg';

// Dreamflash: monochrome flame mascot (Earnings tab), same single-colour style as the other tab icons.
export const TabMembership = ({ color = globalColors.grey100, size = 28 }: { color: string; size: number }) => {
  return (
    <Svg height={size} viewBox="0 0 28 28" width={size}>
      <Path
        fill={color}
        fillRule="evenodd"
        clipRule="evenodd"
        d="M14.2 2.6C15.6 6.1 20.4 8.6 21.6 13.8C22.9 19.5 19.2 25.2 14 25.2C8.9 25.2 5.3 21.6 5.8 16.6C6.1 13.6 7.8 11.5 9.4 10C9.5 12 10.4 13.4 11.7 14C11 10 12.1 5.6 14.2 2.6ZM10.6 18.3C10.6 19.1 11.2 19.7 12 19.7C12.8 19.7 13.4 19.1 13.4 18.3C13.4 17.5 12.8 16.9 12 16.9C11.2 16.9 10.6 17.5 10.6 18.3ZM14.8 18.3C14.8 19.1 15.4 19.7 16.2 19.7C17 19.7 17.6 19.1 17.6 18.3C17.6 17.5 17 16.9 16.2 16.9C15.4 16.9 14.8 17.5 14.8 18.3Z"
      />
    </Svg>
  );
};

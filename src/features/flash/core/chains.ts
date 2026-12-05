/**
 * Dreamflash chain config. Each chain scans on its own (phone feed), independent of the VPS feed.
 */
export type FlashChainId = 8453 | 42161;

export type FlashChain = {
  id: FlashChainId;
  name: string;
  short: string;
  color: string;
  /** Aave V3 Pool. */
  aavePool: string;
  /** Free public RPCs that allow wide eth_getLogs ranges. */
  logRpcs: string[];
  /** Approximate block time in seconds (for the backfill window). */
  blockTime: number;
  /** Rough gas used by one flash liquidation (borrow + liquidate + swap + repay). */
  liquidationGas: number;
  explorer: string;
};

export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';

export const FLASH_CHAINS: Record<FlashChainId, FlashChain> = {
  8453: {
    id: 8453,
    name: 'Base',
    short: 'BASE',
    color: '#2151F5',
    aavePool: '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5',
    logRpcs: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'],
    blockTime: 2,
    liquidationGas: 900_000,
    explorer: 'https://basescan.org',
  },
  42161: {
    id: 42161,
    name: 'Arbitrum',
    short: 'ARB',
    color: '#28A0F0',
    aavePool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD',
    logRpcs: ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc'],
    blockTime: 0.25,
    liquidationGas: 1_200_000,
    explorer: 'https://arbiscan.io',
  },
};

export const FLASH_CHAIN_LIST: FlashChain[] = [FLASH_CHAINS[8453], FLASH_CHAINS[42161]];

/** Aave V3 flash loan premium (0.05%), read on-chain on Base and Arbitrum on 2026-12-06. */
export const FLASH_PREMIUM = 0.0005;
/** Assumed swap cost to turn seized collateral back into the debt asset. */
export const SWAP_COST = 0.003;
/** Health factor below which a position is shown as a deal to watch. */
export const WATCH_HEALTH_FACTOR = 1.05;

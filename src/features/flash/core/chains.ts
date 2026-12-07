/**
 * Dreamflash chain config. Every EVM chain borrows from Aave V3; Solana uses its own lenders.
 */
export type FlashEvmChainId = 8453 | 42161 | 56 | 1;
export type FlashChainId = FlashEvmChainId | 101;
export const SOLANA_CHAIN_ID = 101 as const;

export type DexRoute = {
  name: string;
  /** Uniswap-V3-style router with exactInputSingle(tokenIn,tokenOut,fee,recipient,amountIn,amountOutMin,sqrtPriceLimitX96). */
  router: string;
  /** QuoterV2 with quoteExactInputSingle((tokenIn,tokenOut,amountIn,fee,sqrtPriceLimitX96)). */
  quoter: string;
  fees: number[];
};

export type SwapPair = { a: string; aSymbol: string; aDecimals: number; b: string; bSymbol: string; bDecimals: number };

export type FlashChain = {
  id: FlashChainId;
  name: string;
  short: string;
  color: string;
  kind: 'evm' | 'solana';
  /** Native gas token. */
  nativeSymbol: string;
  /** Reserve symbols whose oracle price equals the native token price (used for gas in USD). */
  nativePriceSymbols: string[];
  /** Aave V3 Pool (EVM only). */
  aavePool: string;
  /** Free public RPCs, tried in order when one fails. */
  logRpcs: string[];
  /** Largest getLogs range to start with (public nodes refuse wide ranges on fast chains). */
  logSpan?: number;
  /** Approximate block time in seconds (for the backfill window). */
  blockTime: number;
  /** Rough gas used by one flash liquidation (borrow + liquidate + swap + repay). */
  liquidationGas: number;
  /** Rough gas used by one flash arbitrage (borrow + two swaps + repay). */
  arbGas: number;
  explorer: string;
  dexes: DexRoute[];
  pairs: SwapPair[];
};

export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';

const UNI_FEES = [500, 3000];
const PANCAKE_QUOTER = '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997';
/** PancakeSwap SmartRouter (IV3SwapRouter, no deadline in the struct). */
const PANCAKE_V3_BSC_ETH = { quoter: PANCAKE_QUOTER, router: '0x13f4EA83D0bd40E75C8222255bc855a974568Dd4' };
const PANCAKE_V3_L2 = { quoter: PANCAKE_QUOTER, router: '0x678Aa4bF4E210cf2166753e054d5b7c31cc7fa86' };

export const FLASH_CHAINS: Record<FlashChainId, FlashChain> = {
  8453: {
    id: 8453,
    name: 'Base',
    short: 'BASE',
    color: '#2151F5',
    kind: 'evm',
    nativeSymbol: 'ETH',
    nativePriceSymbols: ['WETH'],
    aavePool: '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5',
    logRpcs: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org', 'https://base.drpc.org', 'https://base.llamarpc.com', 'https://1rpc.io/base'],
    logSpan: 5_000,
    blockTime: 2,
    liquidationGas: 900_000,
    arbGas: 450_000,
    explorer: 'https://basescan.org',
    dexes: [
      { name: 'Uniswap', router: '0x2626664c2603336E57B271c5C0b26F421741e481', quoter: '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a', fees: UNI_FEES },
      { name: 'PancakeSwap', ...PANCAKE_V3_L2, fees: [100, 500, 2500] },
    ],
    pairs: [
      { a: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', aSymbol: 'USDC', aDecimals: 6, b: '0x4200000000000000000000000000000000000006', bSymbol: 'WETH', bDecimals: 18 },
      { a: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', aSymbol: 'USDC', aDecimals: 6, b: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', bSymbol: 'cbBTC', bDecimals: 8 },
    ],
  },
  42161: {
    id: 42161,
    name: 'Arbitrum',
    short: 'ARB',
    color: '#28A0F0',
    kind: 'evm',
    nativeSymbol: 'ETH',
    nativePriceSymbols: ['WETH'],
    aavePool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD',
    logRpcs: ['https://arbitrum-one-rpc.publicnode.com', 'https://arbitrum.drpc.org', 'https://arb1.arbitrum.io/rpc', 'https://arbitrum.llamarpc.com', 'https://1rpc.io/arb'],
    logSpan: 20_000,
    blockTime: 0.25,
    liquidationGas: 1_200_000,
    arbGas: 600_000,
    explorer: 'https://arbiscan.io',
    dexes: [
      { name: 'Uniswap', router: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', quoter: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e', fees: UNI_FEES },
      { name: 'PancakeSwap', ...PANCAKE_V3_L2, fees: [100, 500, 2500] },
    ],
    pairs: [
      { a: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', aSymbol: 'USDC', aDecimals: 6, b: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', bSymbol: 'WETH', bDecimals: 18 },
      { a: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', aSymbol: 'USDC', aDecimals: 6, b: '0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f', bSymbol: 'WBTC', bDecimals: 8 },
    ],
  },
  56: {
    id: 56,
    name: 'BNB',
    short: 'BNB',
    color: '#F0B90B',
    kind: 'evm',
    nativeSymbol: 'BNB',
    nativePriceSymbols: ['WBNB'],
    aavePool: '0x6807dc923806fE8Fd134338EABCA509979a7e0cB',
    logRpcs: ['https://bsc-rpc.publicnode.com', 'https://bsc.drpc.org', 'https://bsc-dataseed.bnbchain.org', 'https://binance.llamarpc.com', 'https://1rpc.io/bnb'],
    logSpan: 5_000,
    blockTime: 0.75,
    liquidationGas: 900_000,
    arbGas: 450_000,
    explorer: 'https://bscscan.com',
    dexes: [
      { name: 'PancakeSwap', ...PANCAKE_V3_BSC_ETH, fees: [100, 500, 2500] },
      { name: 'Uniswap', router: '0xB971eF87ede563556b2ED4b1C0b0019111Dd85d2', quoter: '0x78D78E420Da98ad378D7799bE8f4AF69033EB077', fees: UNI_FEES },
    ],
    pairs: [
      { a: '0x55d398326f99059fF775485246999027B3197955', aSymbol: 'USDT', aDecimals: 18, b: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', bSymbol: 'WBNB', bDecimals: 18 },
      { a: '0x55d398326f99059fF775485246999027B3197955', aSymbol: 'USDT', aDecimals: 18, b: '0x2170Ed0880ac9A755fd29B2688956BD959F933F8', bSymbol: 'ETH', bDecimals: 18 },
    ],
  },
  1: {
    id: 1,
    name: 'Ethereum',
    short: 'ETH',
    color: '#627EEA',
    kind: 'evm',
    nativeSymbol: 'ETH',
    nativePriceSymbols: ['WETH'],
    aavePool: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2',
    logRpcs: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://eth.llamarpc.com', 'https://1rpc.io/eth', 'https://cloudflare-eth.com'],
    logSpan: 2_000,
    blockTime: 12,
    liquidationGas: 900_000,
    arbGas: 450_000,
    explorer: 'https://etherscan.io',
    dexes: [
      { name: 'Uniswap', router: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', quoter: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e', fees: UNI_FEES },
      { name: 'PancakeSwap', ...PANCAKE_V3_BSC_ETH, fees: [100, 500, 2500] },
    ],
    pairs: [
      { a: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', aSymbol: 'USDC', aDecimals: 6, b: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', bSymbol: 'WETH', bDecimals: 18 },
      { a: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', aSymbol: 'USDC', aDecimals: 6, b: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', bSymbol: 'WBTC', bDecimals: 8 },
    ],
  },
  101: {
    id: 101,
    name: 'Solana',
    short: 'SOL',
    color: '#9945FF',
    kind: 'solana',
    nativeSymbol: 'SOL',
    nativePriceSymbols: [],
    aavePool: '',
    logRpcs: ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'],
    blockTime: 0.4,
    liquidationGas: 0,
    arbGas: 0,
    explorer: 'https://solscan.io',
    dexes: [],
    pairs: [],
  },
};

export const FLASH_EVM_CHAINS: FlashEvmChainId[] = [8453, 42161, 56, 1];
export const FLASH_CHAIN_LIST: FlashChain[] = [8453, 42161, 56, 1, 101].map(id => FLASH_CHAINS[id as FlashChainId]);

export const isEvmChain = (id: FlashChainId): id is FlashEvmChainId => id !== SOLANA_CHAIN_ID;

/** Aave V3 flash loan premium (0.05%), read on-chain on Base and Arbitrum on 2026-12-06. */
export const FLASH_PREMIUM = 0.0005;
/** Health factor below which a position is shown as a deal to watch. */
export const WATCH_HEALTH_FACTOR = 1.05;

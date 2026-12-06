import { type FlashChainId } from './chains';

/**
 * How the user wants to flash-borrow on one chain. The calculator, the scan and the fire
 * button all read these, so a deal only shows as fireable when it fits them.
 */
export type BorrowSettings = {
  /** Scan and fire on this chain. */
  enabled: boolean;
  /** Biggest flash loan per trade, in USD. */
  maxBorrowUsd: number;
  /** Arbitrage loan size, in USD (swap deals are quoted at this size, capped by maxBorrowUsd). */
  arbSizeUsd: number;
  /** Do not fire below this estimated profit, in USD. The contract reverts below it too. */
  minProfitUsd: number;
  /** Skip deals whose gas would cost more than this, in USD. */
  maxGasUsd: number;
  /** Swap cost + slippage assumed when selling seized collateral, in percent. */
  slippagePct: number;
  /** Fire automatically when a deal fits every rule above. */
  autoFire: boolean;
};

const BASE: BorrowSettings = {
  enabled: true,
  maxBorrowUsd: 50_000,
  arbSizeUsd: 5_000,
  minProfitUsd: 1,
  maxGasUsd: 1,
  slippagePct: 0.3,
  autoFire: false,
};

export const DEFAULT_BORROW: Record<FlashChainId, BorrowSettings> = {
  8453: { ...BASE },
  42161: { ...BASE },
  56: { ...BASE },
  1: { ...BASE, maxGasUsd: 15, minProfitUsd: 20 },
  101: { ...BASE, maxGasUsd: 0.05 },
};

export function borrowFor(all: Partial<Record<FlashChainId, BorrowSettings>> | undefined, chainId: FlashChainId): BorrowSettings {
  return { ...DEFAULT_BORROW[chainId], ...(all?.[chainId] ?? {}) };
}

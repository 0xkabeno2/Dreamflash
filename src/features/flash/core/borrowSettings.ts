import { type FlashChainId } from './chains';

/**
 * How the user wants to fire on one chain. The scanner does NOT read these: it always scans
 * every chain at its own probe sizes and shows each deal's real size and profit. These rules
 * only decide whether, and how big, a deal is fired.
 */
export type BorrowSettings = {
  /** Fire on this chain (the scan runs either way). */
  enabled: boolean;
  /** Fire automatically when a deal passes every rule while the app is open. */
  autoFire: boolean;
  /** Flash loan size used at fire time, in USD, for liquidations and swaps. Any value. */
  borrowUsd: number;
  /** Do not fire below this profit, in USD (re-quoted at borrowUsd). The contract reverts below it too. */
  minProfitUsd: number;
  /** Skip deals whose gas would cost more than this, in USD. */
  maxGasUsd: number;
  /** Advanced: swap cost + slippage buffer, in percent. */
  slippagePct: number;
};

/** Settings saved by v0.3.0 and earlier. */
type LegacyBorrow = Partial<BorrowSettings> & { maxBorrowUsd?: number; arbSizeUsd?: number };

const BASE: BorrowSettings = {
  enabled: true,
  autoFire: false,
  borrowUsd: 50_000,
  minProfitUsd: 1,
  maxGasUsd: 1,
  slippagePct: 0.3,
};

export const DEFAULT_BORROW: Record<FlashChainId, BorrowSettings> = {
  8453: { ...BASE },
  42161: { ...BASE },
  56: { ...BASE },
  1: { ...BASE, maxGasUsd: 15, minProfitUsd: 20 },
  101: { ...BASE, borrowUsd: 5_000, maxGasUsd: 0.05 },
};

/** Old maxBorrowUsd becomes the new borrow amount; arbSizeUsd is dropped. Pure, covered by CI. */
export function migrateBorrow(saved: LegacyBorrow | undefined, defaults: BorrowSettings): BorrowSettings {
  if (!saved) return { ...defaults };
  const rest: LegacyBorrow = { ...saved };
  const maxBorrowUsd = rest.maxBorrowUsd;
  delete rest.maxBorrowUsd;
  delete rest.arbSizeUsd;
  const out: BorrowSettings = { ...defaults, ...rest };
  if (rest.borrowUsd === undefined && typeof maxBorrowUsd === 'number' && maxBorrowUsd > 0) out.borrowUsd = maxBorrowUsd;
  if (!Number.isFinite(out.borrowUsd) || out.borrowUsd <= 0) out.borrowUsd = defaults.borrowUsd;
  return out;
}

export function borrowFor(all: Partial<Record<FlashChainId, LegacyBorrow>> | undefined, chainId: FlashChainId): BorrowSettings {
  return migrateBorrow(all?.[chainId], DEFAULT_BORROW[chainId]);
}

/** Fixed sizes the scanner quotes swaps at, in USD. The best one is shown on the card. */
export const ARB_PROBE_USD = [1_000, 10_000, 50_000];

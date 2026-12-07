import { jupQuote, MULTI_HOP } from '../solana/kaminoFlash';
import { type FlashDeal } from './aaveScanner';
import { ARB_PROBE_USD, type BorrowSettings } from './borrowSettings';
import { SOLANA_CHAIN_ID } from './chains';

/** Mainnet mints. */
export const SOL_MINTS = {
  USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  SOL: 'So11111111111111111111111111111111111111112',
} as const;

/** Venues compared against each other (Jupiter `dexes` labels). */
const VENUES = ['Whirlpool', 'Raydium CLMM', 'Meteora DLMM'];
/** Kamino flash loan fee is tiny; Solana base + priority fee is a fraction of a cent. Kept as a buffer. */
const TX_COST_USD = 0.01;

const quote = (inputMint: string, outputMint: string, amount: bigint, dex: string) =>
  jupQuote(inputMint, outputMint, amount, dex)
    .then(q => BigInt(q.outAmount ?? '0'))
    .catch(() => BigInt(0));

async function routeAt(sizeUsd: number, rules: BorrowSettings, multiHop: boolean): Promise<FlashDeal | null> {
  const amountIn = BigInt(Math.floor(sizeUsd * 1e6));
  const buyVenues = multiHop ? [MULTI_HOP] : VENUES;
  const buys: { dex: string; out: bigint }[] = [];
  for (const dex of buyVenues) {
    const out = await quote(SOL_MINTS.USDC, SOL_MINTS.SOL, amountIn, dex);
    if (out > BigInt(0)) buys.push({ dex, out });
  }
  if (!buys.length) return null;
  buys.sort((x, y) => (y.out > x.out ? 1 : -1));
  const buy = buys[0];
  let sell: { dex: string; out: bigint } | null = null;
  for (const dex of VENUES) {
    if (dex === buy.dex) continue;
    const out = await quote(SOL_MINTS.SOL, SOL_MINTS.USDC, buy.out, dex);
    if (out > (sell ? sell.out : BigInt(0))) sell = { dex, out };
  }
  if (!sell) return null;
  const backUsd = Number(sell.out) / 1e6;
  const slipUsd = sizeUsd * (rules.slippagePct / 100) * 0.1;
  const est = backUsd - sizeUsd - slipUsd - TX_COST_USD;
  let blockedBy: string | undefined;
  if (!rules.enabled) blockedBy = 'Trading is off on Solana';
  else if (TX_COST_USD > rules.maxGasUsd) blockedBy = `Fees above your $${rules.maxGasUsd} cap`;
  else if (est < rules.minProfitUsd) blockedBy = est <= 0 ? 'No price gap right now' : `Profit below your $${rules.minProfitUsd} minimum`;
  const buyLabel = buy.dex === MULTI_HOP ? 'Jupiter multi-hop' : buy.dex;
  return {
    id: `${SOLANA_CHAIN_ID}:arb:USDC-SOL${multiHop ? ':multi' : ''}`,
    chainId: SOLANA_CHAIN_ID,
    kind: 'arb',
    protocol: `${buyLabel} → ${sell.dex}`,
    user: multiHop ? 'USDC/SOL multi-hop' : 'USDC/SOL',
    healthFactor: 0,
    liquidatable: !blockedBy,
    collateral: { asset: SOL_MINTS.SOL, symbol: 'SOL', usd: sizeUsd },
    debt: { asset: SOL_MINTS.USDC, symbol: 'USDC', usd: sizeUsd },
    bonus: 1,
    debtToCoverUsd: sizeUsd,
    flashFeeUsd: 0,
    swapCostUsd: Math.max(0, sizeUsd - backUsd) + slipUsd,
    gasUsd: TX_COST_USD,
    estProfitUsd: est,
    blockedBy,
    arb: { asset: SOL_MINTS.USDC, amount: amountIn.toString(), mid: SOL_MINTS.SOL, router1: '', fee1: 0, router2: '', fee2: 0, dex1: buy.dex, dex2: sell.dex },
    updatedAt: Date.now(),
  };
}

const best = (list: (FlashDeal | null)[]) => list.filter((d): d is FlashDeal => !!d).sort((a, b) => b.estProfitUsd - a.estProfitUsd)[0];

/**
 * USDC → SOL on one venue (or Jupiter's multi-hop route), SOL → USDC on another. The scan quotes
 * fixed probe sizes and shows the best; fire time passes `sizeUsd` (the user's borrow amount).
 */
export async function scanSolanaArbs(rules: BorrowSettings, sizeUsd?: number): Promise<FlashDeal[]> {
  // two probe sizes keep the free Jupiter tier under its rate limit
  const sizes = sizeUsd ? [Math.max(1, sizeUsd)] : ARB_PROBE_USD.slice(0, 2);
  const out: FlashDeal[] = [];
  for (const multiHop of [false, true]) {
    const found: (FlashDeal | null)[] = [];
    for (const s of sizes) found.push(await routeAt(s, rules, multiHop).catch(() => null));
    const b = best(found);
    if (b) out.push(b);
  }
  return out;
}

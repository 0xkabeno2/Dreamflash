import { type FlashDeal } from './aaveScanner';
import { type BorrowSettings } from './borrowSettings';
import { SOLANA_CHAIN_ID } from './chains';

const JUP = 'https://lite-api.jup.ag/swap/v1/quote';
/** Mainnet mints. */
export const SOL_MINTS = {
  USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  SOL: 'So11111111111111111111111111111111111111112',
} as const;

/** Venues compared against each other (Jupiter `dexes` labels). */
const VENUES = ['Whirlpool', 'Raydium CLMM', 'Meteora DLMM'];
/** Kamino flash loan fee is tiny; Solana base + priority fee is a fraction of a cent. Kept as a buffer. */
const TX_COST_USD = 0.01;

type JupQuote = { outAmount: string };

async function quote(inputMint: string, outputMint: string, amount: bigint, dex: string): Promise<bigint> {
  const url = `${JUP}?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount.toString()}&slippageBps=10&onlyDirectRoutes=true&dexes=${encodeURIComponent(dex)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`jupiter ${res.status}`);
  const j = (await res.json()) as JupQuote;
  return BigInt(j.outAmount ?? '0');
}

/**
 * USDC → SOL on one venue, SOL → USDC on another, at the user's arb size. Execute-only: no
 * token balances are read or shown, only the price gap.
 */
export async function scanSolanaArbs(rules: BorrowSettings): Promise<FlashDeal[]> {
  const sizeUsd = Math.max(1, Math.min(rules.arbSizeUsd, rules.maxBorrowUsd));
  const amountIn = BigInt(Math.floor(sizeUsd * 1e6));
  const buys: { dex: string; out: bigint }[] = [];
  for (const dex of VENUES) {
    const out = await quote(SOL_MINTS.USDC, SOL_MINTS.SOL, amountIn, dex).catch(() => BigInt(0));
    if (out > BigInt(0)) buys.push({ dex, out });
  }
  if (!buys.length) return [];
  buys.sort((x, y) => (y.out > x.out ? 1 : -1));
  const buy = buys[0];
  let sell: { dex: string; out: bigint } | null = null;
  for (const dex of VENUES) {
    if (dex === buy.dex) continue;
    const out = await quote(SOL_MINTS.SOL, SOL_MINTS.USDC, buy.out, dex).catch(() => BigInt(0));
    if (out > (sell ? sell.out : BigInt(0))) sell = { dex, out };
  }
  if (!sell) return [];
  const backUsd = Number(sell.out) / 1e6;
  const slipUsd = sizeUsd * (rules.slippagePct / 100) * 0.1;
  const est = backUsd - sizeUsd - slipUsd - TX_COST_USD;
  let blockedBy: string | undefined;
  if (TX_COST_USD > rules.maxGasUsd) blockedBy = `Fees above your $${rules.maxGasUsd} cap`;
  else if (est < rules.minProfitUsd) blockedBy = est <= 0 ? 'No price gap right now' : `Profit below your $${rules.minProfitUsd} minimum`;
  return [
    {
      id: `${SOLANA_CHAIN_ID}:arb:USDC-SOL`,
      chainId: SOLANA_CHAIN_ID,
      kind: 'arb',
      protocol: `${buy.dex} → ${sell.dex}`,
      user: 'USDC/SOL',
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
    },
  ];
}

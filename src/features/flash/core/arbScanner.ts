import { BigNumber } from '@ethersproject/bignumber';

import { quoterIface, multicall, gasCostUsd, type FlashDeal } from './aaveScanner';
import { type BorrowSettings } from './borrowSettings';
import { FLASH_CHAINS, FLASH_PREMIUM, type FlashEvmChainId, type SwapPair } from './chains';

type Route = { dex: string; router: string; quoter: string; fee: number };

const first = (data: string) => (data && data.length >= 66 ? BigInt(BigNumber.from(data.slice(0, 66)).toString()) : BigInt(0));

async function quoteAll(chainId: FlashEvmChainId, routes: Route[], tokenIn: string, tokenOut: string, amountIn: bigint) {
  const res = await multicall(
    chainId,
    routes.map(r => ({
      target: r.quoter,
      callData: quoterIface.encodeFunctionData('quoteExactInputSingle', [[tokenIn, tokenOut, amountIn.toString(), r.fee, 0]]),
    }))
  );
  return res.map((r, i) => ({ route: routes[i], out: r.success ? first(r.returnData) : BigInt(0) }));
}

/**
 * Flash arbitrage for one pair: borrow the stable side, buy the other token where it is
 * cheapest, sell it back where it is dearest (never the same pool twice), repay, keep the rest.
 * Quotes are live from each DEX's on-chain quoter at the user's arb size.
 */
async function arbForPair(chainId: FlashEvmChainId, pair: SwapPair, rules: BorrowSettings, gasUsd: number): Promise<FlashDeal | null> {
  const chain = FLASH_CHAINS[chainId];
  const routes: Route[] = chain.dexes.flatMap(d => d.fees.map(fee => ({ dex: d.name, router: d.router, quoter: d.quoter, fee })));
  const sizeUsd = Math.max(1, Math.min(rules.arbSizeUsd, rules.maxBorrowUsd));
  // Token A is a dollar stable on every configured pair.
  const amountIn = BigInt(Math.floor(sizeUsd * 10 ** pair.aDecimals));

  const buys = (await quoteAll(chainId, routes, pair.a, pair.b, amountIn)).filter(q => q.out > BigInt(0));
  if (!buys.length) return null;
  buys.sort((x, y) => (y.out > x.out ? 1 : y.out < x.out ? -1 : 0));
  const buy = buys[0];

  const sells = (await quoteAll(chainId, routes, pair.b, pair.a, buy.out)).filter(
    q => q.out > BigInt(0) && !(q.route.router === buy.route.router && q.route.fee === buy.route.fee)
  );
  if (!sells.length) return null;
  sells.sort((x, y) => (y.out > x.out ? 1 : y.out < x.out ? -1 : 0));
  const sell = sells[0];

  const backUsd = Number(sell.out) / 10 ** pair.aDecimals;
  const flashFeeUsd = sizeUsd * FLASH_PREMIUM;
  const slipUsd = sizeUsd * (rules.slippagePct / 100) * 0.1; // quotes are exact; keep a small buffer for the block delay
  const est = backUsd - sizeUsd - flashFeeUsd - slipUsd - gasUsd;
  const midUsd = sizeUsd; // what was bought is worth what was paid, at the buy quote

  let blockedBy: string | undefined;
  if (gasUsd > rules.maxGasUsd) blockedBy = `Gas $${gasUsd.toFixed(2)} is above your $${rules.maxGasUsd} cap`;
  else if (est < rules.minProfitUsd) blockedBy = est <= 0 ? 'No price gap right now' : `Profit below your $${rules.minProfitUsd} minimum`;

  return {
    id: `${chainId}:arb:${pair.aSymbol}-${pair.bSymbol}`,
    chainId,
    kind: 'arb',
    protocol: `${buy.route.dex} ${buy.route.fee / 10_000}% → ${sell.route.dex} ${sell.route.fee / 10_000}%`,
    user: `${pair.aSymbol}/${pair.bSymbol}`,
    healthFactor: 0,
    liquidatable: !blockedBy,
    collateral: { asset: pair.b, symbol: pair.bSymbol, usd: midUsd },
    debt: { asset: pair.a, symbol: pair.aSymbol, usd: sizeUsd },
    bonus: 1,
    debtToCoverUsd: sizeUsd,
    flashFeeUsd,
    swapCostUsd: Math.max(0, sizeUsd - backUsd) + slipUsd,
    gasUsd,
    estProfitUsd: est,
    blockedBy,
    arb: {
      asset: pair.a,
      amount: amountIn.toString(),
      mid: pair.b,
      router1: buy.route.router,
      fee1: buy.route.fee,
      router2: sell.route.router,
      fee2: sell.route.fee,
      dex1: buy.route.dex,
      dex2: sell.route.dex,
    },
    updatedAt: Date.now(),
  };
}

export async function scanArbs(chainId: FlashEvmChainId, rules: BorrowSettings): Promise<FlashDeal[]> {
  const chain = FLASH_CHAINS[chainId];
  const gasUsd = await gasCostUsd(chainId, chain.arbGas).catch(() => 0);
  const out: FlashDeal[] = [];
  for (const pair of chain.pairs) {
    const d = await arbForPair(chainId, pair, rules, gasUsd).catch(() => null);
    if (d) out.push(d);
  }
  return out;
}

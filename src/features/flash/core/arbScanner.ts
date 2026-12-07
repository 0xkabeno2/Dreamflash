import { BigNumber } from '@ethersproject/bignumber';

import { quoterIface, multicall, gasCostUsd, type FlashDeal } from './aaveScanner';
import { ARB_PROBE_USD, type BorrowSettings } from './borrowSettings';
import { FLASH_CHAINS, FLASH_PREMIUM, type FlashEvmChainId, type SwapPair } from './chains';

type Route = { dex: string; router: string; quoter: string; fee: number };
type Leg = { route: Route; out: bigint };
type Token = { address: string; symbol: string; decimals: number };

const first = (data: string) => (data && data.length >= 66 ? BigInt(BigNumber.from(data.slice(0, 66)).toString()) : BigInt(0));
const byOut = (x: Leg, y: Leg) => (y.out > x.out ? 1 : y.out < x.out ? -1 : 0);
const routesOf = (chainId: FlashEvmChainId): Route[] =>
  FLASH_CHAINS[chainId].dexes.flatMap(d => d.fees.map(fee => ({ dex: d.name, router: d.router, quoter: d.quoter, fee })));

async function quoteAll(chainId: FlashEvmChainId, routes: Route[], tokenIn: string, tokenOut: string, amountIn: bigint): Promise<Leg[]> {
  const res = await multicall(
    chainId,
    routes.map(r => ({
      target: r.quoter,
      callData: quoterIface.encodeFunctionData('quoteExactInputSingle', [[tokenIn, tokenOut, amountIn.toString(), r.fee, 0]]),
    }))
  );
  return res.map((r, i) => ({ route: routes[i], out: r.success ? first(r.returnData) : BigInt(0) })).filter(q => q.out > BigInt(0)).sort(byOut);
}

function verdict(rules: BorrowSettings, chainName: string, gasUsd: number, est: number) {
  if (!rules.enabled) return `Trading is off on ${chainName}`;
  if (gasUsd > rules.maxGasUsd) return `Gas $${gasUsd.toFixed(2)} is above your $${rules.maxGasUsd} cap`;
  if (est < rules.minProfitUsd) return est <= 0 ? 'No price gap right now' : `Profit below your $${rules.minProfitUsd} minimum`;
  return undefined;
}

/**
 * Two-pool flash arbitrage: borrow the stable side, buy the other token where it is cheapest,
 * sell it back where it is dearest (never the same pool twice), repay, keep the rest.
 */
async function arbForPair(chainId: FlashEvmChainId, pair: SwapPair, rules: BorrowSettings, gasUsd: number, sizeUsd: number): Promise<FlashDeal | null> {
  const chain = FLASH_CHAINS[chainId];
  const routes = routesOf(chainId);
  const amountIn = BigInt(Math.floor(sizeUsd * 10 ** pair.aDecimals));
  const buys = await quoteAll(chainId, routes, pair.a, pair.b, amountIn);
  if (!buys.length) return null;
  const buy = buys[0];
  const sells = (await quoteAll(chainId, routes, pair.b, pair.a, buy.out)).filter(q => !(q.route.router === buy.route.router && q.route.fee === buy.route.fee));
  if (!sells.length) return null;
  const sell = sells[0];

  const backUsd = Number(sell.out) / 10 ** pair.aDecimals;
  const flashFeeUsd = sizeUsd * FLASH_PREMIUM;
  const slipUsd = sizeUsd * (rules.slippagePct / 100) * 0.1; // quotes are exact; keep a small buffer for the block delay
  const est = backUsd - sizeUsd - flashFeeUsd - slipUsd - gasUsd;
  const blockedBy = verdict(rules, chain.name, gasUsd, est);

  return {
    id: `${chainId}:arb:${pair.aSymbol}-${pair.bSymbol}`,
    chainId,
    kind: 'arb',
    protocol: `${buy.route.dex} ${buy.route.fee / 10_000}% → ${sell.route.dex} ${sell.route.fee / 10_000}%`,
    user: `${pair.aSymbol}/${pair.bSymbol}`,
    healthFactor: 0,
    liquidatable: !blockedBy,
    collateral: { asset: pair.b, symbol: pair.bSymbol, usd: sizeUsd },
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

/**
 * Triangular flash arbitrage: stable → X → Y → stable, each leg on its best pool. Fired through
 * the executor's arbMulti (up to 4 hops in one flash loan).
 */
async function triangle(chainId: FlashEvmChainId, a: Token, x: Token, y: Token, rules: BorrowSettings, gasUsd: number, sizeUsd: number): Promise<FlashDeal | null> {
  const chain = FLASH_CHAINS[chainId];
  const routes = routesOf(chainId);
  const amountIn = BigInt(Math.floor(sizeUsd * 10 ** a.decimals));
  const path = [x, y, a];
  const legs: Leg[] = [];
  let amt = amountIn;
  let tokenIn = a.address;
  for (const t of path) {
    const q = await quoteAll(chainId, routes, tokenIn, t.address, amt);
    if (!q.length) return null;
    legs.push(q[0]);
    amt = q[0].out;
    tokenIn = t.address;
  }
  const backUsd = Number(amt) / 10 ** a.decimals;
  const flashFeeUsd = sizeUsd * FLASH_PREMIUM;
  const slipUsd = sizeUsd * (rules.slippagePct / 100) * 0.15;
  const est = backUsd - sizeUsd - flashFeeUsd - slipUsd - gasUsd;
  const blockedBy = verdict(rules, chain.name, gasUsd, est);
  const hops = legs.map((l, i) => ({ router: l.route.router, tokenOut: path[i].address, fee: l.route.fee, dex: l.route.dex, symbol: path[i].symbol }));
  return {
    id: `${chainId}:tri:${a.symbol}-${x.symbol}-${y.symbol}`,
    chainId,
    kind: 'arb',
    protocol: hops.map(h => `${h.dex} ${h.fee / 10_000}%`).join(' → '),
    user: `${a.symbol}→${x.symbol}→${y.symbol}→${a.symbol}`,
    healthFactor: 0,
    liquidatable: !blockedBy,
    collateral: { asset: x.address, symbol: x.symbol, usd: sizeUsd },
    debt: { asset: a.address, symbol: a.symbol, usd: sizeUsd },
    bonus: 1,
    debtToCoverUsd: sizeUsd,
    flashFeeUsd,
    swapCostUsd: Math.max(0, sizeUsd - backUsd) + slipUsd,
    gasUsd,
    estProfitUsd: est,
    blockedBy,
    hops,
    arb: {
      asset: a.address,
      amount: amountIn.toString(),
      mid: x.address,
      router1: hops[0].router,
      fee1: hops[0].fee,
      router2: hops[1].router,
      fee2: hops[1].fee,
      dex1: hops[0].dex,
      dex2: hops.slice(1).map(h => h.dex).join(' → '),
    },
    updatedAt: Date.now(),
  };
}

const bestOf = (list: (FlashDeal | null)[]) => list.filter((d): d is FlashDeal => !!d).sort((p, q) => q.estProfitUsd - p.estProfitUsd)[0];

/** Every two-pool pair and every triangle the chain's pairs make, as candidate jobs. */
function jobs(chainId: FlashEvmChainId) {
  const chain = FLASH_CHAINS[chainId];
  const out: { id: string; run: (rules: BorrowSettings, gasUsd: number, multiGasUsd: number, size: number) => Promise<FlashDeal | null> }[] = [];
  for (const pair of chain.pairs) {
    out.push({ id: `${chainId}:arb:${pair.aSymbol}-${pair.bSymbol}`, run: (r, g, _m, s) => arbForPair(chainId, pair, r, g, s) });
  }
  const tokens = chain.pairs.map(p => ({ address: p.b, symbol: p.bSymbol, decimals: p.bDecimals }));
  const p0 = chain.pairs[0];
  if (p0) {
    const a = { address: p0.a, symbol: p0.aSymbol, decimals: p0.aDecimals };
    for (const x of tokens) for (const y of tokens) {
      if (x.address === y.address) continue;
      out.push({ id: `${chainId}:tri:${a.symbol}-${x.symbol}-${y.symbol}`, run: (r, _g, m, s) => triangle(chainId, a, x, y, r, m, s) });
    }
  }
  return out;
}

/**
 * The scan quotes every pair and triangle at fixed probe sizes and keeps the best size for each.
 * Fire time passes `sizeUsd` (the user's borrow amount) and `onlyId` to re-quote one deal.
 */
export async function scanArbs(chainId: FlashEvmChainId, rules: BorrowSettings, opts: { sizeUsd?: number; onlyId?: string } = {}): Promise<FlashDeal[]> {
  const chain = FLASH_CHAINS[chainId];
  const [gasUsd, multiGasUsd] = await Promise.all([
    gasCostUsd(chainId, chain.arbGas).catch(() => 0),
    gasCostUsd(chainId, Math.round(chain.arbGas * 1.5)).catch(() => 0),
  ]);
  const sizes = opts.sizeUsd ? [Math.max(1, opts.sizeUsd)] : ARB_PROBE_USD;
  const out: FlashDeal[] = [];
  for (const job of jobs(chainId)) {
    if (opts.onlyId && job.id !== opts.onlyId) continue;
    // triangles cost three quotes per size: probe them at the middle size only while scanning
    const jobSizes = !opts.sizeUsd && job.id.includes(':tri:') ? [ARB_PROBE_USD[1]] : sizes;
    const found: (FlashDeal | null)[] = [];
    for (const s of jobSizes) found.push(await job.run(rules, gasUsd, multiGasUsd, s).catch(() => null));
    const b = bestOf(found);
    if (b) out.push(b);
  }
  return out;
}

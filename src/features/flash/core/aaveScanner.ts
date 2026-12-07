import { Contract } from '@ethersproject/contracts';
import { Interface } from '@ethersproject/abi';
import { BigNumber } from '@ethersproject/bignumber';

import { type BorrowSettings } from './borrowSettings';
import { FLASH_CHAINS, FLASH_PREMIUM, MULTICALL3, WATCH_HEALTH_FACTOR, type FlashChainId, type FlashEvmChainId } from './chains';
import { logRpcUrls, publicProvider, withRpc } from './rpc';

// ============ ABIs ========================================================== //

const POOL_ABI = [
  'event Borrow(address indexed reserve, address user, address indexed onBehalfOf, uint256 amount, uint8 interestRateMode, uint256 borrowRate, uint16 indexed referralCode)',
  'function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)',
  'function getReservesList() view returns (address[])',
  'function getUserConfiguration(address user) view returns (uint256)',
  'function getReserveData(address asset) view returns (uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt)',
  'function ADDRESSES_PROVIDER() view returns (address)',
  'function getUserEMode(address user) view returns (uint256)',
  'function getEModeCategoryData(uint8 id) view returns ((uint16 ltv, uint16 liquidationThreshold, uint16 liquidationBonus, address priceSource, string label))',
  'function getEModeCategoryCollateralConfig(uint8 id) view returns ((uint16 ltv, uint16 liquidationThreshold, uint16 liquidationBonus))',
  'function getEModeCategoryCollateralBitmap(uint8 id) view returns (uint128)',
];
const MULTICALL_ABI = [
  'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)',
];
const ERC20_ABI = ['function balanceOf(address) view returns (uint256)', 'function symbol() view returns (string)'];
const ORACLE_ABI = ['function getAssetPrice(address) view returns (uint256)'];
const PROVIDER_ABI = ['function getPriceOracle() view returns (address)'];
const QUOTER_ABI = [
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
];

const poolIface = new Interface(POOL_ABI);
const erc20Iface = new Interface(ERC20_ABI);
const oracleIface = new Interface(ORACLE_ABI);
export const quoterIface = new Interface(QUOTER_ABI);
const mcIface = new Interface(MULTICALL_ABI);
const BORROW_TOPIC = poolIface.getEventTopic('Borrow');

// ============ Types ========================================================= //

export type DealSide = { asset: string; symbol: string; usd: number };

/** What the executor needs to fire a liquidation. Amounts are raw token units as strings. */
export type LiquidationFire = { collateral: string; debt: string; user: string; debtToCover: string; router: string; fee: number; dex: string };
/** What the executor needs to fire an arbitrage. */
export type ArbFire = { asset: string; amount: string; mid: string; router1: string; fee1: number; router2: string; fee2: number; dex1: string; dex2: string };

export type FlashDeal = {
  id: string;
  chainId: FlashChainId;
  kind: 'liquidation' | 'arb';
  protocol: string;
  /** Borrower for liquidations; the pair for arbs. */
  user: string;
  healthFactor: number;
  /** True when it can be fired right now and fits the user's rules. */
  liquidatable: boolean;
  collateral: DealSide;
  debt: DealSide;
  bonus: number;
  debtToCoverUsd: number;
  flashFeeUsd: number;
  swapCostUsd: number;
  gasUsd: number;
  estProfitUsd: number;
  /** Why it is not fireable, when it is not. */
  blockedBy?: string;
  /** Liquidations: every collateral and debt of the position, from Aave. */
  collateralTotalUsd?: number;
  debtTotalUsd?: number;
  collaterals?: { symbol: string; usd: number; bonusPct: number }[];
  /** Liquidations: bonus came from the borrower's e-mode category. */
  eModeBonus?: boolean;
  /** Share of the bonus kept by the Aave treasury (0-1). */
  protocolFeeShare?: number;
  /** Swaps: the hops of a multi-hop route (tokens after the loan asset). */
  hops?: { router: string; tokenOut: string; fee: number; dex: string; symbol: string }[];
  /** Watched position whose details could not be read this scan. */
  partial?: boolean;
  liq?: LiquidationFire;
  arb?: ArbFire;
  updatedAt: number;
};

// ============ Multicall ===================================================== //

export type Call = { target: string; callData: string };
export type CallResult = { success: boolean; returnData: string };

export async function multicall(chainId: FlashEvmChainId, calls: Call[], chunkSize = 100): Promise<CallResult[]> {
  const out: CallResult[] = [];
  for (let i = 0; i < calls.length; i += chunkSize) out.push(...(await multicallChunk(chainId, calls.slice(i, i + chunkSize))));
  return out;
}

/**
 * One aggregate3 call. Public nodes cap eth_call gas and answer an oversized batch with an
 * empty "0x" (the Arbitrum "empty answer"); when every node refuses, split it and retry.
 */
async function multicallChunk(chainId: FlashEvmChainId, calls: Call[]): Promise<CallResult[]> {
  const chunk = calls.map(c => ({ ...c, allowFailure: true }));
  const data = mcIface.encodeFunctionData('aggregate3', [chunk]);
  try {
    const res = await withRpc(chainId, async p => {
      const raw = await p.call({ to: MULTICALL3, data });
      if (!raw || raw === '0x') throw new Error('missing revert data');
      return mcIface.decodeFunctionResult('aggregate3', raw)[0] as CallResult[];
    });
    return res.map(r => ({ success: r.success, returnData: r.returnData }));
  } catch (e) {
    if (calls.length <= 10) throw e;
    const half = Math.ceil(calls.length / 2);
    return [...(await multicallChunk(chainId, calls.slice(0, half))), ...(await multicallChunk(chainId, calls.slice(half)))];
  }
}

const big = (r: CallResult | undefined) => (r?.success && r.returnData.length >= 66 ? BigInt(BigNumber.from(r.returnData.slice(0, 66)).toString()) : BigInt(0));

// ============ Borrower discovery ============================================ //

/**
 * Reads Borrow events for [fromBlock, toBlock], newest first, with at most `budget` getLogs
 * calls. Each refusal halves the range AND moves to the next node (user APIs first, then
 * public ones), so one picky node never stalls a chain. Returns the users and the lowest
 * block fully read, so a long backfill continues on the next scan instead of hanging.
 */
export async function fetchBorrowers(
  chainId: FlashEvmChainId,
  fromBlock: number,
  toBlock: number,
  budget = 40
): Promise<{ users: string[]; lowest: number }> {
  const chain = FLASH_CHAINS[chainId];
  const urls = logRpcUrls(chainId);
  const users = new Set<string>();
  let end = toBlock;
  let span = Math.min(chain.logSpan ?? 5_000, toBlock - fromBlock + 1);
  let rpcIndex = 0;
  let calls = 0;
  let failures = 0;
  while (end >= fromBlock && calls < budget && failures < urls.length * 3) {
    const start = Math.max(fromBlock, end - span + 1);
    const url = urls[rpcIndex % urls.length];
    calls++;
    try {
      const logs = await publicProvider(url, chainId).getLogs({ address: chain.aavePool, topics: [BORROW_TOPIC], fromBlock: start, toBlock: end });
      for (const log of logs) if (log.topics[2]) users.add(('0x' + log.topics[2].slice(26)).toLowerCase());
      end = start - 1;
      failures = 0;
    } catch {
      failures++;
      rpcIndex++;
      if (span > 100) span = Math.max(100, Math.floor(span / 2));
    }
  }
  return { users: [...users], lowest: end + 1 };
}

export async function getBlockNumber(chainId: FlashEvmChainId): Promise<number> {
  return withRpc(chainId, p => p.getBlockNumber());
}

// ============ Health check ================================================== //

export type Health = { user: string; healthFactor: number; collateralUsd: number; debtUsd: number };

export async function checkHealth(chainId: FlashEvmChainId, users: string[]): Promise<Health[]> {
  if (!users.length) return [];
  const pool = FLASH_CHAINS[chainId].aavePool;
  const res = await multicall(
    chainId,
    users.map(u => ({ target: pool, callData: poolIface.encodeFunctionData('getUserAccountData', [u]) }))
  );
  const out: Health[] = [];
  res.forEach((r, i) => {
    if (!r.success) return;
    try {
      const d = poolIface.decodeFunctionResult('getUserAccountData', r.returnData);
      const debtUsd = Number(d.totalDebtBase.toString()) / 1e8;
      if (debtUsd <= 0) return;
      out.push({
        user: users[i],
        healthFactor: Number(BigNumber.from(d.healthFactor).div(BigNumber.from(10).pow(12)).toString()) / 1e6,
        collateralUsd: Number(d.totalCollateralBase.toString()) / 1e8,
        debtUsd,
      });
    } catch {
      // one bad answer never sinks the whole scan
    }
  });
  return out;
}

// ============ Reserves and prices =========================================== //

type Reserve = { asset: string; symbol: string; aToken: string; vDebt: string; bonus: number; decimals: number; id: number; eMode: number; protocolFee: number };
const reserveCache = new Map<FlashEvmChainId, { reserves: Reserve[]; oracle: string; at: number }>();

async function getReserves(chainId: FlashEvmChainId) {
  const cached = reserveCache.get(chainId);
  if (cached && Date.now() - cached.at < 3_600_000) return cached;
  const poolAddr = FLASH_CHAINS[chainId].aavePool;
  const { list, oracle } = await withRpc(chainId, async p => {
    const pool = new Contract(poolAddr, POOL_ABI, p);
    const l: string[] = await pool.getReservesList();
    const ap = new Contract(await pool.ADDRESSES_PROVIDER(), PROVIDER_ABI, p);
    return { list: l, oracle: (await ap.getPriceOracle()) as string };
  });
  const data = await multicall(
    chainId,
    list.flatMap(a => [
      { target: poolAddr, callData: poolIface.encodeFunctionData('getReserveData', [a]) },
      { target: a, callData: erc20Iface.encodeFunctionData('symbol') },
    ])
  );
  const reserves: Reserve[] = [];
  list.forEach((asset, i) => {
    try {
      const rd = poolIface.decodeFunctionResult('getReserveData', data[i * 2].returnData);
      const conf = BigInt(rd.configuration.toString());
      let symbol = '?';
      try {
        symbol = erc20Iface.decodeFunctionResult('symbol', data[i * 2 + 1].returnData)[0];
      } catch {
        // non-standard symbol
      }
      reserves.push({
        asset,
        symbol,
        aToken: rd.aTokenAddress,
        vDebt: rd.variableDebtTokenAddress,
        bonus: Number((conf >> BigInt(32)) & BigInt(0xffff)) / 10_000,
        decimals: Number((conf >> BigInt(48)) & BigInt(0xff)),
        id: Number(rd.id),
        // Aave 3.0/3.1 kept the asset's e-mode category in bits 168-175 (0 on 3.2+).
        eMode: Number((conf >> BigInt(168)) & BigInt(0xff)),
        // Share of the bonus that goes to the Aave treasury, bits 152-167 (bps).
        protocolFee: Number((conf >> BigInt(152)) & BigInt(0xffff)) / 10_000,
      });
    } catch {
      // keep the reserve index aligned with getUserConfiguration bits
      reserves.push({ asset, symbol: '?', aToken: '', vDebt: '', bonus: 0, decimals: 18, id: i, eMode: 0, protocolFee: 0 });
    }
  });
  const entry = { reserves, oracle, at: Date.now() };
  reserveCache.set(chainId, entry);
  return entry;
}

/** Native token price in USD (from the Aave oracle), cached for a few minutes. */
const nativePriceCache = new Map<FlashEvmChainId, { usd: number; at: number }>();
export async function nativePriceUsd(chainId: FlashEvmChainId): Promise<number> {
  const c = nativePriceCache.get(chainId);
  if (c && Date.now() - c.at < 300_000) return c.usd;
  const { reserves, oracle } = await getReserves(chainId);
  const r = reserves.find(x => FLASH_CHAINS[chainId].nativePriceSymbols.includes(x.symbol));
  if (!r) return 0;
  const [res] = await multicall(chainId, [{ target: oracle, callData: oracleIface.encodeFunctionData('getAssetPrice', [r.asset]) }]);
  const usd = Number(big(res)) / 1e8;
  nativePriceCache.set(chainId, { usd, at: Date.now() });
  return usd;
}

export async function gasCostUsd(chainId: FlashEvmChainId, gasUnits: number): Promise<number> {
  const [gasPrice, price] = await Promise.all([withRpc(chainId, p => p.getGasPrice()), nativePriceUsd(chainId)]);
  return ((Number(gasPrice.toString()) * gasUnits) / 1e18) * price;
}

// ============ Quotes ======================================================== //

export type Quote = { dex: string; router: string; fee: number; out: bigint };

/** Best quote for tokenIn -> tokenOut across every DEX and fee tier configured on the chain. */
export async function bestQuote(chainId: FlashEvmChainId, tokenIn: string, tokenOut: string, amountIn: bigint): Promise<Quote | null> {
  if (amountIn <= BigInt(0) || tokenIn.toLowerCase() === tokenOut.toLowerCase()) return null;
  const routes = FLASH_CHAINS[chainId].dexes.flatMap(d => d.fees.map(fee => ({ dex: d.name, router: d.router, quoter: d.quoter, fee })));
  const res = await multicall(
    chainId,
    routes.map(r => ({
      target: r.quoter,
      callData: quoterIface.encodeFunctionData('quoteExactInputSingle', [[tokenIn, tokenOut, amountIn.toString(), r.fee, 0]]),
    }))
  );
  let best: Quote | null = null as Quote | null;
  for (let i = 0; i < res.length; i++) {
    const out = big(res[i]);
    if (out > (best ? best.out : BigInt(0))) best = { dex: routes[i].dex, router: routes[i].router, fee: routes[i].fee, out };
  }
  return best;
}

// ============ Deal details ================================================== //

/** The liquidation bonus the borrower's e-mode gives, per reserve id, or null when not in e-mode. */
async function eModeBonuses(chainId: FlashEvmChainId, user: string, reserves: Reserve[]): Promise<Map<number, number> | null> {
  const pool = FLASH_CHAINS[chainId].aavePool;
  const [modeRes] = await multicall(chainId, [{ target: pool, callData: poolIface.encodeFunctionData('getUserEMode', [user]) }]);
  const cat = Number(big(modeRes));
  if (!cat) return null;
  const [cfg32, bitmap, cfg30] = await multicall(chainId, [
    { target: pool, callData: poolIface.encodeFunctionData('getEModeCategoryCollateralConfig', [cat]) },
    { target: pool, callData: poolIface.encodeFunctionData('getEModeCategoryCollateralBitmap', [cat]) },
    { target: pool, callData: poolIface.encodeFunctionData('getEModeCategoryData', [cat]) },
  ]);
  const out = new Map<number, number>();
  if (cfg32?.success && bitmap?.success) {
    // Aave 3.2+: the category lists its collateral assets in a bitmap.
    const c = poolIface.decodeFunctionResult('getEModeCategoryCollateralConfig', cfg32.returnData)[0];
    const bonus = Number(c.liquidationBonus) / 10_000;
    const bits = big(bitmap);
    if (bonus > 1) for (const r of reserves) if ((bits >> BigInt(r.id)) & BigInt(1)) out.set(r.id, bonus);
    return out;
  }
  if (cfg30?.success) {
    // Aave 3.0/3.1: an asset belongs to the category set in its own config.
    const c = poolIface.decodeFunctionResult('getEModeCategoryData', cfg30.returnData)[0];
    const bonus = Number(c.liquidationBonus) / 10_000;
    if (bonus > 1) for (const r of reserves) if (r.eMode === cat) out.set(r.id, bonus);
  }
  return out;
}

/**
 * Builds a deal for one position from everything Aave holds for it: every collateral and every
 * debt, the real liquidation bonus (e-mode when the borrower uses it, minus the treasury's
 * share), and a live DEX quote for the seized collateral, minus the flash fee and gas.
 * The scan calls it with no cap (the real size the protocol allows); fire time caps it at the
 * user's borrow amount and re-quotes.
 */
export async function buildDeal(chainId: FlashEvmChainId, h: Health, rules: BorrowSettings, capUsd = Number.POSITIVE_INFINITY): Promise<FlashDeal | null> {
  const chain = FLASH_CHAINS[chainId];
  const { reserves, oracle } = await getReserves(chainId);
  const [cfgRes] = await multicall(chainId, [{ target: chain.aavePool, callData: poolIface.encodeFunctionData('getUserConfiguration', [h.user]) }]);
  if (!cfgRes?.success) return null;
  const cfg = big(cfgRes);
  const used = reserves
    .map(r => ({ r, borrowing: ((cfg >> BigInt(2 * r.id)) & BigInt(1)) === BigInt(1), coll: ((cfg >> BigInt(2 * r.id + 1)) & BigInt(1)) === BigInt(1) }))
    .filter(x => (x.borrowing || x.coll) && x.r.aToken);
  if (!used.length) return null;
  const [res, eMode] = await Promise.all([
    multicall(
      chainId,
      used.flatMap(({ r }) => [
        { target: oracle, callData: oracleIface.encodeFunctionData('getAssetPrice', [r.asset]) },
        { target: r.aToken, callData: erc20Iface.encodeFunctionData('balanceOf', [h.user]) },
        { target: r.vDebt, callData: erc20Iface.encodeFunctionData('balanceOf', [h.user]) },
      ])
    ),
    eModeBonuses(chainId, h.user, reserves).catch(() => null),
  ]);
  type Side = DealSide & { price: number; decimals: number; bonus: number; protocolFee: number; eMode: boolean };
  const colls: Side[] = [];
  const debts: Side[] = [];
  for (let i = 0; i < used.length; i++) {
    const { r, coll: isColl, borrowing } = used[i];
    const price = Number(big(res[i * 3])) / 1e8;
    if (!price) continue;
    const scale = 10 ** r.decimals;
    const collUsd = (Number(big(res[i * 3 + 1])) / scale) * price;
    const debtUsd = (Number(big(res[i * 3 + 2])) / scale) * price;
    const eBonus = eMode?.get(r.id);
    const side = { asset: r.asset, symbol: r.symbol, price, decimals: r.decimals, bonus: eBonus ?? r.bonus, protocolFee: r.protocolFee, eMode: !!eBonus };
    if (isColl && collUsd > 0) colls.push({ ...side, usd: collUsd });
    if (borrowing && debtUsd > 0) debts.push({ ...side, usd: debtUsd });
  }
  if (!colls.length || !debts.length) return null;
  const collateralTotalUsd = colls.reduce((t, c) => t + c.usd, 0);
  const debtTotalUsd = debts.reduce((t, d) => t + d.usd, 0);
  const debt = debts.sort((a, b) => b.usd - a.usd)[0];

  // Aave 3.3: 100% close factor below HF 0.95 or when the position is under ~$2k, else 50%.
  const closeFactor = h.healthFactor < 0.95 || collateralTotalUsd < 2_000 || debtTotalUsd < 2_000 ? 1 : 0.5;
  // The liquidator keeps the bonus minus the treasury's share of it.
  const netBonus = (c: Side) => Math.max(0, c.bonus - 1) * (1 - c.protocolFee);
  const sizeFor = (c: Side) => Math.min(debt.usd * closeFactor, c.usd / (1 + Math.max(0, c.bonus - 1)), capUsd);
  // Seize the collateral that pays the most: size it can cover times the bonus kept.
  const coll = [...colls].sort((a, b) => sizeFor(b) * netBonus(b) - sizeFor(a) * netBonus(a))[0];
  const bonusRate = Math.max(0, coll.bonus - 1);
  let debtToCover = sizeFor(coll);
  // Aave 3.3 dust rule: a partial liquidation must leave >= ~$1k of debt, or cover it all.
  const leftover = debt.usd - debtToCover;
  if (leftover > 0 && leftover < 1_000) debtToCover = Math.max(0, debt.usd - 1_000);
  if (debtToCover <= 0) return null;

  const debtRaw = BigInt(Math.floor((debtToCover / debt.price) * 10 ** debt.decimals));
  const seizedUsd = debtToCover * (1 + bonusRate * (1 - coll.protocolFee));
  const seizedRaw = BigInt(Math.floor((seizedUsd / coll.price) * 10 ** coll.decimals));
  const flashFeeUsd = debtToCover * FLASH_PREMIUM;
  const gas = await gasCostUsd(chainId, chain.liquidationGas).catch(() => 0);

  let swapCostUsd = seizedUsd * (rules.slippagePct / 100);
  let route = { router: chain.dexes[0]?.router ?? '', fee: chain.dexes[0]?.fees[0] ?? 500, dex: chain.dexes[0]?.name ?? '' };
  const same = coll.asset.toLowerCase() === debt.asset.toLowerCase();
  const q = same ? null : await bestQuote(chainId, coll.asset, debt.asset, seizedRaw).catch(() => null);
  if (q) {
    const outUsd = (Number(q.out) / 10 ** debt.decimals) * debt.price;
    swapCostUsd = Math.max(0, seizedUsd - outUsd * (1 - rules.slippagePct / 100));
    route = { router: q.router, fee: q.fee, dex: q.dex };
  } else if (same) {
    swapCostUsd = 0;
  }
  const est = seizedUsd - debtToCover - flashFeeUsd - swapCostUsd - gas;

  const liquidatable = h.healthFactor < 1;
  let blockedBy: string | undefined;
  if (!liquidatable) blockedBy = `Health factor ${h.healthFactor.toFixed(3)}: fires below 1.000`;
  else if (!rules.enabled) blockedBy = `Trading is off on ${chain.name}`;
  else if (gas > rules.maxGasUsd) blockedBy = `Gas $${gas.toFixed(2)} is above your $${rules.maxGasUsd} cap`;
  else if (est < rules.minProfitUsd) blockedBy = `Profit below your $${rules.minProfitUsd} minimum`;
  else if (!q && !same) blockedBy = `No ${coll.symbol}→${debt.symbol} swap route`;

  return {
    id: `${chainId}:${h.user}`,
    chainId,
    kind: 'liquidation',
    protocol: 'Aave V3',
    user: h.user,
    healthFactor: h.healthFactor,
    liquidatable: liquidatable && !blockedBy,
    collateral: { asset: coll.asset, symbol: coll.symbol, usd: coll.usd },
    debt: { asset: debt.asset, symbol: debt.symbol, usd: debt.usd },
    bonus: 1 + bonusRate * (1 - coll.protocolFee),
    debtToCoverUsd: debtToCover,
    flashFeeUsd,
    swapCostUsd,
    gasUsd: gas,
    estProfitUsd: est,
    blockedBy,
    collateralTotalUsd,
    debtTotalUsd,
    collaterals: colls.sort((a, b) => b.usd - a.usd).map(c => ({ symbol: c.symbol, usd: c.usd, bonusPct: Math.max(0, c.bonus - 1) * 100 })),
    eModeBonus: coll.eMode,
    protocolFeeShare: coll.protocolFee,
    liq: { collateral: coll.asset, debt: debt.asset, user: h.user, debtToCover: debtRaw.toString(), router: route.router, fee: route.fee, dex: route.dex },
    updatedAt: Date.now(),
  };
}

/** A watched position whose details could not be read this scan: still shown on the board. */
export function watchOnlyDeal(chainId: FlashEvmChainId, h: Health): FlashDeal {
  return {
    id: `${chainId}:${h.user}`,
    chainId,
    kind: 'liquidation',
    protocol: 'Aave V3',
    user: h.user,
    healthFactor: h.healthFactor,
    liquidatable: false,
    collateral: { asset: '', symbol: 'Collateral', usd: h.collateralUsd },
    debt: { asset: '', symbol: 'Debt', usd: h.debtUsd },
    bonus: 1,
    debtToCoverUsd: 0,
    flashFeeUsd: 0,
    swapCostUsd: 0,
    gasUsd: 0,
    estProfitUsd: 0,
    blockedBy: `Watching: health factor ${h.healthFactor.toFixed(3)}, details on the next scan`,
    collateralTotalUsd: h.collateralUsd,
    debtTotalUsd: h.debtUsd,
    partial: true,
    updatedAt: Date.now(),
  };
}

export function isWatchable(h: Health) {
  return h.healthFactor < WATCH_HEALTH_FACTOR;
}

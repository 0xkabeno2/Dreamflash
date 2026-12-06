import { Contract } from '@ethersproject/contracts';
import { Interface } from '@ethersproject/abi';
import { BigNumber } from '@ethersproject/bignumber';

import { type BorrowSettings } from './borrowSettings';
import { FLASH_CHAINS, FLASH_PREMIUM, MULTICALL3, WATCH_HEALTH_FACTOR, type FlashChainId, type FlashEvmChainId } from './chains';
import { publicProvider, withRpc } from './rpc';

// ============ ABIs ========================================================== //

const POOL_ABI = [
  'event Borrow(address indexed reserve, address user, address indexed onBehalfOf, uint256 amount, uint8 interestRateMode, uint256 borrowRate, uint16 indexed referralCode)',
  'function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)',
  'function getReservesList() view returns (address[])',
  'function getUserConfiguration(address user) view returns (uint256)',
  'function getReserveData(address asset) view returns (uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt)',
  'function ADDRESSES_PROVIDER() view returns (address)',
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
  liq?: LiquidationFire;
  arb?: ArbFire;
  updatedAt: number;
};

// ============ Multicall ===================================================== //

export type Call = { target: string; callData: string };
export type CallResult = { success: boolean; returnData: string };

export async function multicall(chainId: FlashEvmChainId, calls: Call[], chunkSize = 150): Promise<CallResult[]> {
  const out: CallResult[] = [];
  for (let i = 0; i < calls.length; i += chunkSize) {
    const chunk = calls.slice(i, i + chunkSize).map(c => ({ ...c, allowFailure: true }));
    const data = mcIface.encodeFunctionData('aggregate3', [chunk]);
    const res = await withRpc(chainId, async p => {
      const raw = await p.call({ to: MULTICALL3, data });
      if (!raw || raw === '0x') throw new Error('missing revert data');
      return mcIface.decodeFunctionResult('aggregate3', raw)[0] as CallResult[];
    });
    out.push(...res.map(r => ({ success: r.success, returnData: r.returnData })));
  }
  return out;
}

const big = (r: CallResult | undefined) => (r?.success && r.returnData.length >= 66 ? BigInt(BigNumber.from(r.returnData.slice(0, 66)).toString()) : BigInt(0));

// ============ Borrower discovery ============================================ //

/** Reads Borrow events for [fromBlock, toBlock], shrinking the range when an RPC refuses it. */
export async function fetchBorrowers(chainId: FlashEvmChainId, fromBlock: number, toBlock: number): Promise<string[]> {
  const chain = FLASH_CHAINS[chainId];
  const users = new Set<string>();
  let start = fromBlock;
  let span = Math.min(10_000, toBlock - fromBlock + 1);
  let rpcIndex = 0;
  let failures = 0;
  while (start <= toBlock && failures < 12) {
    const end = Math.min(toBlock, start + span - 1);
    const url = chain.logRpcs[rpcIndex % chain.logRpcs.length];
    try {
      const logs = await publicProvider(url, chainId).getLogs({ address: chain.aavePool, topics: [BORROW_TOPIC], fromBlock: start, toBlock: end });
      for (const log of logs) users.add(('0x' + log.topics[2].slice(26)).toLowerCase());
      start = end + 1;
    } catch {
      failures++;
      if (span > 500) span = Math.floor(span / 2);
      else rpcIndex++;
    }
  }
  return [...users];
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

type Reserve = { asset: string; symbol: string; aToken: string; vDebt: string; bonus: number; decimals: number };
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
      });
    } catch {
      // keep the reserve index aligned with getUserConfiguration bits
      reserves.push({ asset, symbol: '?', aToken: '', vDebt: '', bonus: 0, decimals: 18 });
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

/**
 * Builds a deal for one position: the biggest collateral and the biggest debt, the bonus, and
 * a profit estimate from a live DEX quote for the seized collateral, minus the flash fee and gas.
 */
export async function buildDeal(chainId: FlashEvmChainId, h: Health, rules: BorrowSettings): Promise<FlashDeal | null> {
  const chain = FLASH_CHAINS[chainId];
  const { reserves, oracle } = await getReserves(chainId);
  const [cfgRes] = await multicall(chainId, [{ target: chain.aavePool, callData: poolIface.encodeFunctionData('getUserConfiguration', [h.user]) }]);
  if (!cfgRes?.success) return null;
  const cfg = big(cfgRes);
  const used = reserves
    .map((r, i) => ({ r, borrowing: ((cfg >> BigInt(2 * i)) & BigInt(1)) === BigInt(1), coll: ((cfg >> BigInt(2 * i + 1)) & BigInt(1)) === BigInt(1) }))
    .filter(x => (x.borrowing || x.coll) && x.r.aToken);
  if (!used.length) return null;
  const res = await multicall(
    chainId,
    used.flatMap(({ r }) => [
      { target: oracle, callData: oracleIface.encodeFunctionData('getAssetPrice', [r.asset]) },
      { target: r.aToken, callData: erc20Iface.encodeFunctionData('balanceOf', [h.user]) },
      { target: r.vDebt, callData: erc20Iface.encodeFunctionData('balanceOf', [h.user]) },
    ])
  );
  type Side = DealSide & { price: number; decimals: number; bonus: number };
  let coll = undefined as Side | undefined;
  let debt = undefined as Side | undefined;
  for (let i = 0; i < used.length; i++) {
    const { r, coll: isColl, borrowing } = used[i];
    const price = Number(big(res[i * 3])) / 1e8;
    const scale = 10 ** r.decimals;
    const collUsd = (Number(big(res[i * 3 + 1])) / scale) * price;
    const debtUsd = (Number(big(res[i * 3 + 2])) / scale) * price;
    const side = { asset: r.asset, symbol: r.symbol, price, decimals: r.decimals, bonus: r.bonus };
    if (isColl && collUsd > (coll?.usd ?? 0)) coll = { ...side, usd: collUsd };
    if (borrowing && debtUsd > (debt?.usd ?? 0)) debt = { ...side, usd: debtUsd };
  }
  if (!coll || !debt || !coll.price || !debt.price) return null;

  // Aave: 50% close factor above HF 0.95, 100% below; the user's max borrow caps it.
  const closeFactor = h.healthFactor < 0.95 ? 1 : 0.5;
  const bonusRate = Math.max(0, coll.bonus - 1);
  let debtToCover = Math.min(debt.usd * closeFactor, coll.usd / (1 + bonusRate), rules.maxBorrowUsd);
  // Aave 3.3 dust rule: a partial liquidation must leave >= ~$1k of debt, or cover it all.
  const leftover = debt.usd - debtToCover;
  if (leftover > 0 && leftover < 1_000) debtToCover = Math.max(0, debt.usd - 1_000);
  if (debtToCover <= 0) return null;

  const debtRaw = BigInt(Math.floor((debtToCover / debt.price) * 10 ** debt.decimals));
  const seizedUsd = debtToCover * (1 + bonusRate);
  const seizedRaw = BigInt(Math.floor((seizedUsd / coll.price) * 10 ** coll.decimals));
  const flashFeeUsd = debtToCover * FLASH_PREMIUM;
  const gas = await gasCostUsd(chainId, chain.liquidationGas).catch(() => 0);

  let swapCostUsd = seizedUsd * (rules.slippagePct / 100);
  let route = { router: chain.dexes[0]?.router ?? '', fee: chain.dexes[0]?.fees[0] ?? 500, dex: chain.dexes[0]?.name ?? '' };
  const q = await bestQuote(chainId, coll.asset, debt.asset, seizedRaw).catch(() => null);
  if (q) {
    const outUsd = (Number(q.out) / 10 ** debt.decimals) * debt.price;
    swapCostUsd = Math.max(0, seizedUsd - outUsd * (1 - rules.slippagePct / 100));
    route = { router: q.router, fee: q.fee, dex: q.dex };
  } else if (coll.asset.toLowerCase() === debt.asset.toLowerCase()) {
    swapCostUsd = 0;
  }
  const est = seizedUsd - debtToCover - flashFeeUsd - swapCostUsd - gas;

  const liquidatable = h.healthFactor < 1;
  let blockedBy: string | undefined;
  if (!liquidatable) blockedBy = `Health factor ${h.healthFactor.toFixed(3)}: fires below 1.000`;
  else if (gas > rules.maxGasUsd) blockedBy = `Gas $${gas.toFixed(2)} is above your $${rules.maxGasUsd} cap`;
  else if (est < rules.minProfitUsd) blockedBy = `Profit below your $${rules.minProfitUsd} minimum`;
  else if (!q && coll.asset.toLowerCase() !== debt.asset.toLowerCase()) blockedBy = `No ${coll.symbol}→${debt.symbol} swap route`;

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
    bonus: coll.bonus,
    debtToCoverUsd: debtToCover,
    flashFeeUsd,
    swapCostUsd,
    gasUsd: gas,
    estProfitUsd: est,
    blockedBy,
    liq: { collateral: coll.asset, debt: debt.asset, user: h.user, debtToCover: debtRaw.toString(), router: route.router, fee: route.fee, dex: route.dex },
    updatedAt: Date.now(),
  };
}

export function isWatchable(h: Health) {
  return h.healthFactor < WATCH_HEALTH_FACTOR;
}

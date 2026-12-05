import { StaticJsonRpcProvider } from '@ethersproject/providers';
import { Contract } from '@ethersproject/contracts';
import { Interface } from '@ethersproject/abi';
import { BigNumber } from '@ethersproject/bignumber';

import { getProvider } from '@/handlers/web3';

import { FLASH_CHAINS, FLASH_PREMIUM, MULTICALL3, SWAP_COST, WATCH_HEALTH_FACTOR, type FlashChainId } from './chains';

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

const poolIface = new Interface(POOL_ABI);
const erc20Iface = new Interface(ERC20_ABI);
const BORROW_TOPIC = poolIface.getEventTopic('Borrow');

// ============ Types ========================================================= //

export type DealSide = { asset: string; symbol: string; usd: number };

export type FlashDeal = {
  id: string;
  chainId: FlashChainId;
  kind: 'liquidation';
  protocol: 'Aave V3';
  user: string;
  healthFactor: number;
  liquidatable: boolean;
  collateral: DealSide;
  debt: DealSide;
  bonus: number;
  debtToCoverUsd: number;
  gasUsd: number;
  estProfitUsd: number;
  updatedAt: number;
};

// ============ Providers ===================================================== //

const logProviders = new Map<string, StaticJsonRpcProvider>();
function logProvider(url: string, chainId: number) {
  let p = logProviders.get(url);
  if (!p) {
    p = new StaticJsonRpcProvider(url, chainId);
    logProviders.set(url, p);
  }
  return p;
}

/** Calls go through the app's own RPC key (Alchemy), separate from the VPS key. */
function callProvider(chainId: FlashChainId) {
  try {
    return getProvider({ chainId });
  } catch {
    return logProvider(FLASH_CHAINS[chainId].logRpcs[0], chainId);
  }
}

// ============ Borrower discovery ============================================ //

/**
 * Reads Borrow events for [fromBlock, toBlock], shrinking the range when an RPC refuses it.
 */
export async function fetchBorrowers(chainId: FlashChainId, fromBlock: number, toBlock: number): Promise<string[]> {
  const chain = FLASH_CHAINS[chainId];
  const users = new Set<string>();
  let start = fromBlock;
  let span = Math.min(10_000, toBlock - fromBlock + 1);
  let rpcIndex = 0;
  let failures = 0;
  while (start <= toBlock && failures < 8) {
    const end = Math.min(toBlock, start + span - 1);
    const url = chain.logRpcs[rpcIndex % chain.logRpcs.length];
    try {
      const logs = await logProvider(url, chainId).getLogs({ address: chain.aavePool, topics: [BORROW_TOPIC], fromBlock: start, toBlock: end });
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

export async function getBlockNumber(chainId: FlashChainId): Promise<number> {
  return callProvider(chainId).getBlockNumber();
}

// ============ Health check ================================================== //

type Health = { user: string; healthFactor: number; collateralUsd: number; debtUsd: number };

async function multicall(chainId: FlashChainId, calls: { target: string; callData: string }[]) {
  const mc = new Contract(MULTICALL3, MULTICALL_ABI, callProvider(chainId));
  const out: { success: boolean; returnData: string }[] = [];
  for (let i = 0; i < calls.length; i += 150) {
    const chunk = calls.slice(i, i + 150).map(c => ({ ...c, allowFailure: true }));
    const res = await mc.callStatic.aggregate3(chunk);
    out.push(...res);
  }
  return out;
}

export async function checkHealth(chainId: FlashChainId, users: string[]): Promise<Health[]> {
  if (!users.length) return [];
  const pool = FLASH_CHAINS[chainId].aavePool;
  const res = await multicall(
    chainId,
    users.map(u => ({ target: pool, callData: poolIface.encodeFunctionData('getUserAccountData', [u]) }))
  );
  const out: Health[] = [];
  res.forEach((r, i) => {
    if (!r.success) return;
    const d = poolIface.decodeFunctionResult('getUserAccountData', r.returnData);
    const debtUsd = Number(d.totalDebtBase.toString()) / 1e8;
    if (debtUsd <= 0) return;
    out.push({
      user: users[i],
      healthFactor: Number(BigNumber.from(d.healthFactor).div(BigNumber.from(10).pow(12)).toString()) / 1e6,
      collateralUsd: Number(d.totalCollateralBase.toString()) / 1e8,
      debtUsd,
    });
  });
  return out;
}

// ============ Deal details ================================================== //

type Reserve = { asset: string; symbol: string; aToken: string; vDebt: string; bonus: number; decimals: number };
const reserveCache = new Map<FlashChainId, { reserves: Reserve[]; oracle: string; at: number }>();

async function getReserves(chainId: FlashChainId) {
  const cached = reserveCache.get(chainId);
  if (cached && Date.now() - cached.at < 3_600_000) return cached;
  const provider = callProvider(chainId);
  const pool = new Contract(FLASH_CHAINS[chainId].aavePool, POOL_ABI, provider);
  const list: string[] = await pool.getReservesList();
  const addrProvider = new Contract(await pool.ADDRESSES_PROVIDER(), PROVIDER_ABI, provider);
  const oracle: string = await addrProvider.getPriceOracle();
  const data = await multicall(
    chainId,
    list.flatMap(a => [
      { target: FLASH_CHAINS[chainId].aavePool, callData: poolIface.encodeFunctionData('getReserveData', [a]) },
      { target: a, callData: erc20Iface.encodeFunctionData('symbol') },
    ])
  );
  const reserves: Reserve[] = list.map((asset, i) => {
    const rd = poolIface.decodeFunctionResult('getReserveData', data[i * 2].returnData);
    const conf = BigInt(rd.configuration.toString());
    let symbol = '?';
    try {
      symbol = erc20Iface.decodeFunctionResult('symbol', data[i * 2 + 1].returnData)[0];
    } catch {
      // non-standard symbol
    }
    return {
      asset,
      symbol,
      aToken: rd.aTokenAddress,
      vDebt: rd.variableDebtTokenAddress,
      bonus: Number((conf >> BigInt(32)) & BigInt(0xffff)) / 10_000,
      decimals: Number((conf >> BigInt(48)) & BigInt(0xff)),
    };
  });
  const entry = { reserves, oracle, at: Date.now() };
  reserveCache.set(chainId, entry);
  return entry;
}

async function gasUsd(chainId: FlashChainId, ethPrice: number) {
  const gasPrice = await callProvider(chainId).getGasPrice();
  const eth = (Number(gasPrice.toString()) * FLASH_CHAINS[chainId].liquidationGas) / 1e18;
  return eth * ethPrice;
}

/**
 * Builds a deal for one position: the biggest collateral and the biggest debt, the bonus,
 * and an honest profit estimate after flash fee, swap cost and gas.
 */
export async function buildDeal(chainId: FlashChainId, h: Health): Promise<FlashDeal | null> {
  const { reserves, oracle } = await getReserves(chainId);
  const pool = new Contract(FLASH_CHAINS[chainId].aavePool, POOL_ABI, callProvider(chainId));
  const cfg = BigInt((await pool.getUserConfiguration(h.user)).toString());
  const oracleIface = new Interface(ORACLE_ABI);
  const used = reserves
    .map((r, i) => ({ r, borrowing: ((cfg >> BigInt(2 * i)) & BigInt(1)) === BigInt(1), coll: ((cfg >> BigInt(2 * i + 1)) & BigInt(1)) === BigInt(1) }))
    .filter(x => x.borrowing || x.coll);
  if (!used.length) return null;
  const calls = used.flatMap(({ r }) => [
    { target: oracle, callData: oracleIface.encodeFunctionData('getAssetPrice', [r.asset]) },
    { target: r.aToken, callData: erc20Iface.encodeFunctionData('balanceOf', [h.user]) },
    { target: r.vDebt, callData: erc20Iface.encodeFunctionData('balanceOf', [h.user]) },
  ]);
  const res = await multicall(chainId, calls);
  let best: { coll?: DealSide & { bonus: number }; debt?: DealSide } = {};
  let ethPrice = 0;
  used.forEach(({ r, coll, borrowing }, i) => {
    const num = (k: number) => (res[i * 3 + k].success ? BigInt(BigNumber.from(res[i * 3 + k].returnData).toString()) : BigInt(0));
    const price = Number(num(0)) / 1e8;
    if (r.symbol === 'WETH') ethPrice = price;
    const scale = 10 ** r.decimals;
    const collUsd = (Number(num(1)) / scale) * price;
    const debtUsd = (Number(num(2)) / scale) * price;
    if (coll && collUsd > (best.coll?.usd ?? 0)) best.coll = { asset: r.asset, symbol: r.symbol, usd: collUsd, bonus: r.bonus };
    if (borrowing && debtUsd > (best.debt?.usd ?? 0)) best.debt = { asset: r.asset, symbol: r.symbol, usd: debtUsd };
  });
  if (!best.coll || !best.debt) return null;
  const closeFactor = h.healthFactor < 0.95 ? 1 : 0.5;
  const bonusRate = Math.max(0, best.coll.bonus - 1);
  const debtToCover = Math.min(best.debt.usd * closeFactor, best.coll.usd / (1 + bonusRate));
  const gas = ethPrice ? await gasUsd(chainId, ethPrice).catch(() => 0.05) : 0.05;
  const est = debtToCover * bonusRate - debtToCover * FLASH_PREMIUM - debtToCover * (1 + bonusRate) * SWAP_COST - gas;
  return {
    id: `${chainId}:${h.user}`,
    chainId,
    kind: 'liquidation',
    protocol: 'Aave V3',
    user: h.user,
    healthFactor: h.healthFactor,
    liquidatable: h.healthFactor < 1,
    collateral: { asset: best.coll.asset, symbol: best.coll.symbol, usd: best.coll.usd },
    debt: best.debt,
    bonus: best.coll.bonus,
    debtToCoverUsd: debtToCover,
    gasUsd: gas,
    estProfitUsd: est,
    updatedAt: Date.now(),
  };
}

export function isWatchable(h: Health) {
  return h.healthFactor < WATCH_HEALTH_FACTOR;
}

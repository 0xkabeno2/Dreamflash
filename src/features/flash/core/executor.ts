import { Contract, ContractFactory } from '@ethersproject/contracts';
import { Interface } from '@ethersproject/abi';
import { BigNumber } from '@ethersproject/bignumber';

import { loadWallet } from '@/features/wallet/data/loadWallet';

import { nativePriceUsd, type FlashDeal } from './aaveScanner';
import { FLASH_CHAINS, type FlashEvmChainId } from './chains';
import { EXECUTOR_BYTECODE } from './executorBytecode';
import { logRpcUrls, publicProvider } from './rpc';

/** Aave V3 PoolAddressesProvider per chain (constructor argument of the executor). */
export const AAVE_PROVIDERS: Record<FlashEvmChainId, string> = {
  8453: '0xe20fCBdBfFC4Dd138cE8b2E6FBb6CB49777ad64D',
  42161: '0xa97684ead0e402dC232d5A977953DF7ECBaB3CDb',
  56: '0xff75B6da14FfbbfD355Daf7a2731456b3562Ba6D',
  1: '0x2f39d218133AFaB8F2B819B1066c7E434Ad94E9e',
};

export const EXECUTOR_ABI = [
  'constructor(address provider_)',
  'function fire(address collateral, address debt, address user, uint256 debtToCover, address router, uint24 swapFee, uint256 minProfit) returns (uint256 profit)',
  'function arb(address asset, uint256 amount, address mid, address router1, uint24 fee1, address router2, uint24 fee2, uint256 minProfit) returns (uint256 profit)',
  'function arbMulti(address asset, uint256 amount, (address router, address tokenOut, uint24 fee)[] hops, uint256 minProfit) returns (uint256 profit)',
  'function provider() view returns (address)',
  'event Fired(address indexed caller, address indexed user, address collateral, address debt, uint256 debtCovered, uint256 profit)',
  'event Arbed(address indexed caller, address asset, address mid, uint256 amount, uint256 profit)',
  'event MultiArbed(address indexed caller, address asset, uint256 hops, uint256 amount, uint256 profit)',
];
const execIface = new Interface(EXECUTOR_ABI);

const provider = (chainId: FlashEvmChainId) => publicProvider(logRpcUrls(chainId)[0], chainId);

export const hasBytecode = () => EXECUTOR_BYTECODE.length > 200;

/** Gas cost estimate (USD) to deploy the executor on a chain. */
export async function estimateDeployUsd(chainId: FlashEvmChainId, from: string): Promise<number> {
  const p = provider(chainId);
  const factory = new ContractFactory(EXECUTOR_ABI, EXECUTOR_BYTECODE);
  const tx = factory.getDeployTransaction(AAVE_PROVIDERS[chainId]);
  const [gas, price, usd] = await Promise.all([p.estimateGas({ ...tx, from }), p.getGasPrice(), nativePriceUsd(chainId)]);
  return ((Number(gas.toString()) * Number(price.toString())) / 1e18) * usd;
}

/** Deploys the executor from the imported wallet. Returns the contract address. */
export async function deployExecutor(chainId: FlashEvmChainId, address: string): Promise<string> {
  if (!hasBytecode()) throw new Error('This build has no executor bytecode.');
  const wallet = await loadWallet({ address, provider: provider(chainId) });
  if (!wallet) throw new Error('Wallet locked or not found.');
  const factory = new ContractFactory(EXECUTOR_ABI, EXECUTOR_BYTECODE, wallet);
  const c = await factory.deploy(AAVE_PROVIDERS[chainId]);
  await c.deployed();
  return c.address;
}

/** Checks that an address really is a Dreamflash executor for this chain's Aave market. */
export async function verifyExecutor(chainId: FlashEvmChainId, exec: string): Promise<boolean> {
  try {
    const c = new Contract(exec, EXECUTOR_ABI, provider(chainId));
    const [prov] = (await c.functions.provider()) as [string];
    return prov.toLowerCase() === AAVE_PROVIDERS[chainId].toLowerCase();
  } catch {
    return false;
  }
}

export type LiveResult = { ok: boolean; sent: boolean; profitUsd: number; gasUsd: number; note: string; txHash?: string };

/**
 * Fires a deal for real: simulates first (nothing is sent if it would revert, so no gas is
 * lost), then sends one transaction from the imported wallet. Profit lands in that wallet.
 */
export async function fireLive(deal: FlashDeal, exec: string, from: string, minProfitUsd: number): Promise<LiveResult> {
  const chainId = deal.chainId as FlashEvmChainId;
  const p = provider(chainId);
  // raw units per USD of the borrowed asset, from the deal's own numbers
  const raw = deal.liq ? deal.liq.debtToCover : deal.arb?.amount;
  if (!raw) return { ok: false, sent: false, profitUsd: 0, gasUsd: 0, note: 'Deal has no fire data' };
  const rawPerUsd = Number(raw) / Math.max(1e-9, deal.debtToCoverUsd);
  const minProfitRaw = BigNumber.from(BigInt(Math.floor(minProfitUsd * rawPerUsd)).toString());

  const data = deal.hops?.length
    ? execIface.encodeFunctionData('arbMulti', [deal.arb!.asset, deal.arb!.amount, deal.hops.map(h => [h.router, h.tokenOut, h.fee]), minProfitRaw])
    : deal.liq
    ? execIface.encodeFunctionData('fire', [deal.liq.collateral, deal.liq.debt, deal.liq.user, deal.liq.debtToCover, deal.liq.router, deal.liq.fee, minProfitRaw])
    : execIface.encodeFunctionData('arb', [
        deal.arb!.asset,
        deal.arb!.amount,
        deal.arb!.mid,
        deal.arb!.router1,
        deal.arb!.fee1,
        deal.arb!.router2,
        deal.arb!.fee2,
        minProfitRaw,
      ]);

  // 1) Simulate. A revert here costs nothing.
  let gasLimit: BigNumber;
  try {
    await p.call({ to: exec, from, data });
    gasLimit = (await p.estimateGas({ to: exec, from, data })).mul(12).div(10);
  } catch {
    return { ok: false, sent: false, profitUsd: 0, gasUsd: 0, note: 'Simulation says it would revert now. Nothing sent, no gas spent.' };
  }

  // 2) Send.
  const wallet = await loadWallet({ address: from, provider: p });
  if (!wallet) return { ok: false, sent: false, profitUsd: 0, gasUsd: 0, note: 'Wallet locked or not found' };
  const tx = await wallet.sendTransaction({ to: exec, data, gasLimit });
  type Receipt = Awaited<ReturnType<typeof tx.wait>>;
  let rc: Receipt | null = null;
  try {
    rc = await tx.wait(1);
  } catch (e) {
    rc = (e as { receipt?: Receipt }).receipt ?? null;
  }
  const native = await nativePriceUsd(chainId).catch(() => 0);
  const gasUsd = rc ? ((Number(rc.gasUsed.toString()) * Number((rc.effectiveGasPrice ?? BigNumber.from(0)).toString())) / 1e18) * native : 0;
  if (!rc || rc.status !== 1) return { ok: false, sent: true, profitUsd: 0, gasUsd, note: 'Reverted on-chain (someone was faster). Gas only.', txHash: tx.hash };

  let profitRaw = BigInt(0);
  for (const log of rc.logs) {
    try {
      const ev = execIface.parseLog(log);
      if (ev.name === 'Fired' || ev.name === 'Arbed' || ev.name === 'MultiArbed') profitRaw = BigInt(ev.args.profit.toString());
    } catch {
      // not ours
    }
  }
  const profitUsd = Number(profitRaw) / rawPerUsd;
  return { ok: true, sent: true, profitUsd, gasUsd, note: 'Filled on-chain', txHash: tx.hash };
}

/**
 * Ghost mode: what firing would return right now, from an eth_call against the deployed
 * executor (nothing is sent). Null when it would revert.
 */
export async function simulateProfitUsd(deal: FlashDeal, exec: string, from: string): Promise<number | null> {
  const chainId = deal.chainId as FlashEvmChainId;
  const raw = deal.liq ? deal.liq.debtToCover : deal.arb?.amount;
  if (!raw) return null;
  const rawPerUsd = Number(raw) / Math.max(1e-9, deal.debtToCoverUsd);
  const data = deal.hops?.length
    ? execIface.encodeFunctionData('arbMulti', [deal.arb!.asset, deal.arb!.amount, deal.hops.map(h => [h.router, h.tokenOut, h.fee]), 0])
    : deal.liq
      ? execIface.encodeFunctionData('fire', [deal.liq.collateral, deal.liq.debt, deal.liq.user, deal.liq.debtToCover, deal.liq.router, deal.liq.fee, 0])
      : execIface.encodeFunctionData('arb', [deal.arb!.asset, deal.arb!.amount, deal.arb!.mid, deal.arb!.router1, deal.arb!.fee1, deal.arb!.router2, deal.arb!.fee2, 0]);
  try {
    const out = await provider(chainId).call({ to: exec, from, data });
    if (!out || out === '0x') return null;
    return Number(BigInt(BigNumber.from(out.slice(0, 66)).toString())) / rawPerUsd - deal.gasUsd;
  } catch {
    return null;
  }
}

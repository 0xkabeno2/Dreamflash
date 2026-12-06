import { readSolanaKey } from '@/features/wallet/data/solanaKeychain';

import { type FlashDeal } from '../core/aaveScanner';
import { buildSolanaArb, confirm, makeRpc, signAndSend, simulate, usdcBalance } from './kaminoFlash';

const rpc = makeRpc(['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com']);
/** Base fee + priority fee (1M CU at 20k micro-lamports) in SOL. */
const FEE_SOL = (5_000 + 20_000) / 1e9;

export type SolLive = { ok: boolean; sent: boolean; profitUsd: number; gasUsd: number; note: string; txHash?: string };

/**
 * Fires a Solana swap deal: builds the Kamino flash-loan transaction, simulates it, and only
 * sends when the simulated profit clears the user's minimum. Signs with the Solana key derived
 * from the same recovery phrase (kept in the encrypted keychain).
 */
export async function fireSolanaArb(deal: FlashDeal, solAddress: string, minProfitUsd: number): Promise<SolLive> {
  const a = deal.arb!;
  const plan = await buildSolanaArb({ rpc, user: solAddress, usdcAmount: BigInt(a.amount), dexBuy: a.dex1, dexSell: a.dex2 });
  const solUsd = Number(plan.borrowed) / 1e6 / Math.max(1e-9, Number(plan.solOut) / 1e9);
  const before = await usdcBalance(rpc, plan.userUsdc);
  const sim = await simulate(rpc, plan);
  if (!sim.ok) return { ok: false, sent: false, profitUsd: 0, gasUsd: 0, note: 'Simulation says the swaps would not repay the loan now. Nothing sent.' };
  const simProfit = sim.usdcAfter !== undefined ? Number(sim.usdcAfter - before) / 1e6 : 0;
  if (simProfit < minProfitUsd) {
    return { ok: false, sent: false, profitUsd: 0, gasUsd: 0, note: `Simulated profit $${simProfit.toFixed(2)} is below your $${minProfitUsd} minimum. Nothing sent.` };
  }
  const secret = await readSolanaKey(solAddress);
  let signature: string;
  try {
    signature = await signAndSend(rpc, plan.message, secret);
  } finally {
    secret.fill(0);
  }
  const status = await confirm(rpc, signature);
  const after = await usdcBalance(rpc, plan.userUsdc);
  const gasUsd = FEE_SOL * solUsd;
  if (status !== 'ok') return { ok: false, sent: true, profitUsd: 0, gasUsd, note: status === 'timeout' ? 'Not confirmed in 60 s' : 'Failed on-chain (price moved). Fee only.', txHash: signature };
  return { ok: true, sent: true, profitUsd: Number(after - before) / 1e6, gasUsd, note: 'Filled on-chain', txHash: signature };
}

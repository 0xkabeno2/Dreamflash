/**
 * CI: proves the app's Solana lightning transaction is built correctly, on live mainnet state,
 * without sending anything. It builds the exact Kamino flash borrow → Jupiter → Jupiter → Kamino
 * repay transaction the app sends (same kaminoFlash.ts file) for a real USDC holder, and
 * simulates it (signatures not checked). The holder's own USDC covers the tiny round-trip loss,
 * so a clean simulation means every account, PDA, instruction and the v0 message are right.
 */
import { ata, buildSolanaArb, makeRpc, MULTI_HOP, simulate, USDC_MINT, usdcBalance } from './kaminoFlash';

const rpc = makeRpc(['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com']);
const SYSTEM = '11111111111111111111111111111111';

// Large exchange hot wallets: system accounts holding SOL and USDC in their associated account.
const HOLDERS = [
  'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS',
  'AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2',
  '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9',
];

async function findHolder(): Promise<string> {
  for (const owner of HOLDERS) {
    const o = await rpc('getAccountInfo', [owner, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]);
    if (o?.value?.owner !== SYSTEM || o.value.lamports < 50_000_000) continue;
    const bal = await usdcBalance(rpc, ata(owner, USDC_MINT));
    if (bal > BigInt(1_000_000_000)) return owner;
  }
  throw new Error('no USDC holder available for the simulation');
}

/** Multi-hop: Jupiter routes the buy through up to 3 pools; still one Kamino borrow and repay. */
async function multiHop(user: string) {
  let err: unknown;
  for (const [dexBuy, dexSell] of [[MULTI_HOP, 'Whirlpool'], [MULTI_HOP, 'Raydium CLMM'], ['Whirlpool', MULTI_HOP]]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const plan = await buildSolanaArb({ rpc, user, usdcAmount: BigInt(50_000_000), dexBuy, dexSell });
        if (plan.message.length + 65 > 1232) throw new Error(`transaction too large: ${plan.message.length + 65}`);
        const sim = await simulate(rpc, plan);
        if (!sim.ok) throw new Error(`simulation failed: ${JSON.stringify(sim.err)}`);
        console.log(`multi-hop route simulates clean (${dexBuy} -> ${dexSell}), ${plan.message.length} bytes`);
        return;
      } catch (e) {
        err = e;
        console.log(`multi-hop attempt ${dexBuy}->${dexSell}: ${(e as Error).message}`);
        await new Promise(r => setTimeout(r, 4000));
      }
    }
  }
  throw err;
}

async function main() {
  const user = await findHolder();
  console.log('simulating as holder', user);
  const venues = [
    ['Whirlpool', 'Raydium CLMM'],
    ['Raydium CLMM', 'Whirlpool'],
    ['Whirlpool', 'Meteora DLMM'],
  ];
  let lastErr: unknown;
  for (const [dexBuy, dexSell] of venues) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const plan = await buildSolanaArb({ rpc, user, usdcAmount: BigInt(50_000_000), dexBuy, dexSell });
        console.log(`message ${plan.message.length} bytes, ${dexBuy} -> ${dexSell}, quoted back ${Number(plan.quotedBack) / 1e6} USDC for 50`);
        if (plan.message.length + 65 > 1232) throw new Error(`transaction too large: ${plan.message.length + 65}`);
        const sim = await simulate(rpc, plan);
        console.log(sim.logs.filter(l => /KLend|invoke \[1\]|success|failed|Error/i.test(l)).slice(0, 40).join('\n'));
        if (!sim.ok) throw new Error(`simulation failed: ${JSON.stringify(sim.err)}`);
        const borrowLogs = sim.logs.filter(l => l.includes('KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD invoke [1]')).length;
        if (borrowLogs < 2) throw new Error('flash borrow and repay did not both run');
        console.log(`two-pool route simulates clean (${dexBuy} -> ${dexSell}); USDC after: ${sim.usdcAfter}`);
        await multiHop(user);
        console.log('[Passed] solana flash lightning simulates clean (two-pool and multi-hop)');
        return;
      } catch (e) {
        lastErr = e;
        console.log(`attempt ${attempt + 1} ${dexBuy}->${dexSell}: ${(e as Error).message}`);
        await new Promise(r => setTimeout(r, 4000));
      }
    }
  }
  throw lastErr;
}

main().catch(e => {
  console.error('[FAILED]', e);
  process.exit(1);
});

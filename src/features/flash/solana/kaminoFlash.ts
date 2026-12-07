/**
 * Solana lightning, dependency-light (only @scure/base, @noble/curves, @ethersproject/sha2) so the exact
 * same file runs in the app and in the CI mainnet simulation.
 *
 * One atomic v0 transaction:
 *   Kamino flash borrow USDC → Jupiter USDC→SOL on venue A → Jupiter SOL→USDC on venue B → Kamino flash repay
 * If the swaps return less than the loan plus Kamino's fee, the repay fails and the whole
 * transaction reverts: no funds move, only the network fee is spent (and the app simulates first,
 * so a losing trade is never even sent).
 */
import { ed25519 } from '@noble/curves/ed25519';
import { sha256 as sha256hex } from '@ethersproject/sha2';
import { base58, base64 } from '@scure/base';

export const KLEND = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD';
export const KAMINO_MAIN_MARKET = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF';
export const KAMINO_USDC_RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const SYSVAR_IX = 'Sysvar1nstructions1111111111111111111111111';
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const JUP_FREE = 'https://lite-api.jup.ag/swap/v1';
/** Jupiter endpoint in use: the free one, or the user's keyed one from Settings → APIs. */
export const jupConfig: { base: string; headers: Record<string, string> } = { base: JUP_FREE, headers: {} };
export function setJupiterApi(base?: string, headers?: Record<string, string>) {
  jupConfig.base = base ? base.replace(/\/$/, '') : JUP_FREE;
  jupConfig.headers = base ? headers ?? {} : {};
}

const BORROW_DISC = [135, 231, 52, 167, 7, 52, 212, 193];
const REPAY_DISC = [185, 117, 0, 203, 96, 245, 180, 186];

export type Meta = { pubkey: string; isSigner: boolean; isWritable: boolean };
export type Ix = { programId: string; accounts: Meta[]; data: Uint8Array };
type JupIx = { programId: string; accounts: Meta[]; data: string };

export type Rpc = (method: string, params: unknown[]) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function makeRpc(urls: string[], fetchFn: typeof fetch = fetch): Rpc {
  return async (method, params) => {
    let last: unknown;
    for (const url of urls) {
      try {
        const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        const j = await res.json();
        if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error).slice(0, 200)}`);
        return j.result;
      } catch (e) {
        last = e;
      }
    }
    throw last;
  };
}

// ============ Keys and PDAs ================================================ //

const enc = new TextEncoder();
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const sha256 = (b: Uint8Array) => {
  const hex = sha256hex(b).slice(2);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const key = (a: string) => {
  const b = base58.decode(a);
  if (b.length !== 32) throw new Error(`bad address ${a}`);
  return b;
};

function onCurve(b: Uint8Array) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const P: any = (ed25519 as any).ExtendedPoint ?? (ed25519 as any).Point;
    P.fromHex(b);
    return true;
  } catch {
    return false;
  }
}

export function findPda(seeds: Uint8Array[], programId: string): string {
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha256(concat(...seeds, new Uint8Array([bump]), key(programId), enc.encode('ProgramDerivedAddress')));
    if (!onCurve(h)) return base58.encode(h);
  }
  throw new Error('no PDA');
}

export const ata = (owner: string, mint: string) => findPda([key(owner), key(TOKEN_PROGRAM), key(mint)], ATA_PROGRAM);

// ============ Encoding ===================================================== //

function u64le(n: bigint) {
  const b = new Uint8Array(8);
  for (let i = 0; i < 8; i++) b[i] = Number((n >> BigInt(8 * i)) & BigInt(255));
  return b;
}
function u32le(n: number) {
  return new Uint8Array([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]);
}
function shortvec(n: number) {
  const out: number[] = [];
  let v = n;
  for (;;) {
    let elem = v & 0x7f;
    v >>= 7;
    if (v === 0) {
      out.push(elem);
      break;
    }
    elem |= 0x80;
    out.push(elem);
  }
  return new Uint8Array(out);
}

const fromJup = (ix: JupIx): Ix => ({ programId: ix.programId, accounts: ix.accounts, data: base64.decode(ix.data) });

// ============ Instructions ================================================= //

type ReserveInfo = { reserve: string; market: string; mint: string; supplyVault: string; feeVault: string };

export async function loadReserve(rpc: Rpc, reserve = KAMINO_USDC_RESERVE): Promise<ReserveInfo> {
  const r = await rpc('getAccountInfo', [reserve, { encoding: 'base64', dataSlice: { offset: 32, length: 192 } }]);
  if (!r?.value || r.value.owner !== KLEND) throw new Error('Kamino reserve not found');
  const d = base64.decode(r.value.data[0]);
  const at = (i: number) => base58.encode(d.slice(i * 32, (i + 1) * 32));
  return { reserve, market: at(0), mint: at(3), supplyVault: at(4), feeVault: at(5) };
}

function flashIx(kind: 'borrow' | 'repay', user: string, userToken: string, r: ReserveInfo, amount: bigint, borrowIndex = 0): Ix {
  const lma = findPda([enc.encode('lma'), key(r.market)], KLEND);
  const accounts: Meta[] = [
    { pubkey: user, isSigner: true, isWritable: false },
    { pubkey: lma, isSigner: false, isWritable: false },
    { pubkey: r.market, isSigner: false, isWritable: false },
    { pubkey: r.reserve, isSigner: false, isWritable: true },
    { pubkey: r.mint, isSigner: false, isWritable: false },
    // borrow: reserve source -> user destination; repay: user source -> reserve destination
    ...(kind === 'borrow'
      ? [
          { pubkey: r.supplyVault, isSigner: false, isWritable: true },
          { pubkey: userToken, isSigner: false, isWritable: true },
        ]
      : [
          { pubkey: r.supplyVault, isSigner: false, isWritable: true },
          { pubkey: userToken, isSigner: false, isWritable: true },
        ]),
    { pubkey: r.feeVault, isSigner: false, isWritable: true },
    { pubkey: KLEND, isSigner: false, isWritable: false }, // no referrer token state
    { pubkey: KLEND, isSigner: false, isWritable: false }, // no referrer account
    { pubkey: SYSVAR_IX, isSigner: false, isWritable: false },
    { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
  ];
  const data = kind === 'borrow' ? concat(new Uint8Array(BORROW_DISC), u64le(amount)) : concat(new Uint8Array(REPAY_DISC), u64le(amount), new Uint8Array([borrowIndex]));
  return { programId: KLEND, accounts, data };
}

function computeIxs(units: number, microLamports: number): Ix[] {
  return [
    { programId: COMPUTE_BUDGET, accounts: [], data: concat(new Uint8Array([2]), u32le(units)) },
    { programId: COMPUTE_BUDGET, accounts: [], data: concat(new Uint8Array([3]), u64le(BigInt(microLamports))) },
  ];
}

// ============ Jupiter ====================================================== //

/** Venue label meaning: let Jupiter route through up to 3 pools on any venue. */
export const MULTI_HOP = '*';

export type JupQuote = { outAmount: string; inAmount: string; [k: string]: unknown };

export async function jupQuote(inputMint: string, outputMint: string, amount: bigint, dex: string, fetchFn: typeof fetch = fetch): Promise<JupQuote> {
  // dex '*' = Jupiter's own multi-hop routing over every venue (kept small so the tx fits).
  const route = dex === MULTI_HOP ? 'onlyDirectRoutes=false&maxAccounts=20' : `onlyDirectRoutes=true&dexes=${encodeURIComponent(dex)}`;
  const url = `${jupConfig.base}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=50&${route}`;
  const res = await fetchFn(url, { headers: jupConfig.headers });
  if (!res.ok) throw new Error(`jupiter quote ${res.status}`);
  const q = (await res.json()) as JupQuote;
  if (!q.outAmount) throw new Error('no route');
  return q;
}

async function jupInstructions(quote: JupQuote, user: string, fetchFn: typeof fetch) {
  const res = await fetchFn(`${jupConfig.base}/swap-instructions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...jupConfig.headers },
    body: JSON.stringify({ quoteResponse: quote, userPublicKey: user, wrapAndUnwrapSol: false, useSharedAccounts: true, dynamicComputeUnitLimit: false }),
  });
  if (!res.ok) throw new Error(`jupiter swap-instructions ${res.status}`);
  const j = await res.json();
  if (j.error) throw new Error(`jupiter: ${j.error}`);
  return {
    setup: (j.setupInstructions ?? []).map(fromJup) as Ix[],
    swap: fromJup(j.swapInstruction),
    luts: (j.addressLookupTableAddresses ?? []) as string[],
  };
}

// ============ v0 message =================================================== //

type Lut = { key: string; addresses: string[] };

async function loadLuts(rpc: Rpc, keys: string[]): Promise<Lut[]> {
  const out: Lut[] = [];
  for (const k of [...new Set(keys)]) {
    const r = await rpc('getAccountInfo', [k, { encoding: 'base64' }]);
    if (!r?.value) continue;
    const d = base64.decode(r.value.data[0]);
    const addresses: string[] = [];
    for (let o = 56; o + 32 <= d.length; o += 32) addresses.push(base58.encode(d.slice(o, o + 32)));
    out.push({ key: k, addresses });
  }
  return out;
}

export function compileV0(payer: string, ixs: Ix[], blockhash: string, luts: Lut[]): Uint8Array {
  type Flag = { signer: boolean; writable: boolean; program: boolean };
  const flags = new Map<string, Flag>();
  const touch = (k: string, signer: boolean, writable: boolean, program = false) => {
    const f = flags.get(k) ?? { signer: false, writable: false, program: false };
    flags.set(k, { signer: f.signer || signer, writable: f.writable || writable, program: f.program || program });
  };
  touch(payer, true, true);
  for (const ix of ixs) {
    touch(ix.programId, false, false, true);
    for (const a of ix.accounts) touch(a.pubkey, a.isSigner, a.isWritable);
  }

  // Signers and invoked programs must be static; everything else may load from a lookup table.
  const lookupOf = new Map<string, { lut: number; index: number }>();
  luts.forEach((l, li) =>
    l.addresses.forEach((a, ai) => {
      if (!lookupOf.has(a)) lookupOf.set(a, { lut: li, index: ai });
    })
  );
  const staticKeys: string[] = [];
  const loaded: { k: string; lut: number; index: number; writable: boolean }[] = [];
  for (const [k, f] of flags) {
    const l = lookupOf.get(k);
    if (!f.signer && !f.program && l) loaded.push({ k, ...l, writable: f.writable });
    else staticKeys.push(k);
  }
  const rank = (k: string) => {
    const f = flags.get(k)!;
    if (k === payer) return 0;
    if (f.signer && f.writable) return 1;
    if (f.signer) return 2;
    if (f.writable) return 3;
    return 4;
  };
  staticKeys.sort((a, b) => rank(a) - rank(b));
  const numSigners = staticKeys.filter(k => flags.get(k)!.signer).length;
  const numReadonlySigned = staticKeys.filter(k => flags.get(k)!.signer && !flags.get(k)!.writable).length;
  const numReadonlyUnsigned = staticKeys.filter(k => !flags.get(k)!.signer && !flags.get(k)!.writable).length;

  const usedLuts = [...new Set(loaded.map(l => l.lut))].sort((a, b) => a - b);
  const writableLoaded: string[] = [];
  const readonlyLoaded: string[] = [];
  const lookups = usedLuts.map(li => {
    const w = loaded.filter(l => l.lut === li && l.writable).sort((a, b) => a.index - b.index);
    const r = loaded.filter(l => l.lut === li && !l.writable).sort((a, b) => a.index - b.index);
    writableLoaded.push(...w.map(x => x.k));
    readonlyLoaded.push(...r.map(x => x.k));
    return { key: luts[li].key, w: w.map(x => x.index), r: r.map(x => x.index) };
  });
  const order = [...staticKeys, ...writableLoaded, ...readonlyLoaded];
  const indexOf = new Map(order.map((k, i) => [k, i]));

  const parts: Uint8Array[] = [new Uint8Array([0x80, numSigners, numReadonlySigned, numReadonlyUnsigned]), shortvec(staticKeys.length), ...staticKeys.map(key), key(blockhash), shortvec(ixs.length)];
  for (const ix of ixs) {
    parts.push(new Uint8Array([indexOf.get(ix.programId)!]), shortvec(ix.accounts.length), new Uint8Array(ix.accounts.map(a => indexOf.get(a.pubkey)!)), shortvec(ix.data.length), ix.data);
  }
  parts.push(shortvec(lookups.length));
  for (const l of lookups) parts.push(key(l.key), shortvec(l.w.length), new Uint8Array(l.w), shortvec(l.r.length), new Uint8Array(l.r));
  return concat(...parts);
}

export function signedTx(message: Uint8Array, signatures: Uint8Array[]) {
  return concat(shortvec(signatures.length), ...signatures, message);
}

// ============ The lightning ================================================ //

export type SolArbPlan = {
  message: Uint8Array;
  borrowed: bigint;
  /** USDC the second swap is quoted to return (before Kamino's fee). */
  quotedBack: bigint;
  /** SOL (lamports) the first swap is quoted to return. */
  solOut: bigint;
  dexBuy: string;
  dexSell: string;
  userUsdc: string;
};

/**
 * Builds the flash-arbitrage transaction for `user` (who signs and pays the fee).
 * USDC amount in 6-decimal units. Venues are Jupiter dex labels (e.g. Whirlpool, Raydium CLMM).
 */
export async function buildSolanaArb(opts: {
  rpc: Rpc;
  user: string;
  usdcAmount: bigint;
  dexBuy: string;
  dexSell: string;
  priorityMicroLamports?: number;
  fetchFn?: typeof fetch;
}): Promise<SolArbPlan> {
  const { rpc, user, usdcAmount, dexBuy, dexSell } = opts;
  const f = opts.fetchFn ?? fetch;
  const reserve = await loadReserve(rpc);
  if (reserve.market !== KAMINO_MAIN_MARKET || reserve.mint !== USDC_MINT) throw new Error('Unexpected Kamino reserve');
  const userUsdc = ata(user, USDC_MINT);

  const q1 = await jupQuote(USDC_MINT, WSOL_MINT, usdcAmount, dexBuy, f);
  const q2 = await jupQuote(WSOL_MINT, USDC_MINT, BigInt(q1.outAmount), dexSell, f);
  const [leg1, leg2] = [await jupInstructions(q1, user, f), await jupInstructions(q2, user, f)];

  // Setup (idempotent ATA creation) first, then the flash borrow, both swaps, the repay.
  const seen = new Set<string>();
  const setup = [...leg1.setup, ...leg2.setup].filter(ix => {
    const id = `${ix.programId}:${ix.accounts.map(a => a.pubkey).join(',')}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const pre = [...computeIxs(1_000_000, opts.priorityMicroLamports ?? 20_000), ...setup];
  const borrowIndex = pre.length;
  const ixs = [
    ...pre,
    flashIx('borrow', user, userUsdc, reserve, usdcAmount),
    leg1.swap,
    leg2.swap,
    flashIx('repay', user, userUsdc, reserve, usdcAmount, borrowIndex),
  ];
  const luts = await loadLuts(rpc, [...leg1.luts, ...leg2.luts]);
  const { value } = await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
  const message = compileV0(user, ixs, value.blockhash, luts);
  return { message, borrowed: usdcAmount, quotedBack: BigInt(q2.outAmount), solOut: BigInt(q1.outAmount), dexBuy, dexSell, userUsdc };
}

export type SimResult = { ok: boolean; err?: unknown; logs: string[]; usdcAfter?: bigint };

/** Simulates without signatures (sigVerify off), reading the user's USDC balance after the trade. */
export async function simulate(rpc: Rpc, plan: SolArbPlan): Promise<SimResult> {
  const tx = signedTx(plan.message, [new Uint8Array(64)]);
  const r = await rpc('simulateTransaction', [
    base64.encode(tx),
    { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', accounts: { encoding: 'base64', addresses: [plan.userUsdc] } },
  ]);
  const v = r.value;
  let usdcAfter: bigint | undefined;
  const acct = v.accounts?.[0];
  if (acct?.data?.[0]) {
    const d = base64.decode(acct.data[0]);
    if (d.length >= 72) usdcAfter = d.slice(64, 72).reduceRight((n: bigint, byte: number) => (n << BigInt(8)) | BigInt(byte), BigInt(0));
  }
  return { ok: v.err == null, err: v.err, logs: v.logs ?? [], usdcAfter };
}

export async function usdcBalance(rpc: Rpc, tokenAccount: string): Promise<bigint> {
  // getAccountInfo works on every public RPC (getTokenAccountBalance is "indexed" on some).
  try {
    const r = await rpc('getAccountInfo', [tokenAccount, { encoding: 'base64', dataSlice: { offset: 64, length: 8 } }]);
    if (!r?.value) return BigInt(0);
    const d = base64.decode(r.value.data[0]);
    return d.reduceRight((n: bigint, byte: number) => (n << BigInt(8)) | BigInt(byte), BigInt(0));
  } catch {
    return BigInt(0);
  }
}

/** Signs with a 32-byte ed25519 seed and sends. Returns the signature (base58). */
export async function signAndSend(rpc: Rpc, message: Uint8Array, secret: Uint8Array): Promise<string> {
  const sig = ed25519.sign(message, secret);
  const tx = signedTx(message, [sig]);
  await rpc('sendTransaction', [base64.encode(tx), { encoding: 'base64', skipPreflight: true, maxRetries: 3 }]);
  return base58.encode(sig);
}

export async function confirm(rpc: Rpc, signature: string, timeoutMs = 60_000): Promise<'ok' | 'failed' | 'timeout'> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const r = await rpc('getSignatureStatuses', [[signature]]).catch(() => null);
    const s = r?.value?.[0];
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') return s.err ? 'failed' : 'ok';
    await new Promise(res => setTimeout(res, 2000));
  }
  return 'timeout';
}

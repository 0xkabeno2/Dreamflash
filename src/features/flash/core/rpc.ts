import { StaticJsonRpcProvider, type Provider } from '@ethersproject/providers';

import { getProvider } from '@/handlers/web3';

import { apiVersion, userEndpoints } from '../data/apiStore';
import { FLASH_CHAINS, type FlashChainId, type FlashEvmChainId } from './chains';

const cache = new Map<string, StaticJsonRpcProvider>();
/** Index of the RPC that last worked per chain, so we start there next time. */
const preferred = new Map<FlashEvmChainId, number>();

export function publicProvider(url: string, chainId: number) {
  let p = cache.get(url);
  if (!p) {
    p = new StaticJsonRpcProvider({ url, timeout: 15_000 }, chainId);
    cache.set(url, p);
  }
  return p;
}

/**
 * A user endpoint is only used on a chain after it proved it serves that chain (eth_chainId, or
 * getGenesisHash for Solana), so a URL ticked for the wrong chain can never feed wrong data.
 */
const verified = new Map<string, boolean | 'pending'>();
const SOLANA_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

async function verifyEndpoint(url: string, chainId: FlashChainId): Promise<boolean> {
  const body = chainId === 101 ? { jsonrpc: '2.0', id: 1, method: 'getGenesisHash' } : { jsonrpc: '2.0', id: 1, method: 'eth_chainId' };
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = (await res.json()) as { result?: string };
    return chainId === 101 ? j.result === SOLANA_GENESIS : Number(j.result) === chainId;
  } catch {
    return false;
  }
}

/** True when `url` is known to serve `chainId`; starts a background check the first time. */
export function isVerified(url: string, chainId: FlashChainId): boolean {
  const k = `${chainId}|${url}`;
  const v = verified.get(k);
  if (v === undefined) {
    verified.set(k, 'pending');
    verifyEndpoint(url, chainId).then(ok => {
      verified.set(k, ok);
      providerCache.delete(chainId as FlashEvmChainId);
    });
    return false;
  }
  return v === true;
}

/** Checks a URL now (Settings → APIs uses it when saving). */
export async function testEndpoint(url: string, chainId: FlashChainId): Promise<boolean> {
  const ok = await verifyEndpoint(url, chainId);
  verified.set(`${chainId}|${url}`, ok);
  providerCache.delete(chainId as FlashEvmChainId);
  return ok;
}

/** The user's own APIs (Settings → APIs) first, then the public nodes. HTTPS only. */
export function logRpcUrls(chainId: FlashChainId): string[] {
  const mine = userEndpoints(chainId, 'rpc')
    .map(e => e.https)
    .filter(u => !!u && isVerified(u, chainId));
  return [...new Set([...mine, ...FLASH_CHAINS[chainId].logRpcs])];
}

const providerCache = new Map<FlashEvmChainId, { v: number; list: Provider[] }>();

/** The user's APIs first, then the app's own RPC (if it has one), then every free public RPC. */
function providers(chainId: FlashEvmChainId): Provider[] {
  const cached = providerCache.get(chainId);
  if (cached && cached.v === apiVersion()) return cached.list;
  const list: Provider[] = [];
  for (const e of userEndpoints(chainId, 'rpc')) if (e.https && isVerified(e.https, chainId)) list.push(publicProvider(e.https, chainId));
  try {
    list.push(getProvider({ chainId }));
  } catch {
    // chain not in the app's RPC list
  }
  for (const url of FLASH_CHAINS[chainId].logRpcs) list.push(publicProvider(url, chainId));
  providerCache.set(chainId, { v: apiVersion(), list });
  preferred.delete(chainId);
  return list;
}

/**
 * Runs `fn` against one RPC and fails over to the next when it throws (rate limits, empty
 * "missing revert data" answers, timeouts). Throws only when every RPC failed.
 */
export async function withRpc<T>(chainId: FlashEvmChainId, fn: (p: Provider) => Promise<T>): Promise<T> {
  const list = providers(chainId);
  const start = preferred.get(chainId) ?? 0;
  let lastError: unknown;
  for (let k = 0; k < list.length; k++) {
    const i = (start + k) % list.length;
    try {
      const out = await fn(list[i]);
      preferred.set(chainId, i);
      return out;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

/** A short, human message for an RPC error (no raw ethers dumps on screen). */
export function friendlyError(e: unknown): string {
  const msg = String((e as Error)?.message ?? e);
  if (/missing revert data|CALL_EXCEPTION/i.test(msg)) return 'node returned an empty answer, retrying';
  if (/timeout|timed out/i.test(msg)) return 'node timed out, retrying';
  if (/429|rate|limit/i.test(msg)) return 'node rate-limited, retrying';
  if (/network|fetch/i.test(msg)) return 'network issue, retrying';
  return 'node error, retrying';
}

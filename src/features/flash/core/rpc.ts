import { StaticJsonRpcProvider, type Provider } from '@ethersproject/providers';

import { getProvider } from '@/handlers/web3';

import { FLASH_CHAINS, type FlashEvmChainId } from './chains';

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

/** The app's own RPC first (if it has one for this chain), then every free public RPC. */
function providers(chainId: FlashEvmChainId): Provider[] {
  const list: Provider[] = [];
  try {
    list.push(getProvider({ chainId }));
  } catch {
    // chain not in the app's RPC list
  }
  for (const url of FLASH_CHAINS[chainId].logRpcs) list.push(publicProvider(url, chainId));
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

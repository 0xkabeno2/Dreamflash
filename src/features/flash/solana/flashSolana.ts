import { HDNode, isValidMnemonic } from '@ethersproject/hdnode';
import { mnemonicToSeed } from 'bip39';
import { createMMKV } from 'react-native-mmkv';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { deriveSolanaAccountNode } from '@/features/solana/core/derivation';
import { getHdPath, WalletLibraryType } from '@/features/wallet/core/walletLibrary';
import { saveSolanaKey } from '@/features/wallet/data/solanaKeychain';
import { loadSeedPhraseAndMigrateIfNeeded } from '@/model/wallet';

const storage = createMMKV({ id: 'dreamflash-solana' });

/**
 * Dreamflash's Solana side is execute-only: one address per imported EVM account, derived from
 * the same recovery phrase (m/44'/501'/index'/0', the Phantom / Solflare / Jupiter path). Only the
 * public address is cached here; the key goes to the encrypted keychain for signing fires.
 * No token list, no balances beyond the SOL that pays fees.
 */
type SolState = {
  addresses: Record<string, string>;
  put: (key: string, address: string) => void;
};

export const useFlashSolanaStore = create<SolState>()(
  persist(
    set => ({
      addresses: {},
      put: (key, address) => set(s => ({ addresses: { ...s.addresses, [key]: address } })),
    }),
    {
      name: 'dreamflash.solana',
      storage: createJSONStorage(() => ({
        getItem: (k: string) => storage.getString(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => {
          storage.remove(k);
        },
      })),
    }
  )
);

export const solKey = (evmAddress: string) => evmAddress.toLowerCase();

export function useFlashSolanaAddress(evmAddress?: string) {
  return useFlashSolanaStore(s => (evmAddress ? s.addresses[solKey(evmAddress)] : undefined));
}

/**
 * Unlocks the recovery phrase once, checks it really produces this EVM account, derives the
 * Solana account at the same index and caches its address. Private-key-only wallets have no
 * phrase, so they cannot have a derived Solana address.
 */
export async function deriveFlashSolana(walletId: string, index: number, evmAddress: string): Promise<string> {
  const phrase = await loadSeedPhraseAndMigrateIfNeeded(walletId);
  if (!phrase || !isValidMnemonic(phrase)) throw new Error('This wallet was imported with a private key, so it has no recovery phrase to derive Solana from.');
  let seed: Uint8Array | undefined;
  try {
    seed = await mnemonicToSeed(phrase);
    const evm = HDNode.fromSeed(seed).derivePath(getHdPath({ type: WalletLibraryType.bip39, index })).address;
    if (evm.toLowerCase() !== evmAddress.toLowerCase()) throw new Error('The recovery phrase does not match this account.');
    const node = deriveSolanaAccountNode(seed, index);
    try {
      await saveSolanaKey(node.address, node.privateKey).catch(() => undefined);
      useFlashSolanaStore.getState().put(solKey(evmAddress), node.address);
      return node.address;
    } finally {
      node.privateKey.fill(0);
      node.chainCode.fill(0);
    }
  } finally {
    seed?.fill(0);
  }
}

/** SOL balance (fees only) from a public RPC. */
export async function solBalance(address: string): Promise<number> {
  for (const url of ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com']) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [address] }),
      });
      const j = (await res.json()) as { result?: { value?: number } };
      if (typeof j.result?.value === 'number') return j.result.value / 1e9;
    } catch {
      // next RPC
    }
  }
  throw new Error('Solana RPC unavailable');
}

import { useEffect, useState } from 'react';

import { useAccountAddress } from '@/state/wallets/walletsStore';

import { FLASH_EVM_CHAINS, SOLANA_CHAIN_ID, type FlashChainId } from '../core/chains';
import { withRpc } from '../core/rpc';
import { solBalance, useFlashSolanaAddress } from '../solana/flashSolana';

/** Native gas balance of the imported wallet on every chain (SOL for its derived Solana address). */
export function useGasBalances() {
  const address = useAccountAddress();
  const solAddress = useFlashSolanaAddress(address);
  const [balances, setBalances] = useState<Partial<Record<FlashChainId, number>>>({});

  useEffect(() => {
    if (!address) return;
    let alive = true;
    const load = async () => {
      const entries = await Promise.all(
        FLASH_EVM_CHAINS.map(async id => {
          try {
            const wei = await withRpc(id, p => p.getBalance(address));
            return [id, Number(wei.toString()) / 1e18] as const;
          } catch {
            return [id, undefined] as const;
          }
        })
      );
      const next: Partial<Record<FlashChainId, number>> = {};
      for (const [id, v] of entries) if (v !== undefined) next[id] = v;
      if (solAddress) {
        try {
          next[SOLANA_CHAIN_ID] = await solBalance(solAddress);
        } catch {
          // leave unknown
        }
      }
      if (alive) setBalances(next);
    };
    load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [address, solAddress]);

  return { address, solAddress, balances };
}

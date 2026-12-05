import { useEffect, useState } from 'react';

import { getProvider } from '@/handlers/web3';
import { useAccountAddress } from '@/state/wallets/walletsStore';

import { FLASH_CHAIN_LIST, type FlashChainId } from '../core/chains';

/** ETH gas balance of the imported wallet on each flash chain. */
export function useGasBalances() {
  const address = useAccountAddress();
  const [balances, setBalances] = useState<Partial<Record<FlashChainId, number>>>({});

  useEffect(() => {
    if (!address) return;
    let alive = true;
    const load = async () => {
      const next: Partial<Record<FlashChainId, number>> = {};
      for (const c of FLASH_CHAIN_LIST) {
        try {
          const wei = await getProvider({ chainId: c.id }).getBalance(address);
          next[c.id] = Number(wei.toString()) / 1e18;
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
  }, [address]);

  return { address, balances };
}

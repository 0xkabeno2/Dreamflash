import { createMMKV } from 'react-native-mmkv';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { flashLog } from '../debug/flashLog';
import { FLASH_CHAINS, FLASH_CHAIN_LIST, type FlashChainId } from '../core/chains';
import { buildDeal, checkHealth, fetchBorrowers, getBlockNumber, isWatchable, type FlashDeal } from '../core/aaveScanner';

const storage = createMMKV({ id: 'dreamflash' });

export type FlashMode = 'paper' | 'live';
export type ChainFilter = 'all' | FlashChainId;

export type FlashFill = {
  id: string;
  dealId: string;
  chainId: FlashChainId;
  mode: FlashMode;
  /** Who fired it. The VPS writes its own fills through its API later. */
  source: 'phone' | 'vps';
  pair: string;
  profitUsd: number;
  gasUsd: number;
  ok: boolean;
  note: string;
  at: number;
};

type ChainScan = { borrowers: string[]; lastBlock: number; lastScanAt: number; error?: string };

type FlashState = {
  mode: FlashMode;
  autoFire: boolean;
  killSwitch: boolean;
  minProfitUsd: number;
  rentGoalUsd: number;
  enabledChains: FlashChainId[];
  filter: ChainFilter;
  vpsUrl: string;
  scans: Partial<Record<FlashChainId, ChainScan>>;
  deals: FlashDeal[];
  fills: FlashFill[];
  scanning: boolean;
  set: (patch: Partial<Pick<FlashState, 'autoFire' | 'killSwitch' | 'minProfitUsd' | 'rentGoalUsd' | 'enabledChains' | 'filter' | 'vpsUrl'>>) => void;
  scan: () => Promise<void>;
  fire: (dealId: string) => Promise<FlashFill>;
  clearPaper: () => void;
};

/** Days of history to backfill the first time a chain is scanned. */
const BACKFILL_DAYS = 3;
const MAX_BORROWERS = 4000;

export const useFlashStore = create<FlashState>()(
  persist(
    (set, get) => ({
      mode: 'paper',
      autoFire: false,
      killSwitch: false,
      minProfitUsd: 1,
      rentGoalUsd: 0,
      enabledChains: [8453],
      filter: 'all',
      vpsUrl: '',
      scans: {},
      deals: [],
      fills: [],
      scanning: false,

      set: patch => set(patch),

      scan: async () => {
        if (get().scanning || get().killSwitch) return;
        set({ scanning: true });
        try {
          const next: FlashDeal[] = [];
          for (const chainId of get().enabledChains) {
            const chain = FLASH_CHAINS[chainId];
            const prev = get().scans[chainId] ?? { borrowers: [], lastBlock: 0, lastScanAt: 0 };
            try {
              const head = await getBlockNumber(chainId);
              const backfill = Math.floor((BACKFILL_DAYS * 86_400) / chain.blockTime);
              const from = prev.lastBlock ? prev.lastBlock + 1 : head - backfill;
              const fresh = from <= head ? await fetchBorrowers(chainId, from, head) : [];
              const borrowers = [...new Set([...fresh, ...prev.borrowers])].slice(0, MAX_BORROWERS);
              const health = await checkHealth(chainId, borrowers);
              const watch = health.filter(isWatchable).sort((a, b) => a.healthFactor - b.healthFactor).slice(0, 25);
              for (const h of watch) {
                const deal = await buildDeal(chainId, h).catch(err => {
                  flashLog.warn(`[flash] buildDeal ${chainId} ${h.user}`, err);
                  return null;
                });
                if (deal) next.push(deal);
              }
              flashLog.info(`[flash] scan chain ${chainId} blocks ${from}-${head}: ${borrowers.length} borrowers, ${watch.length} watched`);
              // Drop positions that were fully repaid or closed.
              const alive = new Set(health.map(h => h.user));
              set(s => ({
                scans: { ...s.scans, [chainId]: { borrowers: borrowers.filter(b => alive.has(b)), lastBlock: head, lastScanAt: Date.now() } },
              }));
            } catch (e) {
              flashLog.error(`[flash] scan failed chain ${chainId}`, e);
              set(s => ({ scans: { ...s.scans, [chainId]: { ...prev, error: String((e as Error)?.message ?? e).slice(0, 120) } } }));
            }
          }
          next.sort((a, b) => Number(b.liquidatable) - Number(a.liquidatable) || b.estProfitUsd - a.estProfitUsd);
          set({ deals: next });
          const { autoFire, minProfitUsd } = get();
          if (autoFire) {
            for (const d of next) {
              if (d.liquidatable && d.estProfitUsd >= minProfitUsd) await get().fire(d.id);
            }
          }
        } finally {
          set({ scanning: false });
        }
      },

      /**
       * Paper mode: re-checks the position on-chain right now, then records what the
       * lightning would have made. No transaction is sent and no funds move.
       */
      fire: async dealId => {
        const deal = get().deals.find(d => d.id === dealId);
        const base = {
          id: `${dealId}:${Date.now()}`,
          dealId,
          chainId: (deal?.chainId ?? 8453) as FlashChainId,
          mode: get().mode,
          source: 'phone' as const,
          pair: deal ? `${deal.collateral.symbol}/${deal.debt.symbol}` : '?',
          at: Date.now(),
        };
        let fill: FlashFill;
        if (!deal) {
          fill = { ...base, profitUsd: 0, gasUsd: 0, ok: false, note: 'Deal gone' };
        } else if (get().mode === 'live') {
          fill = { ...base, profitUsd: 0, gasUsd: 0, ok: false, note: 'Live firing is locked' };
        } else {
          const [now] = await checkHealth(deal.chainId, [deal.user]).catch(() => []);
          if (!now || now.healthFactor >= 1) {
            fill = { ...base, profitUsd: 0, gasUsd: deal.gasUsd, ok: false, note: 'Not liquidatable now: would revert, gas only' };
          } else {
            const fresh = (await buildDeal(deal.chainId, now).catch(() => null)) ?? deal;
            const ok = fresh.estProfitUsd > 0;
            fill = {
              ...base,
              profitUsd: ok ? fresh.estProfitUsd : 0,
              gasUsd: fresh.gasUsd,
              ok,
              note: ok ? 'Paper fill' : 'Unprofitable: contract would revert, gas only',
            };
          }
        }
        set(s => ({ fills: [fill, ...s.fills].slice(0, 500) }));
        return fill;
      },

      clearPaper: () => set(s => ({ fills: s.fills.filter(f => f.mode !== 'paper') })),
    }),
    {
      name: 'dreamflash.store',
      version: 1,
      storage: createJSONStorage(() => ({
        getItem: (k: string) => storage.getString(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => {
          storage.remove(k);
        },
      })),
      partialize: s => ({
        autoFire: s.autoFire,
        killSwitch: s.killSwitch,
        minProfitUsd: s.minProfitUsd,
        rentGoalUsd: s.rentGoalUsd,
        enabledChains: s.enabledChains,
        filter: s.filter,
        vpsUrl: s.vpsUrl,
        scans: s.scans,
        fills: s.fills,
      }),
    }
  )
);

export function earningsSummary(fills: FlashFill[]) {
  const dayAgo = Date.now() - 86_400_000;
  const monthAgo = Date.now() - 30 * 86_400_000;
  const sum = (from: number, mode?: FlashMode) =>
    fills.filter(f => f.at >= from && (!mode || f.mode === mode)).reduce((t, f) => t + f.profitUsd - (f.ok ? 0 : f.gasUsd), 0);
  return {
    today: sum(dayAgo),
    month: sum(monthAgo),
    total: sum(0),
    paperTotal: sum(0, 'paper'),
    liveTotal: sum(0, 'live'),
    wins: fills.filter(f => f.ok).length,
    misses: fills.filter(f => !f.ok).length,
  };
}

export { FLASH_CHAIN_LIST };

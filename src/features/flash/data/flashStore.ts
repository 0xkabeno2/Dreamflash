import { createMMKV } from 'react-native-mmkv';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { useWalletsStore } from '@/state/wallets/walletsStore';

import { flashLog } from '../debug/flashLog';
import { FLASH_CHAINS, FLASH_CHAIN_LIST, isEvmChain, type FlashChainId, type FlashEvmChainId } from '../core/chains';
import { buildDeal, checkHealth, fetchBorrowers, getBlockNumber, isWatchable, watchOnlyDeal, type FlashDeal } from '../core/aaveScanner';
import { scanArbs } from '../core/arbScanner';
import { borrowFor, type BorrowSettings } from '../core/borrowSettings';
import { fireLive, simulateProfitUsd } from '../core/executor';
import { friendlyError } from '../core/rpc';
import { scanSolanaArbs } from '../core/solanaScanner';
import { fireSolanaArb, simulateSolanaProfitUsd } from '../solana/solanaFire';
import { solKey, useFlashSolanaStore } from '../solana/flashSolana';

const storage = createMMKV({ id: 'dreamflash' });

export type ChainFilter = 'all' | FlashChainId;

/** One real trade (a transaction that was sent). */
export type FlashFill = {
  id: string;
  dealId: string;
  chainId: FlashChainId;
  kind: 'liquidation' | 'arb';
  /** Who fired it. The VPS writes its own fills through its API later. */
  source: 'phone' | 'vps';
  pair: string;
  route: string;
  borrowedUsd: number;
  profitUsd: number;
  gasUsd: number;
  ok: boolean;
  note: string;
  txHash?: string;
  wallet?: string;
  at: number;
};

export type FireOutcome = { sent: boolean; ok: boolean; title: string; message: string; fill?: FlashFill };

type ChainScan = {
  borrowers: string[];
  lastBlock: number;
  lastScanAt: number;
  error?: string;
  /** Lowest block whose Borrow events have been read; the backfill walks down to backfillTarget. */
  backfillLow?: number;
  backfillTarget?: number;
};

/** Ghost mode: a deal the app would have fired, and what happened to it on-chain afterwards. */
export type GhostEntry = {
  id: string;
  dealId: string;
  chainId: FlashChainId;
  kind: 'liquidation' | 'arb';
  pair: string;
  route: string;
  user?: string;
  sizeUsd: number;
  /** eth_call / Solana simulation when an executor or Solana address exists, else the estimate. */
  profitUsd: number;
  simulated: boolean;
  at: number;
  check?: { at: number; taken: boolean | null; note: string };
};

type FlashState = {
  killSwitch: boolean;
  /** Ghost mode: log every deal it would fire, never send anything. */
  ghost: boolean;
  ghostLog: GhostEntry[];
  rentGoalUsd: number;
  filter: ChainFilter;
  vpsUrl: string;
  borrow: Partial<Record<FlashChainId, BorrowSettings>>;
  /** Deployed executor per EVM chain (ownerless: any wallet can use it). */
  executors: Partial<Record<FlashEvmChainId, string>>;
  scans: Partial<Record<FlashChainId, ChainScan>>;
  deals: FlashDeal[];
  fills: FlashFill[];
  scanning: boolean;
  firing: Record<string, boolean>;
  set: (patch: Partial<Pick<FlashState, 'killSwitch' | 'ghost' | 'rentGoalUsd' | 'filter' | 'vpsUrl' | 'executors'>>) => void;
  ghostRecord: (deal: FlashDeal) => Promise<GhostEntry>;
  ghostCheck: () => Promise<void>;
  clearGhost: () => void;
  setBorrow: (chainId: FlashChainId, patch: Partial<BorrowSettings>) => void;
  rules: (chainId: FlashChainId) => BorrowSettings;
  enabledChains: () => FlashChainId[];
  /** Re-quotes a deal at the user's borrow amount, right before firing. */
  requote: (deal: FlashDeal) => Promise<FlashDeal | null>;
  scan: () => Promise<void>;
  fire: (dealId: string) => Promise<FireOutcome>;
  fireSolana: (deal: FlashDeal) => Promise<FireOutcome>;
};

/** Days of history to backfill the first time a chain is scanned. */
const BACKFILL_DAYS = 3;
const MAX_BORROWERS = 4000;
/** Ethereum backfill is lighter: 12 s blocks and the most expensive RPC traffic. */
const BACKFILL_DAYS_BY_CHAIN: Partial<Record<FlashChainId, number>> = { 1: 2 };

async function scanEvmChain(chainId: FlashEvmChainId, prev: ChainScan, rules: BorrowSettings) {
  const chain = FLASH_CHAINS[chainId];
  const head = await getBlockNumber(chainId);
  const backfill = Math.floor(((BACKFILL_DAYS_BY_CHAIN[chainId] ?? BACKFILL_DAYS) * 86_400) / chain.blockTime);
  // New blocks first (small range), then keep walking the history backwards a slice per scan,
  // so fast chains like Arbitrum never stall on one huge backfill.
  const fromNew = prev.lastBlock ? prev.lastBlock + 1 : head;
  const fresh = fromNew <= head ? await fetchBorrowers(chainId, fromNew, head, 15) : { users: [], lowest: head + 1 };
  const target = prev.backfillTarget ?? head - backfill;
  const low = prev.backfillLow ?? (prev.lastBlock ? prev.lastBlock + 1 : head + 1);
  let backfillLow = low;
  let older: string[] = [];
  if (low > target) {
    const r = await fetchBorrowers(chainId, target, low - 1, 25);
    older = r.users;
    backfillLow = r.lowest;
  }
  const borrowers = [...new Set([...fresh.users, ...older, ...prev.borrowers])].slice(0, MAX_BORROWERS);
  const health = await checkHealth(chainId, borrowers);
  const watch = health.filter(isWatchable).sort((a, b) => a.healthFactor - b.healthFactor).slice(0, 25);
  const deals: FlashDeal[] = [];
  for (const h of watch) {
    const deal = await buildDeal(chainId, h, rules).catch(err => {
      flashLog.warn(`[flash] buildDeal ${chainId} ${h.user}: ${friendlyError(err)}`);
      return null;
    });
    // every watched position shows on the board, even when its details could not be read yet
    deals.push(deal ?? watchOnlyDeal(chainId, h));
  }
  const arbs = await scanArbs(chainId, rules).catch(err => {
    flashLog.warn(`[flash] arbs ${chainId}: ${friendlyError(err)}`);
    return [] as FlashDeal[];
  });
  flashLog.info(
    `[flash] scan ${chain.name} head ${head}, history to ${backfillLow} (target ${target}): ${borrowers.length} borrowers, ${watch.length} watched, ${arbs.length} swap routes`
  );
  const alive = new Set(health.map(h => h.user));
  // keep borrowers whose check failed this round so they are re-checked next time
  const kept = health.length ? borrowers.filter(b => alive.has(b)) : borrowers;
  return {
    deals: [...deals, ...arbs],
    scan: { borrowers: kept, lastBlock: head, lastScanAt: Date.now(), backfillLow, backfillTarget: target } as ChainScan,
  };
}

const GHOST_DEDUPE_MS = 5 * 60_000;
const usd0 = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

export const useFlashStore = create<FlashState>()(
  persist(
    (set, get) => ({
      killSwitch: false,
      ghost: false,
      ghostLog: [],
      rentGoalUsd: 0,
      filter: 'all',
      vpsUrl: '',
      borrow: {},
      executors: {},
      scans: {},
      deals: [],
      fills: [],
      scanning: false,
      firing: {},

      set: patch => set(patch),
      setBorrow: (chainId, patch) => set(s => ({ borrow: { ...s.borrow, [chainId]: { ...borrowFor(s.borrow, chainId), ...patch } } })),
      rules: chainId => borrowFor(get().borrow, chainId),
      enabledChains: () => FLASH_CHAIN_LIST.map(c => c.id).filter(id => borrowFor(get().borrow, id).enabled),

      requote: async deal => {
        const rules = get().rules(deal.chainId);
        const size = rules.borrowUsd;
        if (!isEvmChain(deal.chainId)) return (await scanSolanaArbs(rules, size)).find(d => d.id === deal.id) ?? null;
        if (deal.kind === 'arb') return (await scanArbs(deal.chainId, rules, { sizeUsd: size, onlyId: deal.id }))[0] ?? null;
        const [h] = await checkHealth(deal.chainId, [deal.user]);
        return h ? buildDeal(deal.chainId, h, rules, size) : null;
      },

      ghostRecord: async deal => {
        const evm = useWalletsStore.getState().accountAddress;
        let profit: number | null = null;
        if (isEvmChain(deal.chainId)) {
          const exec = get().executors[deal.chainId];
          if (exec && evm) profit = await simulateProfitUsd(deal, exec, evm);
        } else {
          const sol = evm ? useFlashSolanaStore.getState().addresses[solKey(evm)] : undefined;
          if (sol && deal.arb) profit = await simulateSolanaProfitUsd(deal, sol);
        }
        const entry: GhostEntry = {
          id: `${deal.id}:${Date.now()}`,
          dealId: deal.id,
          chainId: deal.chainId,
          kind: deal.kind,
          pair: deal.kind === 'arb' ? deal.user : `${deal.collateral.symbol}/${deal.debt.symbol}`,
          route: deal.protocol,
          user: deal.kind === 'liquidation' ? deal.user : undefined,
          sizeUsd: deal.debtToCoverUsd,
          profitUsd: profit ?? deal.estProfitUsd,
          simulated: profit !== null,
          at: Date.now(),
        };
        set(s => ({ ghostLog: [entry, ...s.ghostLog].slice(0, 500) }));
        return entry;
      },

      ghostCheck: async () => {
        const log = get().ghostLog;
        const updates = new Map<string, GhostEntry['check']>();
        for (const e of log.slice(0, 60)) {
          if (e.check?.taken) continue;
          try {
            if (e.kind === 'liquidation' && e.user && isEvmChain(e.chainId)) {
              const [h] = await checkHealth(e.chainId, [e.user]);
              const taken = !h || h.healthFactor >= 1;
              updates.set(e.id, { at: Date.now(), taken, note: !h ? 'Debt is gone: someone liquidated or repaid it' : taken ? `Health factor now ${h.healthFactor.toFixed(3)}: taken or repaid` : `Still open at health factor ${h.healthFactor.toFixed(3)}` });
            } else {
              const live = get().deals.find(d => d.id === e.dealId);
              const open = !!live && live.estProfitUsd > 0;
              updates.set(e.id, { at: Date.now(), taken: !open, note: open ? `Gap still open: ~$${live!.estProfitUsd.toFixed(2)}` : 'Gap closed: another trade took it or prices moved' });
            }
          } catch {
            updates.set(e.id, { at: Date.now(), taken: null, note: 'Could not check right now' });
          }
        }
        set(s => ({ ghostLog: s.ghostLog.map(e => (updates.has(e.id) ? { ...e, check: updates.get(e.id) } : e)) }));
      },

      clearGhost: () => set({ ghostLog: [] }),

      scan: async () => {
        if (get().scanning || get().killSwitch) return;
        set({ scanning: true });
        try {
          // The scan never reads the user's rules to decide what to scan: every chain, every time.
          const chains = FLASH_CHAIN_LIST.map(c => c.id);
          // Every chain scans on its own; one chain failing never clears the others.
          const results = await Promise.allSettled(
            chains.map(async chainId => {
              const rules = get().rules(chainId);
              if (!isEvmChain(chainId)) return { chainId, deals: await scanSolanaArbs(rules), scan: undefined };
              const prev = get().scans[chainId] ?? { borrowers: [], lastBlock: 0, lastScanAt: 0 };
              const r = await scanEvmChain(chainId, prev, rules);
              return { chainId, ...r };
            })
          );
          const prevDeals = get().deals;
          const next: FlashDeal[] = [];
          const scans = { ...get().scans };
          results.forEach((r, i) => {
            const chainId = chains[i];
            if (r.status === 'fulfilled') {
              next.push(...r.value.deals);
              scans[chainId] = r.value.scan ?? { borrowers: [], lastBlock: 0, lastScanAt: Date.now() };
            } else {
              // keep showing this chain's last good deals while it retries
              next.push(...prevDeals.filter(d => d.chainId === chainId));
              const msg = friendlyError(r.reason);
              flashLog.warn(`[flash] scan ${FLASH_CHAINS[chainId].name}: ${msg}`);
              scans[chainId] = { ...(scans[chainId] ?? { borrowers: [], lastBlock: 0, lastScanAt: 0 }), error: `${FLASH_CHAINS[chainId].name}: ${msg}` };
            }
          });
          next.sort((a, b) => Number(b.liquidatable) - Number(a.liquidatable) || b.estProfitUsd - a.estProfitUsd);
          set({ deals: next, scans });

          if (get().ghost) {
            // Ghost mode: log every deal it would fire (once per deal every few minutes), send nothing.
            const recent = new Map(get().ghostLog.map(g => [g.dealId, g.at]));
            for (const d of next) {
              if (!d.liquidatable) continue;
              if (Date.now() - (recent.get(d.id) ?? 0) < GHOST_DEDUPE_MS) continue;
              await get().ghostRecord(d).catch(() => undefined);
            }
          } else {
            for (const d of next) {
              if (d.liquidatable && get().rules(d.chainId).autoFire && !get().killSwitch) await get().fire(d.id);
            }
          }
        } finally {
          set({ scanning: false });
        }
      },

      fire: async dealId => {
        const scanned = get().deals.find(d => d.id === dealId);
        if (!scanned) return { sent: false, ok: false, title: 'Deal gone', message: 'It changed since the last scan. Pull to refresh.' };
        const chain = FLASH_CHAINS[scanned.chainId];
        if (get().ghost) {
          const g = await get().ghostRecord(scanned);
          return { sent: false, ok: false, title: '👻 Ghost mode: logged', message: `${g.pair} on ${chain.name}\n${g.simulated ? 'Simulated' : 'Estimated'} profit $${g.profitUsd.toFixed(2)}. Nothing was sent.` };
        }
        if (get().killSwitch) return { sent: false, ok: false, title: 'Kill switch is on', message: 'Turn it off in Control to fire.' };
        if (!get().rules(scanned.chainId).enabled) return { sent: false, ok: false, title: `Trading is off on ${chain.name}`, message: 'Turn on "Trade" in Control → Borrowing settings.' };
        // Re-quote at the user's borrow amount: the scan's size is only a probe.
        const deal = await get().requote(scanned).catch(() => null);
        if (!deal) return { sent: false, ok: false, title: 'Deal gone', message: 'It changed since the last scan. Nothing sent.' };
        if (!deal.liquidatable) return { sent: false, ok: false, title: 'Not sent', message: `At your ${usd0(get().rules(deal.chainId).borrowUsd)} borrow amount: ${deal.blockedBy ?? 'not profitable now'}.` };
        if (!isEvmChain(deal.chainId)) return get().fireSolana(deal);
        const exec = get().executors[deal.chainId as FlashEvmChainId];
        if (!exec) return { sent: false, ok: false, title: `No executor on ${chain.name}`, message: 'Deploy it once in Control → Executors. Any wallet can use it after that.' };
        const from = useWalletsStore.getState().accountAddress;
        if (!from) return { sent: false, ok: false, title: 'No wallet', message: 'Import a wallet first.' };
        if (get().firing[dealId]) return { sent: false, ok: false, title: 'Already firing', message: '' };

        set(s => ({ firing: { ...s.firing, [dealId]: true } }));
        try {
          const rules = get().rules(deal.chainId);
          const r = await fireLive(deal, exec, from, rules.minProfitUsd).catch(e => ({
            ok: false,
            sent: false,
            profitUsd: 0,
            gasUsd: 0,
            note: friendlyError(e),
            txHash: undefined as string | undefined,
          }));
          if (!r.sent) return { sent: false, ok: false, title: 'Not sent', message: r.note };
          const fill: FlashFill = {
            id: `${dealId}:${Date.now()}`,
            dealId,
            chainId: deal.chainId,
            kind: deal.kind,
            source: 'phone',
            pair: deal.kind === 'arb' ? deal.user : `${deal.collateral.symbol}/${deal.debt.symbol}`,
            route: deal.kind === 'arb' ? deal.protocol : `Aave V3 · ${deal.liq?.dex ?? ''}`,
            borrowedUsd: deal.debtToCoverUsd,
            profitUsd: r.profitUsd,
            gasUsd: r.gasUsd,
            ok: r.ok,
            note: r.note,
            txHash: r.txHash,
            wallet: from,
            at: Date.now(),
          };
          set(s => ({ fills: [fill, ...s.fills].slice(0, 1000) }));
          return {
            sent: true,
            ok: r.ok,
            title: r.ok ? `⚡ +$${r.profitUsd.toFixed(2)}` : 'Reverted',
            message: `${fill.pair} on ${chain.name}\n${r.note}`,
            fill,
          };
        } finally {
          set(s => {
            const f = { ...s.firing };
            delete f[dealId];
            return { firing: f };
          });
        }
      },

      fireSolana: async deal => {
        const evm = useWalletsStore.getState().accountAddress;
        const sol = evm ? useFlashSolanaStore.getState().addresses[solKey(evm)] : undefined;
        if (!sol) return { sent: false, ok: false, title: 'No Solana address yet', message: 'Tap SOL next to this wallet in the Wallets sheet once to add it.' };
        if (!deal.arb) return { sent: false, ok: false, title: 'Deal has no route', message: '' };
        if (get().firing[deal.id]) return { sent: false, ok: false, title: 'Already firing', message: '' };
        set(s => ({ firing: { ...s.firing, [deal.id]: true } }));
        try {
          const r = await fireSolanaArb(deal, sol, get().rules(deal.chainId).minProfitUsd).catch(e => ({
            ok: false,
            sent: false,
            profitUsd: 0,
            gasUsd: 0,
            note: String((e as Error)?.message ?? e).slice(0, 140),
            txHash: undefined as string | undefined,
          }));
          if (!r.sent) return { sent: false, ok: false, title: 'Not sent', message: r.note };
          const fill: FlashFill = {
            id: `${deal.id}:${Date.now()}`,
            dealId: deal.id,
            chainId: deal.chainId,
            kind: 'arb',
            source: 'phone',
            pair: deal.user,
            route: `Kamino · ${deal.protocol}`,
            borrowedUsd: deal.debtToCoverUsd,
            profitUsd: r.profitUsd,
            gasUsd: r.gasUsd,
            ok: r.ok,
            note: r.note,
            txHash: r.txHash,
            wallet: sol,
            at: Date.now(),
          };
          set(s => ({ fills: [fill, ...s.fills].slice(0, 1000) }));
          return { sent: true, ok: r.ok, title: r.ok ? `⚡ +$${r.profitUsd.toFixed(2)}` : 'Failed on-chain', message: `${deal.user} on Solana\n${r.note}`, fill };
        } finally {
          set(s => {
            const f = { ...s.firing };
            delete f[deal.id];
            return { firing: f };
          });
        }
      },
    }),
    {
      name: 'dreamflash.store',
      version: 3,
      storage: createJSONStorage(() => ({
        getItem: (k: string) => storage.getString(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => {
          storage.remove(k);
        },
      })),
      migrate: (persisted, version) => {
        const p = (persisted ?? {}) as Record<string, unknown>;
        if (version < 2) {
          // v1 had paper fills and a single chain list; live-only from v2.
          const fills = Array.isArray(p.fills) ? (p.fills as Array<Record<string, unknown>>).filter(f => f.mode === 'live') : [];
          const minProfit = typeof p.minProfitUsd === 'number' ? p.minProfitUsd : 1;
          // every chain on by default from v2; the user switches chains off in Control
          const borrow: Partial<Record<FlashChainId, Partial<BorrowSettings>>> = {};
          for (const c of FLASH_CHAIN_LIST) borrow[c.id] = { enabled: true, minProfitUsd: c.id === 1 ? 20 : minProfit };
          return { ...p, fills, borrow, executors: {}, scans: {} } as unknown as FlashState;
        }
        if (version < 3) {
          // v0.3.1: one borrow amount (old max borrow) used at fire time; scans restart their history walk.
          const borrow: Record<string, unknown> = {};
          for (const c of FLASH_CHAIN_LIST) borrow[c.id] = borrowFor(p.borrow as Partial<Record<FlashChainId, BorrowSettings>>, c.id);
          return { ...p, borrow, scans: {}, ghost: false, ghostLog: [] } as unknown as FlashState;
        }
        return p as unknown as FlashState;
      },
      partialize: s => ({
        killSwitch: s.killSwitch,
        ghost: s.ghost,
        ghostLog: s.ghostLog,
        rentGoalUsd: s.rentGoalUsd,
        filter: s.filter,
        vpsUrl: s.vpsUrl,
        borrow: s.borrow,
        executors: s.executors,
        scans: s.scans,
        fills: s.fills,
      }),
    }
  )
);

export type ChainPnl = { chainId: FlashChainId; today: number; month: number; total: number; trades: number; wins: number };

/** PnL from every trade: net of gas. Overall and per chain. */
export function earningsSummary(fills: FlashFill[]) {
  const dayAgo = Date.now() - 86_400_000;
  const monthAgo = Date.now() - 30 * 86_400_000;
  const net = (f: FlashFill) => f.profitUsd - f.gasUsd;
  const sum = (list: FlashFill[], from: number) => list.filter(f => f.at >= from).reduce((t, f) => t + net(f), 0);
  const perChain: ChainPnl[] = FLASH_CHAIN_LIST.map(c => {
    const list = fills.filter(f => f.chainId === c.id);
    return { chainId: c.id, today: sum(list, dayAgo), month: sum(list, monthAgo), total: sum(list, 0), trades: list.length, wins: list.filter(f => f.ok).length };
  });
  return {
    today: sum(fills, dayAgo),
    month: sum(fills, monthAgo),
    total: sum(fills, 0),
    trades: fills.length,
    wins: fills.filter(f => f.ok).length,
    misses: fills.filter(f => !f.ok).length,
    gasSpent: fills.reduce((t, f) => t + f.gasUsd, 0),
    perChain,
  };
}

export { FLASH_CHAIN_LIST };

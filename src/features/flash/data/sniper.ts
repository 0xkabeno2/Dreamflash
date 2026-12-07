import { flashLog } from '../debug/flashLog';
import { buildDeal, checkHealth, type FlashDeal } from '../core/aaveScanner';
import { FLASH_EVM_CHAINS, SOLANA_CHAIN_ID, type FlashEvmChainId } from '../core/chains';
import { scanSolanaArbs } from '../core/solanaScanner';
import { userEndpoints } from './apiStore';
import { useFlashStore } from './flashStore';

/** Positions this close to 1 are re-checked on every new block. */
const SNIPE_HF = 1.02;
const SOLANA_MIN_GAP_MS = 2_000;

type Sub = { ws: WebSocket; closed: boolean };

/**
 * Sniper: subscribes to new blocks over the user's WSS endpoints (Settings → APIs) and, on each
 * block, re-checks the positions closest to liquidation and fires the moment one crosses 1,
 * in the same block it became liquidatable. Fire still simulates first and still needs
 * minProfit, Trade and Auto-fire (ghost mode only logs). Without a WSS endpoint the regular
 * 30 s scan is the only loop.
 */
export function startSniper(): () => void {
  const subs: Sub[] = [];
  const busy = new Set<number>();

  const onEvmBlock = async (chainId: FlashEvmChainId) => {
    if (busy.has(chainId)) return;
    const st = useFlashStore.getState();
    if (st.killSwitch) return;
    const near = st.deals.filter(d => d.chainId === chainId && d.kind === 'liquidation' && d.healthFactor < SNIPE_HF);
    if (!near.length) return;
    busy.add(chainId);
    try {
      const health = await checkHealth(chainId, near.map(d => d.user));
      const fresh: FlashDeal[] = [];
      for (const h of health) {
        if (h.healthFactor >= 1) continue;
        const d = await buildDeal(chainId, h, st.rules(chainId)).catch(() => null);
        if (d) fresh.push(d);
      }
      if (!fresh.length) return;
      useFlashStore.setState(s => ({ deals: [...fresh, ...s.deals.filter(x => !fresh.some(f => f.id === x.id))] }));
      for (const d of fresh) {
        if (!d.liquidatable) continue;
        if (useFlashStore.getState().ghost) await useFlashStore.getState().ghostRecord(d).catch(() => undefined);
        else if (useFlashStore.getState().rules(chainId).autoFire) await useFlashStore.getState().fire(d.id);
      }
    } catch (e) {
      flashLog.warn(`[sniper] ${chainId}: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
    } finally {
      busy.delete(chainId);
    }
  };

  let lastSol = 0;
  const onSolanaSlot = async () => {
    if (busy.has(SOLANA_CHAIN_ID) || Date.now() - lastSol < SOLANA_MIN_GAP_MS) return;
    const st = useFlashStore.getState();
    if (st.killSwitch) return;
    lastSol = Date.now();
    busy.add(SOLANA_CHAIN_ID);
    try {
      const deals = await scanSolanaArbs(st.rules(SOLANA_CHAIN_ID));
      useFlashStore.setState(s => ({ deals: [...deals, ...s.deals.filter(x => !deals.some(f => f.id === x.id))] }));
      for (const d of deals) {
        if (!d.liquidatable) continue;
        if (useFlashStore.getState().ghost) await useFlashStore.getState().ghostRecord(d).catch(() => undefined);
        else if (useFlashStore.getState().rules(SOLANA_CHAIN_ID).autoFire) await useFlashStore.getState().fire(d.id);
      }
    } catch {
      // next slot
    } finally {
      busy.delete(SOLANA_CHAIN_ID);
    }
  };

  const open = (url: string, subscribe: object, onMsg: () => void) => {
    const sub: Sub = { ws: new WebSocket(url), closed: false };
    let retry = 0;
    const wire = () => {
      sub.ws.onopen = () => {
        retry = 0;
        sub.ws.send(JSON.stringify(subscribe));
      };
      sub.ws.onmessage = ev => {
        // the first message is the subscription id; every later one is a block/slot
        if (typeof ev.data === 'string' && ev.data.includes('"params"')) onMsg();
      };
      sub.ws.onclose = () => {
        if (sub.closed) return;
        // reconnect with backoff; HTTPS polling covers the gap
        retry = Math.min(retry + 1, 6);
        setTimeout(() => {
          if (sub.closed) return;
          sub.ws = new WebSocket(url);
          wire();
        }, 1_000 * 2 ** retry);
      };
      sub.ws.onerror = () => undefined;
    };
    wire();
    subs.push(sub);
  };

  for (const chainId of FLASH_EVM_CHAINS) {
    const wss = userEndpoints(chainId, 'rpc').find(e => e.wss)?.wss;
    if (wss) open(wss, { jsonrpc: '2.0', id: 1, method: 'eth_subscribe', params: ['newHeads'] }, () => onEvmBlock(chainId));
  }
  const solWss = userEndpoints(SOLANA_CHAIN_ID, 'rpc').find(e => e.wss)?.wss;
  if (solWss) open(solWss, { jsonrpc: '2.0', id: 1, method: 'slotSubscribe' }, onSolanaSlot);
  if (subs.length) flashLog.info(`[sniper] live on ${subs.length} WSS endpoint(s)`);

  return () => {
    for (const s of subs) {
      s.closed = true;
      try {
        s.ws.close();
      } catch {
        // already closed
      }
    }
  };
}

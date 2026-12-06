import { createMMKV } from 'react-native-mmkv';

import { flashLog } from '../debug/flashLog';
import { type FlashChainId } from '../core/chains';

/**
 * Client for the Dreamflash VPS bot API. The phone only MONITORS and CONTROLS the bot here;
 * VPS deals never enter the phone's own Deals feed.
 *
 * API the VPS bot will serve (all JSON, header `Authorization: Bearer <token>`):
 *   GET  /api/status          -> VpsStatus
 *   GET  /api/fills?limit=50  -> { fills: VpsFill[] }
 *   POST /api/control         <- { action: 'start' | 'stop' }  -> VpsStatus
 */
export type VpsStatus = {
  online: boolean;
  running: boolean;
  version?: string;
  uptimeSec?: number;
  wallet?: string;
  chains?: FlashChainId[];
  balances?: Partial<Record<string, number>>;
  lastScanAt?: number;
  watching?: number;
  wins?: number;
  losses?: number;
  profitUsd?: number;
  gasSpentUsd?: number;
};

export type VpsFill = {
  id: string;
  chainId: FlashChainId;
  pair: string;
  ok: boolean;
  profitUsd: number;
  gasUsd: number;
  note?: string;
  txHash?: string;
  at: number;
};

// Token kept in its own encrypted MMKV instance, never in the zustand store or logs.
const secure = createMMKV({ id: 'dreamflash-vps', encryptionKey: 'dreamflash-vps-v1' });
const TOKEN_KEY = 'token';

export const vpsToken = {
  get: () => secure.getString(TOKEN_KEY) ?? '',
  set: (t: string) => (t ? secure.set(TOKEN_KEY, t.trim()) : secure.remove(TOKEN_KEY)),
};

function normalize(url: string) {
  const u = url.trim().replace(/\/+$/, '');
  if (!u) return '';
  return /^https?:\/\//.test(u) ? u : `https://${u}`;
}

async function call<T>(baseUrl: string, path: string, init?: RequestInit): Promise<T> {
  const url = normalize(baseUrl);
  if (!url) throw new Error('VPS address not set');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`${url}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${vpsToken.get()}`, ...(init?.headers ?? {}) },
    });
    if (!res.ok) throw new Error(`VPS ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export const vps = {
  status: (baseUrl: string) => call<VpsStatus>(baseUrl, '/api/status'),
  fills: async (baseUrl: string) => (await call<{ fills: VpsFill[] }>(baseUrl, '/api/fills?limit=50')).fills ?? [],
  control: (baseUrl: string, action: 'start' | 'stop') => {
    flashLog.info(`[vps] control ${action}`);
    return call<VpsStatus>(baseUrl, '/api/control', { method: 'POST', body: JSON.stringify({ action }) });
  },
};

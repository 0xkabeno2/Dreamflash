import { createMMKV } from 'react-native-mmkv';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { ACCESSIBLE, getInternetCredentials, resetInternetCredentials, setInternetCredentials, STORAGE_TYPE } from 'react-native-keychain';

import { type FlashChainId } from '../core/chains';
import { API_PRESETS, fillTemplate, type ApiKind } from '../core/apiPresets';
import { setJupiterApi } from '../solana/kaminoFlash';

const storage = createMMKV({ id: 'dreamflash.apis' });
const keyName = (id: string) => `dreamflash.api.${id}`;
/** Keystore-encrypted, readable without a prompt while the phone is unlocked, never backed up. */
const KEY_OPTS = { storage: STORAGE_TYPE.AES_GCM_NO_AUTH, accessible: ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const writeKey = (id: string, value: string) => setInternetCredentials(keyName(id), 'dreamflash', value, KEY_OPTS);
const dropKey = (id: string) => resetInternetCredentials({ server: keyName(id) });
const readKey = async (id: string) => {
  const r = await getInternetCredentials(keyName(id));
  return r ? r.password : undefined;
};

/**
 * One API the user added in Settings → APIs. URLs may hold `{key}`; the key itself lives in
 * the phone's keychain only (never in this store, the APK or the repo).
 */
export type UserApi = {
  id: string;
  preset: string;
  name: string;
  kind: ApiKind;
  httpsUrl: string;
  wssUrl: string;
  chains: FlashChainId[];
  enabled: boolean;
  hasKey: boolean;
};

/** Keys loaded from the keychain into memory at start, so providers can be built synchronously. */
const keys = new Map<string, string>();

type ApiState = {
  apis: UserApi[];
  loaded: boolean;
  save: (api: UserApi, key?: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  toggle: (id: string, enabled: boolean) => void;
  hydrateKeys: () => Promise<void>;
};

export const useApiStore = create<ApiState>()(
  persist(
    (set, get) => ({
      apis: [],
      loaded: false,
      save: async (api, key) => {
        if (key !== undefined) {
          if (key) {
            await writeKey(api.id, key);
            keys.set(api.id, key);
          } else {
            await dropKey(api.id).catch(() => undefined);
            keys.delete(api.id);
          }
        }
        const next = { ...api, hasKey: keys.has(api.id) };
        const list = get().apis.filter(a => a.id !== api.id);
        set({ apis: [...list, next] });
        bumpVersion();
      },
      remove: async id => {
        await dropKey(id).catch(() => undefined);
        keys.delete(id);
        set({ apis: get().apis.filter(a => a.id !== id) });
        bumpVersion();
      },
      toggle: (id, enabled) => {
        set({ apis: get().apis.map(a => (a.id === id ? { ...a, enabled } : a)) });
        bumpVersion();
      },
      hydrateKeys: async () => {
        for (const a of get().apis) {
          if (!a.hasKey || keys.has(a.id)) continue;
          try {
            const value = await readKey(a.id);
            if (value) keys.set(a.id, value);
          } catch {
            // locked or missing: this API is skipped until the key is saved again
          }
        }
        set({ loaded: true });
        bumpVersion();
      },
    }),
    {
      name: 'dreamflash.apis',
      version: 1,
      storage: createJSONStorage(() => ({
        getItem: (k: string) => storage.getString(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => {
          storage.remove(k);
        },
      })),
      partialize: s => ({ apis: s.apis }),
    }
  )
);

let version = 0;
function bumpVersion() {
  version++;
}
/** Changes whenever an API is added, removed, toggled or its key loads (providers rebuild on it). */
export const apiVersion = () => version;

export type Endpoint = { id: string; preset: string; name: string; https: string; wss: string; headers?: Record<string, string> };

/** The user's enabled endpoints for a chain and kind, with keys filled in. RPCs first in the list order. */
export function userEndpoints(chainId: FlashChainId, kind: ApiKind = 'rpc'): Endpoint[] {
  const out: Endpoint[] = [];
  for (const a of useApiStore.getState().apis) {
    if (!a.enabled || a.kind !== kind || !a.chains.includes(chainId)) continue;
    const key = keys.get(a.id) ?? '';
    if (a.hasKey && !key) continue;
    const preset = API_PRESETS.find(p => p.id === a.preset);
    const https = fillTemplate(a.httpsUrl, key, chainId, preset);
    const wss = fillTemplate(a.wssUrl, key, chainId, preset);
    if (!https && !wss) continue;
    out.push({ id: a.id, preset: a.preset, name: a.name, https, wss, headers: preset?.header && key ? { [preset.header]: preset.headerPrefix ? `${preset.headerPrefix}${key}` : key } : undefined });
  }
  return out;
}

/** Loads saved keys and points Jupiter at the user's keyed endpoint when they added one. */
export async function applyUserApis() {
  if (!useApiStore.getState().loaded) await useApiStore.getState().hydrateKeys();
  const jup = userEndpoints(101, 'swap').find(e => e.preset === 'jupiter');
  setJupiterApi(jup?.https, jup?.headers);
}

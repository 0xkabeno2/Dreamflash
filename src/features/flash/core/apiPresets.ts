import { type FlashChainId } from './chains';

export type ApiKind = 'rpc' | 'swap';

/**
 * Named providers for Settings → APIs. `{key}` is replaced by the user's key and `{net}` by the
 * provider's network name for each chain. Presets with no template ask for the full URL (the
 * provider gives every account its own endpoint). Pure: no React Native imports.
 */
export type ApiPreset = {
  id: string;
  name: string;
  kind: ApiKind;
  https: string;
  wss: string;
  /** Provider network name per chain; a chain missing here is not offered. */
  nets: Partial<Record<FlashChainId, string>>;
  /** The user pastes full URLs instead of a key. */
  fullUrl?: boolean;
  /** Key goes in this header instead of the URL (swap APIs). */
  header?: string;
  headerPrefix?: string;
};

const ALL_EVM = { 8453: 'base', 42161: 'arbitrum', 56: 'bsc', 1: 'eth' } as const;

export const API_PRESETS: ApiPreset[] = [
  {
    id: 'alchemy',
    name: 'Alchemy',
    kind: 'rpc',
    https: 'https://{net}.g.alchemy.com/v2/{key}',
    wss: 'wss://{net}.g.alchemy.com/v2/{key}',
    nets: { 8453: 'base-mainnet', 42161: 'arb-mainnet', 56: 'bnb-mainnet', 1: 'eth-mainnet', 101: 'solana-mainnet' },
  },
  { id: 'quicknode', name: 'QuickNode', kind: 'rpc', https: '', wss: '', nets: { ...ALL_EVM, 101: 'solana' }, fullUrl: true },
  {
    id: 'infura',
    name: 'Infura',
    kind: 'rpc',
    https: 'https://{net}.infura.io/v3/{key}',
    wss: 'wss://{net}.infura.io/ws/v3/{key}',
    nets: { 8453: 'base-mainnet', 42161: 'arbitrum-mainnet', 56: 'bsc-mainnet', 1: 'mainnet' },
  },
  {
    id: 'ankr',
    name: 'Ankr',
    kind: 'rpc',
    https: 'https://rpc.ankr.com/{net}/{key}',
    wss: 'wss://rpc.ankr.com/{net}/ws/{key}',
    nets: { 8453: 'base', 42161: 'arbitrum', 56: 'bsc', 1: 'eth', 101: 'solana' },
  },
  {
    id: 'drpc',
    name: 'dRPC',
    kind: 'rpc',
    https: 'https://lb.drpc.org/ogrpc?network={net}&dkey={key}',
    wss: 'wss://lb.drpc.org/ogws?network={net}&dkey={key}',
    nets: { 8453: 'base', 42161: 'arbitrum', 56: 'bsc', 1: 'ethereum', 101: 'solana' },
  },
  { id: 'chainstack', name: 'Chainstack', kind: 'rpc', https: '', wss: '', nets: { ...ALL_EVM, 101: 'solana' }, fullUrl: true },
  { id: 'getblock', name: 'GetBlock', kind: 'rpc', https: '', wss: '', nets: { ...ALL_EVM, 101: 'solana' }, fullUrl: true },
  {
    id: 'nodereal',
    name: 'NodeReal (BNB)',
    kind: 'rpc',
    https: 'https://bsc-mainnet.nodereal.io/v1/{key}',
    wss: 'wss://bsc-mainnet.nodereal.io/ws/v1/{key}',
    nets: { 56: 'bsc' },
  },
  {
    id: 'helius',
    name: 'Helius (Solana)',
    kind: 'rpc',
    https: 'https://mainnet.helius-rpc.com/?api-key={key}',
    wss: 'wss://mainnet.helius-rpc.com/?api-key={key}',
    nets: { 101: 'solana' },
  },
  { id: 'jupiter', name: 'Jupiter', kind: 'swap', https: 'https://api.jup.ag/swap/v1', wss: '', nets: { 101: 'solana' }, header: 'x-api-key' },
  { id: '0x', name: '0x', kind: 'swap', https: 'https://api.0x.org', wss: '', nets: { ...ALL_EVM }, header: '0x-api-key' },
  { id: '1inch', name: '1inch', kind: 'swap', https: 'https://api.1inch.dev', wss: '', nets: { ...ALL_EVM }, header: 'Authorization', headerPrefix: 'Bearer ' },
  { id: 'custom', name: 'Custom API', kind: 'rpc', https: '', wss: '', nets: { ...ALL_EVM, 101: 'solana' }, fullUrl: true },
];

/** Fills `{key}` and `{net}`. Returns '' when the chain is not covered or the URL is not https/wss. */
export function fillTemplate(template: string, key: string, chainId: FlashChainId, preset?: ApiPreset): string {
  if (!template) return '';
  const net = preset?.nets[chainId];
  // a preset only serves the chains it lists (NodeReal is BNB only, Helius is Solana only)
  if (preset && !net) return '';
  if (template.includes('{net}') && !net) return '';
  const url = template.split('{key}').join(encodeURIComponent(key)).split('{net}').join(net ?? '');
  return /^(https|wss):\/\/[^\s]+$/i.test(url) ? url : '';
}

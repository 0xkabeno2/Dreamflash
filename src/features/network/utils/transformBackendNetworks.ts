import { type Chain } from 'viem';
import { mainnet } from 'viem/chains';

import { ALCHEMY_API_KEY } from 'react-native-dotenv';

import { RPC_PROXY_API_KEY } from '@/env';

import { type BackendNetwork } from '../types/backendNetworks';

// Dreamflash: route RPC through the user's own Alchemy key instead of Rainbow's proxy.
const ALCHEMY_SUBDOMAINS: Record<number, string> = {
  1: 'eth-mainnet',
  10: 'opt-mainnet',
  56: 'bnb-mainnet',
  137: 'polygon-mainnet',
  324: 'zksync-mainnet',
  8453: 'base-mainnet',
  42161: 'arb-mainnet',
  43114: 'avax-mainnet',
  59144: 'linea-mainnet',
  81457: 'blast-mainnet',
  534352: 'scroll-mainnet',
  7777777: 'zora-mainnet',
  11155111: 'eth-sepolia',
  84532: 'base-sepolia',
  421614: 'arb-sepolia',
};

const proxyBackendNetworkRpcEndpoint = (endpoint: string, chainId?: number) => {
  const sub = chainId !== undefined ? ALCHEMY_SUBDOMAINS[chainId] : undefined;
  if (sub && ALCHEMY_API_KEY) {
    return `https://${sub}.g.alchemy.com/v2/${ALCHEMY_API_KEY}`;
  }
  return `${endpoint}${RPC_PROXY_API_KEY}`;
};

export function transformBackendNetworkToChain(network: BackendNetwork): Chain {
  if (!network) {
    throw new Error('Invalid network data');
  }
  const defaultRpcUrl = proxyBackendNetworkRpcEndpoint(network.defaultRPC.url, parseInt(network.id, 10));

  return {
    id: parseInt(network.id, 10),
    name: network.label,
    testnet: network.testnet,
    nativeCurrency: {
      name: network.nativeAsset.name,
      symbol: network.nativeAsset.symbol,
      decimals: network.nativeAsset.decimals,
    },
    rpcUrls: {
      default: {
        http: [defaultRpcUrl],
      },
      public: {
        http: [defaultRpcUrl],
      },
    },
    blockExplorers: {
      default: {
        url: network.defaultExplorer.url,
        name: network.defaultExplorer.label,
      },
    },
    contracts: parseInt(network.id, 10) === mainnet.id ? mainnet.contracts : undefined,
  };
}

export function transformBackendNetworksToChains(networks?: BackendNetwork[]): Chain[] {
  if (!networks) {
    return [];
  }
  return networks.map(network => transformBackendNetworkToChain(network));
}

export function filterSupportedNetworks(networks: BackendNetwork[]): BackendNetwork[] {
  return networks.filter(network => !network.internal);
}

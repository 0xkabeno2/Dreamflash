/**
 * CI unit checks for Dreamflash's pure logic (no React Native): phrase normalisation for imported
 * seeds, the v0.3.1 borrow-settings migration, and the Settings → APIs URL templates.
 * Prints [Passed] units when every check holds.
 */
import { HDNode, isValidMnemonic } from '@ethersproject/hdnode';

import { API_PRESETS, fillTemplate } from './apiPresets';
import { ARB_PROBE_USD, borrowFor, DEFAULT_BORROW, migrateBorrow } from './borrowSettings';
import { normalizeFlashPhrase } from './phrase';

let failures = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
  if (!ok) failures++;
}

// 1) Imported phrase: phone keyboards capitalise the first word and add spaces / line breaks.
const phrase = HDNode.fromMnemonic('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about').mnemonic!.phrase;
const typed = `  ${phrase.charAt(0).toUpperCase()}${phrase.slice(1).replace(/ /g, '  ')}\n`;
check('typed phrase with capital first word is not valid as-is', !isValidMnemonic(typed));
check('normalised phrase is valid', isValidMnemonic(normalizeFlashPhrase(typed)));
check('normalised phrase equals the original', normalizeFlashPhrase(typed) === phrase);
check('normalised phrase derives the same account', HDNode.fromMnemonic(normalizeFlashPhrase(typed)).derivePath("m/44'/60'/0'/0/0").address === HDNode.fromMnemonic(phrase).derivePath("m/44'/60'/0'/0/0").address);

// 2) Borrow settings: old maxBorrowUsd becomes the one borrow amount; arbSize is dropped.
const migrated = migrateBorrow({ enabled: false, maxBorrowUsd: 25_000, arbSizeUsd: 5_000, minProfitUsd: 3 } as never, DEFAULT_BORROW[56]);
check('maxBorrowUsd migrates to borrowUsd', migrated.borrowUsd === 25_000);
check('legacy fields are gone', !('maxBorrowUsd' in migrated) && !('arbSizeUsd' in migrated));
check('other rules are kept', migrated.enabled === false && migrated.minProfitUsd === 3);
check('any borrow amount is kept (100000)', borrowFor({ 8453: { ...DEFAULT_BORROW[8453], borrowUsd: 100_000 } }, 8453).borrowUsd === 100_000);
check('defaults when nothing saved', borrowFor(undefined, 1).minProfitUsd === 20 && borrowFor(undefined, 101).borrowUsd > 0);
check('fixed probe sizes exist', ARB_PROBE_USD.length >= 2 && ARB_PROBE_USD.every(n => n > 0));

// 3) API templates.
const alchemy = API_PRESETS.find(p => p.id === 'alchemy')!;
check('alchemy base https', fillTemplate(alchemy.https, 'k3y', 8453, alchemy) === 'https://base-mainnet.g.alchemy.com/v2/k3y');
check('alchemy arbitrum wss', fillTemplate(alchemy.wss, 'k3y', 42161, alchemy) === 'wss://arb-mainnet.g.alchemy.com/v2/k3y');
const nodereal = API_PRESETS.find(p => p.id === 'nodereal')!;
check('nodereal skips chains it does not cover', fillTemplate(nodereal.https, 'k', 8453, nodereal) === '');
check('rejects non https/wss', fillTemplate('http://x/{key}', 'k', 8453) === '');
check('every preset is named', API_PRESETS.every(p => p.name.length > 0));
const names = API_PRESETS.map(p => p.name).join(',');
for (const n of ['Alchemy', 'QuickNode', 'Infura', 'Ankr', 'dRPC', 'Chainstack', 'GetBlock', 'NodeReal', 'Helius', 'Jupiter', '0x', '1inch']) check(`preset ${n}`, names.includes(n));

if (failures) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('[Passed] units');

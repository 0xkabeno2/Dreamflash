/** Lower-case, single spaces, no line breaks. Pure, covered by CI. */
export function normalizeFlashPhrase(phrase: string): string {
  return phrase.replace(/[\r\n\t]+/g, ' ').trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ');
}

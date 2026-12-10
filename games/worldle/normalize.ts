/**
 * Normalise a country name for lookup: lowercase, strip diacritics and
 * punctuation, "&" -> "and", "st"/"st." -> "saint", drop a leading "the".
 *
 * Used both by the data build script (to key aliases) and at runtime (to match
 * player input), so the two always agree.
 */
export function normalizeCountryName(input: string): string {
  let s = input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  s = s.replace(/^the /, '');
  s = s.replace(/(^| )st( |$)/g, '$1saint$2');
  return s.replace(/\s+/g, ' ').trim();
}

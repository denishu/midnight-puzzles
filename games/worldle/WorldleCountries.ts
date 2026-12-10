import * as fs from 'fs';
import * as path from 'path';
import { normalizeCountryName } from './normalize';
import { LatLng } from './geo';

/** One entry of data/geography/countries.json. */
export interface CountryRecord extends LatLng {
  name: string;
  /** Normalised alternate names (see normalizeCountryName). */
  aliases: string[];
  area: number;
  /** Can be the daily answer. */
  inAnswerPool: boolean;
  /** Has a silhouette in data/geography/shapes/. */
  hasShape: boolean;
}

export interface Country extends CountryRecord {
  /** Lowercase ISO 3166-1 alpha-2 code, e.g. 'fr'. */
  iso: string;
}

/** A name suggestion for autocomplete. */
export interface CountrySuggestion {
  iso: string;
  name: string;
}

/**
 * Country data for Worldle: lookup by ISO code, name resolution (name or any
 * alias, case/accent/punctuation-insensitive) and autocomplete suggestions.
 *
 * Every country is a valid guess; only `inAnswerPool` countries are answers.
 */
export class WorldleCountries {
  private byIso: Map<string, Country> = new Map();
  /** normalised name or alias -> iso */
  private index: Map<string, string> = new Map();
  /** Searchable keys, display name first per country. */
  private searchKeys: Array<{ key: string; iso: string; isName: boolean }> = [];
  private pool: string[] = [];
  private shapesDir = path.join(process.cwd(), 'data/geography/shapes');

  loadFromDisk(
    countriesPath = path.join(process.cwd(), 'data/geography/countries.json'),
    shapesDir = path.join(process.cwd(), 'data/geography/shapes'),
  ): void {
    const raw = JSON.parse(fs.readFileSync(countriesPath, 'utf-8')) as Record<string, CountryRecord>;
    this.shapesDir = shapesDir;
    this.loadFromRecords(raw);
  }

  /** Load from an object keyed by ISO code (tests / custom data). */
  loadFromRecords(records: Record<string, CountryRecord>): void {
    this.byIso.clear();
    this.index.clear();
    this.searchKeys = [];

    for (const [rawIso, rec] of Object.entries(records)) {
      const iso = rawIso.toLowerCase();
      this.byIso.set(iso, { ...rec, iso });
      const nameKey = normalizeCountryName(rec.name);
      this.index.set(nameKey, iso);
      this.searchKeys.push({ key: nameKey, iso, isName: true });
      for (const alias of rec.aliases) {
        const key = normalizeCountryName(alias);
        if (!this.index.has(key)) this.index.set(key, iso);
        this.searchKeys.push({ key, iso, isName: false });
      }
    }

    // Sorted so the daily shuffle is independent of JSON key order.
    this.pool = [...this.byIso.values()]
      .filter(c => c.inAnswerPool && c.hasShape)
      .map(c => c.iso)
      .sort();

    if (this.byIso.size === 0) throw new Error('Worldle: empty country list');
    if (this.pool.length === 0) throw new Error('Worldle: empty answer pool');
  }

  get size(): number {
    return this.byIso.size;
  }

  /** ISO codes that can be the daily answer, sorted. */
  get answerPool(): string[] {
    return [...this.pool];
  }

  get(iso: string): Country | undefined {
    return this.byIso.get(iso.toLowerCase());
  }

  /** Resolve player input (name or alias, any case/accents) to an ISO code. */
  resolve(input: string): string | null {
    const key = normalizeCountryName(input || '');
    if (!key) return null;
    return this.index.get(key) ?? null;
  }

  /**
   * Up to `limit` suggestions for a partial input, one entry per country, in
   * four tiers: display name starts with it, display name has a word starting
   * with it, then the same two for aliases. Alphabetical within each tier.
   * Empty input lists countries A–Z.
   */
  suggest(input: string, limit = 25): CountrySuggestion[] {
    const q = normalizeCountryName(input || '');
    const byName = (a: string, b: string) => this.byIso.get(a)!.name.localeCompare(this.byIso.get(b)!.name);
    if (!q) return [...this.byIso.keys()].sort(byName).slice(0, limit).map(iso => ({ iso, name: this.byIso.get(iso)!.name }));

    const tiers: string[][] = [[], [], [], []];
    const seen = new Set<string>();
    const tests = [
      (k: string) => k.startsWith(q),
      (k: string) => k.includes(' ' + q),
    ];
    for (const [t, isName] of [[0, true], [1, true], [0, false], [1, false]] as const) {
      const tier = tiers[(isName ? 0 : 2) + t]!;
      for (const { key, iso, isName: keyIsName } of this.searchKeys) {
        if (keyIsName !== isName || seen.has(iso)) continue;
        if (tests[t]!(key)) { tier.push(iso); seen.add(iso); }
      }
    }
    return tiers.flatMap(tier => tier.sort(byName))
      .slice(0, limit)
      .map(iso => ({ iso, name: this.byIso.get(iso)!.name }));
  }

  /** All countries as display names, for client-side autocomplete. */
  allNames(): CountrySuggestion[] {
    return [...this.byIso.values()]
      .map(c => ({ iso: c.iso, name: c.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Path to a country's silhouette file. Server-side only: the filename is the
   * ISO code, so never expose it to players.
   */
  shapePath(iso: string, ext: 'svg' | 'png'): string {
    return path.join(this.shapesDir, `${iso.toLowerCase()}.${ext}`);
  }
}

/** Flag emoji from an ISO-2 code, e.g. 'fr' -> 🇫🇷. */
export function flagEmoji(iso: string): string {
  return [...iso.toUpperCase()].map(ch => String.fromCodePoint(0x1f1e6 + ch.charCodeAt(0) - 65)).join('');
}

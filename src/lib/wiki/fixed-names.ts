import { vocabulary } from '@/lib/i18n/terms';
import type { TranslationMemory } from './translate';

/**
 * One Spanish name per place, bench and thing, for the translator.
 *
 * Every article is translated on its own, a batch at a time, and a model that
 * is not told what the last article said picks again. On 2026-12-29, 207 of
 * the 958 article titles that also stand alone in a heading or a table cell
 * had more than one Spanish name: "Forja negra" 54 times and "Fragua negra"
 * 15, five different staffs of fracturing.
 *
 * So each request carries the names its own strings mention. The biomes and
 * the crafting stations come from the vocabulary written down for the site's
 * labels (i18n/terms.ts), which a tile and the article it opens have to agree
 * on; a bulk run adds the titles of the articles already translated.
 */

/** English name → the Spanish one to use. */
export type NameList = ReadonlyMap<string, string>;

/** In the vocabulary, but ordinary words in a sentence, a label rather than a name, or the plural of another entry. */
const NOT_NAMES = new Set([
  'Console',
  'Crafting',
  'Hammer',
  'Meadows and Plains',
  'Mountains',
  'n/a',
  'Player crafting menu',
  'Rivers',
  'Smelting',
]);

type Name = {
  english: string;
  spanish: string;
  /** The name in a prompt's strings, in any case: a needless line in the list costs a few tokens. */
  mentioned: RegExp;
  /** The name used as one: "Forge", "Black forge", "the black forge", never the verb "forge". */
  used: RegExp;
  /** The Spanish name, singular or plural, with or without accents. */
  accepted: RegExp;
};

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** A whole word or phrase, also in the plural. `\b` would end a word at an accent. */
const whole = (source: string, flags: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}_])${source}(?:e?s)?(?![\\p{L}\\p{N}_])`, `u${flags}`);

const FIXED: readonly Name[] = vocabulary()
  .filter(({ kind, english }) => (kind === 'biome' || kind === 'station') && !NOT_NAMES.has(english))
  .map(({ english, spanish }) => ({
    english,
    spanish: spanish[0]!,
    mentioned: whole(escaped(english), 'gi'),
    used: whole(escaped(english), english.includes(' ') ? 'gi' : 'g'),
    accepted: whole(
      plain(spanish[0]!)
        .split(' ')
        .map((word) => escaped(word.replace(/s$/, '')))
        .join('(?:e?s)? '),
      'g',
    ),
  }))
  // "Black forge" before "Forge", which it contains.
  .sort((a, b) => b.english.length - a.english.length);

/** Stands where a longer name was, so a shorter one inside it is not found again. */
const TAKEN = '\u0000';

/**
 * The names a batch mentions, each with the Spanish to use for it. A name
 * from `known` counts only as it is written, since many titles are ordinary
 * words in lower case ("stone", "set"); the vocabulary's own names win.
 */
export function namesIn(batch: readonly string[], lang: string, known?: NameList): [english: string, spanish: string][] {
  if (lang !== 'es') return [];
  let text = batch.join('\n');
  const found: [string, string][] = [];
  const take = (english: string, spanish: string, pattern: RegExp): void => {
    const rest = text.replace(pattern, TAKEN);
    if (rest === text) return;
    text = rest;
    found.push([english, spanish]);
  };

  const fixed = new Set(FIXED.map((name) => name.english.toLowerCase()));
  const others = [...(known ?? [])]
    .filter(([english]) => !fixed.has(english.toLowerCase()) && text.includes(english))
    .map(([english, spanish]) => ({ english, spanish, mentioned: whole(escaped(english), 'g') }));
  // Longest first across both lists: "Forge bellows" is a title of its own.
  for (const { english, spanish, mentioned } of [...FIXED, ...others].sort((a, b) => b.english.length - a.english.length)) {
    take(english, spanish, mentioned);
  }
  return found;
}

/** Whether a translation leaves out the fixed name of a biome or a station its English uses. */
export function breaksFixedNames(english: string, translation: string): boolean {
  let spanish = plain(translation);
  let text = english;
  return FIXED.some(({ used, accepted }) => {
    const rest = text.replace(used, TAKEN);
    if (rest === text) return false;
    text = rest;
    // Taken out on both sides: "Forja negra" does not answer for "Forge".
    const left = spanish.replace(accepted, TAKEN);
    if (left === spanish) return true;
    spanish = left;
    return false;
  });
}

/** The strings of a memory whose translation does not use the fixed names. */
export function offListStrings(memory: TranslationMemory): Set<string> {
  return new Set([...memory].filter(([english, translation]) => breaksFixedNames(english, translation)).map(([s]) => s));
}

/**
 * A new translation without the English in brackets its older version did not
 * have. A string asked for again on its own reads as a first mention, and
 * would gloss a name in the middle of an article that already did.
 */
export function withoutNewGlosses(english: string, translation: string, old: string): string {
  return translation.replace(/ \(([^()]+)\)/g, (gloss, inside: string) => {
    const has = (text: string, part: string): boolean => text.toLowerCase().includes(part.toLowerCase());
    return has(english, inside) && !has(english, `(${inside})`) && !has(old, `(${inside})`) ? '' : gloss;
  });
}

/** A translated title as a name: without the English the translator leaves in brackets on a first mention. */
export function nameFromTitle(english: string, translated: string): string {
  const gloss = ` (${english})`;
  return translated.toLowerCase().endsWith(gloss.toLowerCase()) ? translated.slice(0, -gloss.length) : translated;
}

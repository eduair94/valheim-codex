import { describe, expect, it } from 'vitest';
import { breaksFixedNames, nameFromTitle, namesIn, offListStrings, withoutNewGlosses } from '@/lib/wiki/fixed-names';

describe('namesIn', () => {
  it('lists the biomes and stations a batch mentions, and only those', () => {
    expect(namesIn(['Found in the Mistlands.', 'Crafted at a workbench'], 'es')).toEqual([
      ['Mistlands', 'Tierras brumosas'],
      ['Workbench', 'Banco de trabajo'],
    ]);
    expect(namesIn(['Damage', '20'], 'es')).toEqual([]);
  });

  it('takes the longest name, not one inside it', () => {
    expect(namesIn(['Black forge level 2'], 'es')).toEqual([['Black forge', 'Forja negra']]);
    expect(namesIn(['Black forge level 2, or a Forge'], 'es')).toEqual([
      ['Black forge', 'Forja negra'],
      ['Forge', 'Forja'],
    ]);
    const known = new Map([['Forge bellows', 'Fuelles de forja']]);
    expect(namesIn(['Forge bellows'], 'es', known)).toEqual([['Forge bellows', 'Fuelles de forja']]);
  });

  it('adds the titles already translated, as they are written, under the vocabulary', () => {
    const known = new Map([
      ['Boar', 'Jabalí'],
      ['Stone', 'Piedra'],
      ['Black Forge', 'Fragua negra'],
      ['Staff (fire)', 'Bastón (fuego)'],
    ]);
    expect(namesIn(['Boars drop hide near stone at the Black Forge', 'Staff (fire)'], 'es', known)).toEqual([
      ['Staff (fire)', 'Bastón (fuego)'],
      ['Black forge', 'Forja negra'],
      ['Boar', 'Jabalí'],
    ]);
  });

  it('has nothing to say in another language, nor for ordinary words of the vocabulary', () => {
    expect(namesIn(['The Mistlands'], 'fr')).toEqual([]);
    expect(namesIn(['Crafting with a Hammer: n/a'], 'es')).toEqual([]);
  });
});

describe('breaksFixedNames', () => {
  it.each([
    ['The Mistlands', 'Las Tierras de la niebla (Mistlands)'],
    ['Mistlands', 'Mistlands'],
    ['Black forge', 'Fragua negra'],
    ['Black forge and Forge', 'Forja negra y fragua'],
    ['Smelter', 'Fundición'],
  ])('%s → %s breaks them', (english, spanish) => {
    expect(breaksFixedNames(english, spanish)).toBe(true);
  });

  it.each([
    ['The Mistlands', 'Las tierras brumosas (Mistlands)'],
    ['Black Forests', 'Bosques negros'],
    ['Blast furnaces', 'Altos hornos'],
    ['Mountain, one of the Mountains', 'Montaña, una de las montañas'],
    ['Black forge and Forge', 'Forja negra y forja'],
    ['Meadows', 'Pradera'],
    ['Deep North and Mountain', 'Norte Profundo y montanas'],
    ['You can forge a sword', 'Podés fabricar una espada'],
    ['Music_Mistlands', 'Music_Mistlands'],
    ['Wood', 'Madera'],
  ])('%s → %s keeps them', (english, spanish) => {
    expect(breaksFixedNames(english, spanish)).toBe(false);
  });

  it('picks those strings out of a memory', () => {
    const memory = new Map([
      ['Forge', 'Fragua'],
      ['Swamp', 'Pantano'],
    ]);
    expect(offListStrings(memory)).toEqual(new Set(['Forge']));
  });
});

describe('withoutNewGlosses', () => {
  it('drops the English in brackets the older translation did not have', () => {
    const english = 'In the Mistlands (level 2)';
    const again = 'En las Tierras brumosas (Mistlands) (level 2) (nota)';
    expect(withoutNewGlosses(english, again, 'En las Mistlands')).toBe('En las Tierras brumosas (level 2) (nota)');
    expect(withoutNewGlosses(english, again, 'En la Niebla (Mistlands)')).toBe(again);
    // Not a gloss, whatever its capitals: the English has it in brackets too.
    expect(withoutNewGlosses('Forge (Total)', 'Forja (total)', 'Fragua (Total)')).toBe('Forja (total)');
  });
});

describe('nameFromTitle', () => {
  it('drops the English kept in brackets, and nothing else', () => {
    expect(nameFromTitle('Boar', 'Jabalí (Boar)')).toBe('Jabalí');
    expect(nameFromTitle('Staff (fire)', 'Bastón (fuego)')).toBe('Bastón (fuego)');
  });
});

import { isActivable } from '../src/schema/contract.js';
import { SCHEMA_VERSION } from '../src/schema/definitions.js';

export const zero = { effect: 0, resistance: 0, agility: 0, range: 0, intelligence: 0, utility: 0 };

export const brief = {
  silhouette: 'A shape.',
  detail: 'Its detail.',
  distinctiveFeatures: ['one feature'],
  paletteDirection: 'Greens.',
  spriteScale: 'One cell.',
  requiredVariants: [],
};

export const layer = (itemType, stats = {}) => ({
  itemType,
  activable: isActivable(itemType),
  stats: { ...zero, ...stats },
});

export const common = (id, extra = {}) => ({
  id,
  name: id.split('.')[1],
  description: `The ${id}.`,
  role: 'A role.',
  ...extra,
});

/** The smallest functional foundation: a world, its items, one character, one map, one quest and one action. */
export const minimalDefinitions = () => [
  common('region.home', { layer: 'physical' }),
  common('biome.meadow', {
    region: 'region.home',
    ambience: 'Calm.',
    paletteDirection: 'Greens.',
    palette: { base: ['#44aa44'], shadow: ['#226622'], highlight: ['#88dd88'], outline: ['#112211'] },
  }),
  common('skin.walker', { artBrief: brief, objectLayer: layer('skin', { effect: 1 }) }),
  common('skin.shards', { artBrief: brief, objectLayer: layer('skin', { effect: 1 }) }),
  common('projectile.bolt', { artBrief: brief, objectLayer: layer('skill', { range: 5 }) }),
  common('ability.shot', { logicEventId: 'projectile', summons: 'projectile.bolt' }),
  common('weapon.gun', {
    artBrief: brief,
    abilities: ['ability.shot'],
    objectLayer: layer('weapon', { effect: 5 }),
  }),
  common('currency.coin', { artBrief: brief, objectLayer: layer('coin') }),
  common('character.walker', {
    locations: ['biome.meadow'],
    archetype: 'archetype',
    voice: 'Plain.',
    loadout: ['skin.walker', 'weapon.gun'],
    carries: ['currency.coin'],
    entity: {
      type: 'bot',
      behavior: 'provider',
      level: 2,
      drops: [{ item: 'currency.coin', chance: 0.5, quantity: 2 }],
    },
    greeting: [{ text: 'Hello.', mood: 'happy' }],
  }),
  common('floor.grass', { locations: ['biome.meadow'], artBrief: brief, objectLayer: layer('floor') }),
  common('tree.oak', {
    locations: ['biome.meadow'],
    artBrief: brief,
    harvest: { depleted: 'tree.oak-stump', yields: 'resource.log' },
    objectLayer: layer('resource'),
  }),
  common('tree.oak-stump', { locations: ['biome.meadow'], artBrief: brief, objectLayer: layer('resource') }),
  common('resource.log', { artBrief: brief, objectLayer: layer('resource') }),
  common('ability.dose', { logicEventId: 'zero-waste-auto-consume-heal' }),
  common('consumable.salve', {
    artBrief: brief,
    abilities: ['ability.dose'],
    loot: 'consume-on-pickup-heal',
    objectLayer: layer('consumable', { resistance: 10 }),
  }),
  common('map.glade', {
    biome: 'biome.meadow',
    composition: [
      { entity: 'floor.grass', count: 1 },
      { entity: 'tree.oak', count: 3 },
      { entity: 'character.walker', count: 1 },
    ],
  }),
  common('quest.logs', {
    provider: 'character.walker',
    steps: [
      {
        id: 'cut',
        description: 'Cut logs.',
        objectives: [{ type: 'collect', target: 'resource.log', quantity: 2 }],
      },
      {
        id: 'report',
        description: 'Report back.',
        objectives: [{ type: 'talk', target: 'character.walker', quantity: 1 }],
      },
    ],
    rewards: [{ item: 'currency.coin', quantity: 3 }],
    talk: [{ text: 'Thanks.' }],
  }),
  common('action.walker-post', {
    provider: 'character.walker',
    shop: [{ item: 'weapon.gun', price: 'currency.coin', quantity: 4 }],
    recipes: [
      {
        outputs: [{ item: 'weapon.gun', quantity: 1 }],
        ingredients: [{ item: 'resource.log', quantity: 2 }],
        timeMs: 1000,
      },
    ],
    buyback: ['resource.log'],
    burn: ['weapon.gun'],
    market: { market: 'market.bazaar', selection: 'items', items: ['resource.log'], listingModes: ['fixed', 'auction'] },
  }),
  common('market.bazaar', {
    scope: 'universe',
    modes: ['fixed', 'auction'],
    fees: { listing: 2, sale: 1 },
    limits: { priceMin: 5 },
  }),
  common('economy.standard', {
    fees: { craft: 1 },
    items: [
      { item: 'resource.log', buyback: true, buybackPayout: 1, market: true },
      {
        item: 'weapon.gun',
        burn: true,
        burnCoinFee: 2,
        portalFee: 0,
        salvage: [{ item: 'resource.log', quantity: 1 }],
      },
    ],
  }),
];

export const minimalManifest = () => ({
  schemaVersion: SCHEMA_VERSION,
  baseline: {
    fragmentation: 'skin.shards',
    economy: 'economy.standard',
    entities: {
      player: 'character.walker',
      floor: 'floor.grass',
      resource: 'tree.oak',
      skill: 'projectile.bolt',
      loot: 'consumable.salve',
    },
  },
});

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  ContentError,
  createRegistry,
  definitionsOfKind,
  extendRegistry,
  foundationFindings,
  readFoundation,
} from '../src/foundation.js';
import { CONTRACT } from '../src/schema/contract.js';
import { CATEGORIES, ENTITY_KINDS, KINDS, isLabeled, kindOf, slugOf } from '../src/schema/definitions.js';
import { forbiddenKeyPaths, validateDefinitions } from '../src/validation/definitions.js';
import { brief, common, layer, minimalDefinitions, minimalManifest } from './fixtures.js';

const findingsOf = (definitions) => validateDefinitions(definitions).map(({ id, message }) => `${id}: ${message}`);

describe('the foundation', () => {
  const registry = createRegistry();
  const all = [...registry.definitions.values()];
  const composed = new Set(
    definitionsOfKind(registry, 'map').flatMap(({ composition }) => composition.map(({ entity }) => entity)),
  );

  it('validates with no finding', () => {
    expect(foundationFindings(readFoundation())).toEqual([]);
  });

  it('names only item types of the runtime contract', () => {
    for (const [kind, { itemTypes = [] }] of Object.entries(KINDS))
      for (const itemType of itemTypes) expect(CONTRACT.itemTypes, kind).toContain(itemType);
  });

  it('defines every kind, with exactly one quest and one action', () => {
    for (const kind of Object.keys(KINDS)) expect(definitionsOfKind(registry, kind).length, kind).toBeGreaterThan(0);
    expect(definitionsOfKind(registry, 'quest')).toHaveLength(1);
    expect(definitionsOfKind(registry, 'action')).toHaveLength(1);
    expect(CATEGORIES).toEqual([
      'universe',
      'factions',
      'environment',
      'items',
      'characters',
      'abilities',
      'maps',
      'quests',
      'actions',
      'economy',
    ]);
  });

  it('is functionally complete: every character spawns, every NPC stands on a map, every map is playable', () => {
    for (const character of definitionsOfKind(registry, 'character')) {
      expect(character.entity, character.id).toBeTruthy();
      if (character.entity.type === 'bot') {
        expect(character.entity.behavior, character.id).toBeTruthy();
        expect(composed.has(character.id), `${character.id} stands on no map`).toBe(true);
      }
    }
    for (const map of definitionsOfKind(registry, 'map')) {
      const kinds = map.composition.map(({ entity }) => kindOf(entity));
      expect(kinds, map.id).toContain('floor');
      expect(kinds, map.id).toContain('portal');
      expect(kinds, map.id).toContain('character');
    }
    for (const quest of definitionsOfKind(registry, 'quest')) {
      const talkers = quest.steps.flatMap(({ objectives }) =>
        objectives.filter(({ type }) => type === 'talk').map(({ target }) => target),
      );
      for (const character of [quest.provider, ...talkers]) {
        expect(composed.has(character), character).toBe(true);
        expect(definitionsOfKind(registry, 'action').some(({ provider }) => provider === character)).toBe(true);
      }
    }
  });

  it('composes more than one entity of a definition where the world holds many, and not every definition', () => {
    const counts = definitionsOfKind(registry, 'map').flatMap(({ composition }) =>
      composition.map(({ count }) => count),
    );
    expect(Math.max(...counts)).toBeGreaterThan(1);
    const depleted = all.filter(({ harvest }) => harvest).map(({ harvest }) => harvest.depleted);
    for (const id of depleted) expect(composed.has(id), id).toBe(false);
    for (const id of composed) expect(ENTITY_KINDS, id).toContain(kindOf(id));
  });

  it('holds no faction the lore does not name', () => {
    expect(
      definitionsOfKind(registry, 'faction')
        .map(({ id }) => slugOf(id))
        .sort(),
    ).toEqual([
      'aether-council',
      'atlas-confederation',
      'harmony-enclaves',
      'iron-legion',
      'nova-republic',
      'singularity-directive',
      'transcendent-conclave',
      'void-nomads',
      'zenith-empire',
    ]);
  });

  it('places every biome in a region and connects every region into one topology', () => {
    const regions = definitionsOfKind(registry, 'region');
    const edges = regions.flatMap(({ id, connectsTo = [] }) => connectsTo.map((target) => [id, target]));
    const reached = new Set([regions[0].id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [a, b] of edges)
        if (reached.has(a) !== reached.has(b)) {
          reached.add(a).add(b);
          grew = true;
        }
    }
    expect(reached.size).toBe(regions.length);
    for (const biome of definitionsOfKind(registry, 'biome')) expect(registry.definitions.has(biome.region)).toBe(true);
  });

  it('gives every drawable definition an art brief and carries no render or spatial data', () => {
    for (const definition of all) {
      expect(forbiddenKeyPaths(definition), definition.id).toEqual([]);
      if (KINDS[kindOf(definition.id)].fields.artBrief) expect(definition.artBrief, definition.id).toBeTruthy();
    }
  });

  it('labels every Object Layer item by the slug of its definition, once', () => {
    const labeled = all.filter(({ id }) => isLabeled(id));
    expect(registry.byItemId.size).toBe(labeled.length);
    for (const definition of labeled) {
      expect(registry.byItemId.get(slugOf(definition.id))).toBe(definition);
      expect(definition.objectLayer).not.toHaveProperty('itemId');
    }
  });
});

describe('definition validation', () => {
  it('accepts the minimal foundation', () => {
    expect(findingsOf(minimalDefinitions())).toEqual([]);
    expect(createRegistry({ manifest: minimalManifest(), definitions: minimalDefinitions() }).byItemId.size).toBe(10);
  });

  it('checks an economy: its bounds, its items once each, salvage only with a burn, never the currency', () => {
    const economy = (fields) => common('economy.frontier', fields);
    const findings = findingsOf([
      ...minimalDefinitions(),
      economy({
        currency: { maxBalance: 10 },
        fees: { portal: -1 },
        items: [
          { item: 'resource.log', buyback: true, buybackPayout: 2 },
          { item: 'resource.log', trade: false },
          { item: 'weapon.gun', burn: false, salvage: [{ item: 'resource.log', quantity: 1 }] },
          { item: 'currency.coin', trade: false },
        ],
      }),
    ]);
    expect(findings).toContain('economy.frontier: fees.portal must be an integer from 0 to 1000000');
    expect(findings).toContain('economy.frontier: items repeat an item');
    expect(findings).toContain('economy.frontier: weapon.gun salvages without a burn');
    expect(findings).toContain('economy.frontier: currency.maxBalance is below a spawn wallet');
    expect(findings).toContain(
      `economy.frontier: items[3].item must name a ${KINDS.economy.fields.items.of.fields.item.kinds.join(' | ')}, not currency.coin`,
    );
  });

  it('checks a market terminal: a market profile, modes it supports, each once, items only for the selection items', () => {
    const definitions = minimalDefinitions();
    const post = definitions.find(({ id }) => id === 'action.walker-post');
    const others = definitions.filter((definition) => definition !== post && definition.id !== 'market.bazaar');
    const fixedOnly = common('market.bazaar', { scope: 'instance', modes: ['fixed'] });
    const findings = findingsOf([
      ...others,
      fixedOnly,
      {
        ...post,
        market: { market: 'market.bazaar', selection: 'policy', items: ['resource.log'], listingModes: ['auction', 'auction'] },
      },
    ]);
    expect(findings).toContain('action.walker-post: market.listingModes must name each mode once');
    expect(findings).toContain('action.walker-post: market.listingModes: market.bazaar supports no auction, auction');
    expect(findings).toContain('action.walker-post: market.items apply only to the selection items');
    const unknown = findingsOf([
      ...others,
      fixedOnly,
      { ...post, market: { market: 'market.nowhere', selection: 'items', listingModes: ['barter'] } },
    ]);
    expect(unknown.some((finding) => finding.startsWith('action.walker-post: market.market'))).toBe(true);
    expect(unknown.some((finding) => finding.startsWith('action.walker-post: market.listingModes[0]'))).toBe(true);
  });

  it('checks a market profile: each mode and duration once, a price range, a sale fee within the lowest price', () => {
    const definitions = minimalDefinitions().filter(({ id }) => id !== 'market.bazaar');
    const findings = findingsOf([
      ...definitions,
      common('market.bazaar', {
        scope: 'universe',
        modes: ['fixed', 'fixed'],
        hours: [1, 2],
        fees: { sale: 10 },
        limits: { priceMin: 50, priceMax: 20 },
      }),
    ]);
    expect(findings).toContain('market.bazaar: modes must name each value once');
    expect(findings.some((finding) => finding.startsWith('market.bazaar: hours[1]'))).toBe(true);
    expect(findings).toContain('market.bazaar: limits.priceMin is above limits.priceMax');
    const fee = findingsOf([...definitions, common('market.bazaar', { scope: 'universe', modes: ['fixed'], fees: { sale: 10 } })]);
    expect(fee).toContain('market.bazaar: fees.sale is above limits.priceMin');
  });

  it('detects duplicate ids, item labels and names', () => {
    const definitions = minimalDefinitions();
    const findings = findingsOf([
      ...definitions,
      { ...definitions[2] },
      common('skin.runner', { name: 'walker', artBrief: brief, objectLayer: layer('skin', { effect: 1 }) }),
      common('resource.coin', { artBrief: brief, objectLayer: layer('resource') }),
    ]);
    expect(findings).toContain('skin.walker: id is already used by skin.walker');
    expect(findings).toContain('skin.runner: name is already used by skin.walker');
    expect(findings).toContain('resource.coin: item label is already used by currency.coin');
  });

  it('checks references resolve to a definition of an allowed kind', () => {
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('floor.sand', { locations: ['region.home'], artBrief: brief, objectLayer: layer('floor') }),
      common('character.ghost', {
        archetype: 'archetype',
        voice: 'None.',
        loadout: ['skin.missing'],
        entity: { type: 'bot', behavior: 'passive' },
      }),
      common('map.nowhere', { biome: 'region.home', composition: [{ entity: 'resource.log', count: 1 }] }),
    ]);
    expect(findings).toContain('floor.sand: locations must name at least one biome');
    expect(findings).toContain('character.ghost: loadout names unknown definition skin.missing');
    expect(findings).toContain('map.nowhere: biome must name a biome, not region.home');
    expect(findings).toContain(
      'map.nowhere: resource.log stands in the world only as a node: give it a harvest with its depleted state and yield',
    );
  });

  it('keeps a character to one skin, one item per type, and what its entity type holds', () => {
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('armor.vest', { artBrief: brief, objectLayer: layer('breastplate', { resistance: 5 }) }),
      common('character.twin', {
        archetype: 'archetype',
        voice: 'Two.',
        loadout: ['skin.walker', 'skin.shards'],
        entity: { type: 'player' },
      }),
      common('character.guard', {
        archetype: 'archetype',
        voice: 'Stern.',
        loadout: ['skin.shards', 'armor.vest'],
        entity: { type: 'bot' },
      }),
      common('character.clerk', {
        archetype: 'archetype',
        voice: 'Dry.',
        loadout: ['skin.shards'],
        entity: { type: 'player', behavior: 'passive' },
      }),
      common('character.idle', { archetype: 'archetype', voice: 'Quiet.', loadout: ['skin.shards'] }),
    ]);
    expect(findings).toContain('character.twin: loadout must name exactly one skin');
    expect(findings).toContain('character.twin: loadout names two items of one type');
    expect(findings).toContain('character.guard: entity.type bot cannot hold every item of the loadout');
    expect(findings).toContain('character.guard: entity.behavior is required for a bot');
    expect(findings).toContain('character.clerk: entity.behavior applies to a bot only');
    expect(findings).toContain('character.idle: entity is required');
  });

  it('spawns a player with no more stacks than its level-1 bag opens; the wallet takes none', () => {
    const { base } = CONTRACT.inventoryCapacity;
    const ores = Array.from({ length: base }, (_, i) =>
      common(`resource.ore-${i}`, { artBrief: brief, objectLayer: layer('resource') }),
    );
    const player = (id, carries) =>
      common(id, {
        archetype: 'archetype',
        voice: 'Plain.',
        loadout: ['skin.walker'],
        carries,
        entity: { type: 'player' },
      });
    const findings = findingsOf([
      ...minimalDefinitions(),
      ...ores,
      player(
        'character.packed',
        ores.map(({ id }) => id),
      ),
      player('character.light', [...ores.slice(1).map(({ id }) => id), 'currency.coin']),
    ]);
    expect(findings).toContain(
      `character.packed: a player spawns with ${base + 1} stacks; its level-1 bag opens ${base}`,
    );
    expect(findings.some((finding) => finding.startsWith('character.light:'))).toBe(false);
  });

  it('allows only executable handlers and the summon each one spawns', () => {
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('ability.coin-shot', { logicEventId: 'coin_drop_or_transaction', summons: 'projectile.bolt' }),
      common('ability.echo', { logicEventId: 'doppelganger', summons: 'projectile.bolt' }),
      common('ability.hack', { logicEventId: 'rewrite_reality' }),
      common('ability.bolt-dose', { logicEventId: 'zero-waste-auto-consume-heal', summons: 'projectile.bolt' }),
      common('ability.weapon-dose', { logicEventId: 'zero-waste-auto-consume-heal' }),
      common('weapon.dosed', {
        artBrief: brief,
        abilities: ['ability.weapon-dose'],
        objectLayer: layer('weapon', { effect: 5 }),
      }),
    ]);
    expect(findings).toContain(
      'ability.coin-shot: coin_drop_or_transaction summons a coin; projectile.bolt is a skill',
    );
    expect(findings).toContain(
      'ability.bolt-dose: zero-waste-auto-consume-heal summons the item that carries it; remove summons',
    );
    expect(findings).toContain(
      'weapon.dosed: ability.weapon-dose summons the item that carries it, which must be a consumable',
    );
    expect(findings.some((finding) => finding.startsWith('ability.weapon-dose:'))).toBe(false);
    expect(findings).toContain("ability.echo: doppelganger summons the caster's skin; remove summons");
    expect(findings.some((finding) => finding.startsWith('ability.hack: logicEventId must be one of'))).toBe(true);
  });

  it('refuses render data, spatial data, unknown fields and stats outside their type bounds', () => {
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('prop.lamp', {
        locations: ['biome.meadow'],
        initCellX: 4,
        glow: true,
        artBrief: { ...brief, frames: [] },
        objectLayer: { ...layer('static', { effect: 3 }), render: { cid: 'x' } },
      }),
    ]);
    expect(findings).toContain('prop.lamp: unknown field(s): initCellX, glow');
    expect(findings).toContain('prop.lamp: initCellX is spatial or render data');
    expect(findings).toContain('prop.lamp: artBrief.frames is spatial or render data');
    expect(findings).toContain('prop.lamp: objectLayer.render is spatial or render data');
    expect(findings).toContain('prop.lamp: objectLayer.stats.effect 3 is outside static bounds [0, 0]');
  });

  it('reads a biome palette as #rrggbb colors by role', () => {
    const definitions = minimalDefinitions();
    definitions.find(({ id }) => id === 'biome.meadow').palette = { base: ['#44AA44', 'green'], shadow: [] };
    const findings = findingsOf(definitions);
    expect(findings).toContain('biome.meadow: palette.base[0] must be a #rrggbb color');
    expect(findings).toContain('biome.meadow: palette.base[1] must be a #rrggbb color');
    expect(findings).toContain('biome.meadow: palette.shadow must not be empty');
    expect(findings).toContain('biome.meadow: palette.highlight is required');
  });

  it('keeps a harvest cycle between resource states', () => {
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('rock.boulder', {
        locations: ['biome.meadow'],
        artBrief: brief,
        harvest: { depleted: 'tree.oak', yields: 'resource.log' },
        objectLayer: layer('obstacle'),
      }),
    ]);
    expect(findings).toContain(
      'rock.boulder: a harvestable definition materializes as a resource, or is an obstacle with behavior destructible',
    );
    expect(findings).toContain(
      'rock.boulder: harvest.depleted must materialize as an obstacle, as the definition it depletes',
    );
    expect(findings).toContain('rock.boulder: harvest.depleted must not be harvestable itself');
  });

  it('places a resource node and a destructible obstacle, each with its depleted state and yield', () => {
    const resource = (id, harvest) =>
      common(id, {
        locations: ['biome.meadow'],
        artBrief: brief,
        objectLayer: layer('resource'),
        ...(harvest && { harvest }),
      });
    const findings = findingsOf([
      ...minimalDefinitions(),
      resource('resource.sap-vial', { depleted: 'resource.sap-vial-empty', yields: 'resource.sap-vial' }),
      resource('resource.sap-vial-empty'),
      common('rock.cairn', {
        locations: ['biome.meadow'],
        artBrief: brief,
        behavior: 'destructible',
        harvest: { depleted: 'rock.cairn-rubble', yields: 'resource.log' },
        objectLayer: layer('obstacle'),
      }),
      common('rock.cairn-rubble', { locations: ['biome.meadow'], artBrief: brief, objectLayer: layer('obstacle') }),
      common('rock.roof-slab', {
        locations: ['biome.meadow'],
        artBrief: brief,
        behavior: 'overhead-occlusion',
        objectLayer: layer('obstacle'),
      }),
      common('map.glade', {
        biome: 'biome.meadow',
        composition: [
          { entity: 'resource.sap-vial', count: 3 },
          { entity: 'rock.cairn', count: 2 },
          { entity: 'resource.sap-vial-empty', count: 1 },
        ],
      }),
    ]);
    expect(findings.filter((finding) => /sap-vial|cairn/.test(finding))).toEqual([
      'map.glade: resource.sap-vial-empty stands in the world only as a node: give it a harvest with its depleted state and yield',
    ]);
    expect(findings).toContain(
      'rock.roof-slab: behavior overhead-occlusion does not run on an obstacle: it takes destructible',
    );
  });

  it('composes a map of entities its biome holds, each once', () => {
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('biome.dunes', {
        region: 'region.home',
        ambience: 'Dry.',
        paletteDirection: 'Sand.',
        palette: { base: ['#ddcc88'], shadow: ['#998844'], highlight: ['#ffeebb'], outline: ['#332211'] },
      }),
      common('map.dunes', {
        biome: 'biome.dunes',
        composition: [
          { entity: 'tree.oak', count: 2 },
          { entity: 'tree.oak', count: 1 },
        ],
      }),
    ]);
    expect(findings).toContain('map.dunes: composition repeats an entity');
    expect(findings).toContain('map.dunes: tree.oak is not located in biome.dunes or region.home');
  });

  it('targets quest objectives by type and has a talk objective answered', () => {
    const definitions = minimalDefinitions();
    const quest = definitions.find(({ id }) => id === 'quest.logs');
    quest.steps[0].objectives.push({ type: 'kill', target: 'resource.log', quantity: 1 });
    quest.steps[1].objectives.push({ type: 'collect', target: 'character.walker', quantity: 1 });
    quest.prerequisites = ['quest.logs'];
    delete quest.talk;
    const findings = findingsOf(definitions);
    expect(findings).toContain('quest.logs: kill targets a character, not resource.log');
    expect(findings).toContain('quest.logs: collect targets an item, not character.walker');
    expect(findings).toContain('quest.logs: talk is required when an objective is to talk');
    expect(findings).toContain('quest.logs: a quest cannot require or unlock itself');
  });

  it('kills only a bot', () => {
    const definitions = minimalDefinitions();
    definitions.find(({ id }) => id === 'character.walker').entity = { type: 'player' };
    definitions
      .find(({ id }) => id === 'quest.logs')
      .steps[0].objectives.push({ type: 'kill', target: 'character.walker', quantity: 1 });
    expect(findingsOf(definitions)).toContain('quest.logs: kill targets a bot; character.walker spawns as a player');
  });

  it('gates a quest by its prerequisites: an unlock is a prerequisite and no prerequisite loops back', () => {
    const quest = (id, extra) =>
      common(id, {
        provider: 'character.walker',
        steps: [{ id: 'a', description: 'A.', objectives: [{ type: 'collect', target: 'resource.log', quantity: 1 }] }],
        ...extra,
      });
    const graph = (quests) =>
      findingsOf([...minimalDefinitions(), ...quests]).filter((finding) => /^quest\.(one|two|three)/.test(finding));
    expect(
      graph([
        quest('quest.one', { unlocks: ['quest.two', 'quest.three'] }),
        quest('quest.two', { prerequisites: ['quest.one'] }),
        quest('quest.three', { prerequisites: ['quest.one'] }),
      ]),
    ).toEqual([]);
    expect(
      graph([
        quest('quest.one', { unlocks: ['quest.two'] }),
        quest('quest.two'),
        quest('quest.three', { prerequisites: ['quest.one'] }),
      ]),
    ).toEqual([
      'quest.one: unlocks quest.two, which does not name it in prerequisites',
      'quest.three: requires quest.one, which does not name it in unlocks',
    ]);
    expect(
      graph([
        quest('quest.one', { prerequisites: ['quest.two'], unlocks: ['quest.two'] }),
        quest('quest.two', { prerequisites: ['quest.one'], unlocks: ['quest.one'] }),
      ]),
    ).toEqual([
      'quest.one: its prerequisites loop back to it: no player can start it',
      'quest.two: its prerequisites loop back to it: no player can start it',
    ]);
  });

  it('stands every quest provider and talk target behind an action of the same set', () => {
    const findings = findingsOf(minimalDefinitions().filter(({ id }) => id !== 'action.walker-post'));
    expect(findings).toEqual(['quest.logs: character.walker needs an action to offer or complete this quest']);
  });

  it('refuses a baseline entity a runtime entity type cannot hold', () => {
    const manifest = minimalManifest();
    manifest.baseline.entities.bot = 'character.guard';
    manifest.baseline.entities.coin = 'floor.grass';
    const definitions = [
      ...minimalDefinitions(),
      common('armor.vest', { artBrief: brief, objectLayer: layer('breastplate', { resistance: 5 }) }),
      common('character.guard', {
        archetype: 'archetype',
        voice: 'Stern.',
        loadout: ['skin.walker', 'armor.vest'],
        entity: { type: 'player' },
      }),
    ];
    const findings = foundationFindings({ manifest, definitions }).map(({ message }) => message);
    expect(findings).toEqual([
      'baseline.entities.bot: character.guard carries an item type a bot cannot hold',
      'baseline.entities.coin: floor.grass carries an item type a coin cannot hold',
    ]);
  });

  it('sets activable from the item type: an entity wears a skin, a breastplate and a weapon, nothing else', () => {
    const item = (id, itemType, activable, stats = {}) =>
      common(id, { artBrief: brief, objectLayer: { ...layer(itemType, stats), activable } });
    const findings = findingsOf([
      ...minimalDefinitions(),
      item('armor.plate', 'breastplate', false, { resistance: 5 }),
      item('resource.ore', 'resource', true),
      item('projectile.spark', 'skill', true, { range: 5 }),
      item('armor.vest', 'breastplate', true, { resistance: 5 }),
    ]);
    expect(findings).toContain('armor.plate: objectLayer.activable must be true: an entity wears a breastplate');
    expect(findings).toContain('resource.ore: objectLayer.activable must be false: an entity never wears a resource');
    expect(findings).toContain('projectile.spark: objectLayer.activable must be false: an entity never wears a skill');
    expect(findings.some((finding) => finding.startsWith('armor.vest'))).toBe(false);
  });

  it('runs a manual skill only from an item an entity wears', () => {
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('tool.zapper', { artBrief: brief, abilities: ['ability.shot'], objectLayer: layer('resource') }),
    ]);
    expect(findings).toContain(
      'tool.zapper: ability.shot is a manual skill: it runs only from an item an entity wears, never from a resource',
    );
  });

  it('drops, carries, rewards, collects and trades only an item a player holds', () => {
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('vegetation.knot', { locations: ['biome.meadow'], artBrief: brief, objectLayer: layer('obstacle') }),
      common('consumable.gel', { artBrief: brief, objectLayer: layer('consumable', { resistance: 10 }) }),
      common('character.brute', {
        locations: ['biome.meadow'],
        archetype: 'archetype',
        voice: 'Loud.',
        loadout: ['skin.shards', 'weapon.gun'],
        carries: ['vegetation.knot'],
        entity: {
          type: 'bot',
          behavior: 'hostile',
          drops: [
            { item: 'vegetation.knot', chance: 0.5 },
            { item: 'consumable.gel', chance: 0.5 },
          ],
        },
      }),
      common('quest.knots', {
        provider: 'character.walker',
        steps: [{ id: 'gather', objectives: [{ type: 'collect', target: 'vegetation.knot', quantity: 1 }] }],
        rewards: [{ item: 'projectile.bolt', quantity: 1 }],
      }),
      common('action.knot-shop', {
        provider: 'character.walker',
        shop: [{ item: 'vegetation.knot', price: 'currency.coin', quantity: 1 }],
      }),
    ]);
    const held = 'a player holds only skin, breastplate, weapon, resource, consumable, coin';
    const stacks = 'a player holds only skin, breastplate, weapon, resource, consumable';
    expect(findings).toContain(`character.brute: entity.drops[0].item names vegetation.knot, an obstacle: ${held}`);
    expect(findings).toContain(`character.brute: carries names vegetation.knot, an obstacle: ${held}`);
    expect(findings).toContain(`quest.knots: collect names vegetation.knot, an obstacle: ${stacks}`);
    expect(findings).toContain(`quest.knots: rewards[0].item names projectile.bolt, a skill: ${held}`);
    expect(findings).toContain(`action.knot-shop: shop[0].item names vegetation.knot, an obstacle: ${stacks}`);
    expect(findings.some((finding) => finding.includes('consumable.gel'))).toBe(false);
  });

  it('moves the wallet coin only as a drop, a carried wallet, a reward and a price', () => {
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('resource.card', { artBrief: brief, objectLayer: layer('resource') }),
      common('quest.coins', {
        provider: 'character.walker',
        steps: [{ id: 'save', objectives: [{ type: 'collect', target: 'currency.coin', quantity: 5 }] }],
        rewards: [{ item: 'currency.coin', quantity: 5 }],
      }),
      common('action.mint', {
        provider: 'character.walker',
        shop: [{ item: 'currency.coin', price: 'resource.card', quantity: 1 }],
        recipes: [
          { outputs: [{ item: 'currency.coin', quantity: 1 }], ingredients: [{ item: 'resource.card', quantity: 1 }] },
        ],
      }),
    ]);
    const wallet = (field) =>
      `${field} names currency.coin, the wallet coin: it takes an item stack (skin, breastplate, weapon, resource, consumable); coins move as a price, a fee or a reward`;
    expect(findings).toContain(`quest.coins: ${wallet('collect')}`);
    expect(findings).toContain(`action.mint: ${wallet('shop[0].item')}`);
    expect(findings).toContain(`action.mint: ${wallet('recipes[0].outputs[0].item')}`);
    expect(findings.some((finding) => finding.includes('rewards[0]') || finding.includes('.price'))).toBe(false);
  });

  it('prices a shop line in the coin, or in an item a player holds as a barter, never in the item it sells', () => {
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('resource.card', { artBrief: brief, objectLayer: layer('resource') }),
      common('action.card-hall', {
        provider: 'character.walker',
        shop: [
          { item: 'weapon.gun', price: 'resource.card', quantity: 3 },
          { item: 'resource.card', price: 'currency.coin', quantity: 2 },
          { item: 'weapon.gun', price: 'projectile.bolt', quantity: 1 },
          { item: 'resource.card', price: 'resource.card', quantity: 1 },
        ],
      }),
    ]);
    expect(findings.filter((finding) => finding.startsWith('action.card-hall'))).toEqual([
      'action.card-hall: shop[2].price names projectile.bolt, a skill: a player holds only skin, breastplate, weapon, resource, consumable, coin',
      'action.card-hall: shop[3] sells resource.card for itself',
    ]);
  });

  it('holds one currency, the wallet coin: an item of exchange is an ordinary item', () => {
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('currency.card', { artBrief: brief, objectLayer: layer('coin') }),
      common('resource.shell', { artBrief: brief, objectLayer: layer('coin') }),
    ]);
    expect(findings).toContain(
      'currency.card: only currency.coin, the wallet coin, is a currency: define currency.card as an ordinary item, such as resource.card, and price shop lines in it',
    );
    expect(findings).toContain('resource.shell: objectLayer.itemType must be one of: resource');
  });

  it('arms a hostile bot: it wears a weapon, and an item it wears fires at a direction', () => {
    const brute = (id, loadout) =>
      common(id, {
        locations: ['biome.meadow'],
        archetype: 'archetype',
        voice: 'Loud.',
        loadout,
        entity: { type: 'bot', behavior: 'hostile' },
      });
    const findings = findingsOf([
      ...minimalDefinitions(),
      common('ability.echo', { logicEventId: 'doppelganger' }),
      common('weapon.mirror', {
        artBrief: brief,
        abilities: ['ability.echo'],
        objectLayer: layer('weapon', { effect: 5 }),
      }),
      brute('character.unarmed', ['skin.shards']),
      brute('character.mirrored', ['skin.shards', 'weapon.mirror']),
      brute('character.armed', ['skin.shards', 'weapon.gun']),
    ]);
    expect(findings).toContain('character.unarmed: a hostile bot wears a weapon: its loadout names none');
    expect(findings).toContain(
      'character.mirrored: a hostile bot attacks with a manual skill that aims at a direction: no item of its loadout has one',
    );
    expect(findings.some((finding) => finding.startsWith('character.armed'))).toBe(false);
  });

  it('keeps a consumable to a heal of its resistance, of its own type, with one known pickup behavior', () => {
    const consumable = (id, objectLayer, extra = {}) => common(id, { artBrief: brief, objectLayer, ...extra });
    const findings = findingsOf([
      ...minimalDefinitions(),
      consumable('consumable.gel', layer('consumable', { resistance: 20 })),
      consumable('consumable.armed', layer('consumable', { effect: 2 })),
      consumable('consumable.crate', layer('resource')),
      consumable('consumable.trap', layer('consumable'), { loot: 'explode-on-pickup' }),
    ]);
    expect(findings.some((finding) => finding.startsWith('consumable.gel'))).toBe(false);
    expect(findings).toContain('consumable.armed: objectLayer.stats.effect 2 is outside consumable bounds [0, 0]');
    expect(findings).toContain('consumable.crate: objectLayer.itemType must be one of: consumable');
    expect(findings).toContain('consumable.trap: loot must be one of: consume-on-pickup-heal');
  });

  it('refuses a baseline item that is not of its item type', () => {
    const manifest = minimalManifest();
    manifest.baseline.items = { skin: 'floor.grass', relic: 'skin.walker' };
    const findings = foundationFindings({ manifest, definitions: minimalDefinitions() }).map(({ message }) => message);
    expect(findings).toEqual(['baseline.items.skin must name a skin', 'baseline.items.relic is not an item type']);
  });

  it('reports file names and directories that do not match the definition', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cyberia-foundation-'));
    fs.writeFileSync(path.join(root, 'foundation.json'), JSON.stringify(minimalManifest()));
    fs.mkdirSync(path.join(root, 'items'));
    fs.mkdirSync(path.join(root, 'universe'));
    fs.writeFileSync(path.join(root, 'items', 'wrong-name.json'), JSON.stringify(minimalDefinitions()[4]));
    fs.writeFileSync(path.join(root, 'universe', 'skin.walker.json'), JSON.stringify(minimalDefinitions()[2]));
    fs.writeFileSync(path.join(root, 'items', 'broken.json'), '{ "id": ');
    const { findings } = readFoundation(root);
    fs.rmSync(root, { recursive: true, force: true });
    expect(findings.map(({ message }) => message)).toEqual(
      expect.arrayContaining([
        'file must be named projectile.bolt.json',
        'a skin belongs in items/',
        expect.stringContaining('JSON'),
      ]),
    );
  });
});

describe('extending the foundation', () => {
  const base = createRegistry({ manifest: minimalManifest(), definitions: minimalDefinitions() });

  it('adds new definitions and leaves the base unchanged', () => {
    const extended = extendRegistry(base, [
      common('weapon.axe', { artBrief: brief, objectLayer: layer('weapon', { effect: 6 }) }),
    ]);
    expect(extended.byItemId.get('axe').id).toBe('weapon.axe');
    expect(base.byItemId.has('axe')).toBe(false);
  });

  it('refuses a definition that duplicates a foundation label', () => {
    expect(() =>
      extendRegistry(base, [common('armor.gun', { artBrief: brief, objectLayer: layer('breastplate', {}) })]),
    ).toThrow(ContentError);
  });
});

/**
 * Validation of definitions: fields, references, duplicates, the functional rules of each kind and
 * the baseline.
 *
 * Every check returns findings instead of throwing, so one run reports the whole defect list.
 * The same rules validate the foundation and the definitions a saga package adds on top of it.
 *
 * @module src/validation/definitions.js
 */
import {
  CONTRACT,
  ENTITY_TYPES,
  isActivable,
  isCarried,
  isHeld,
  skillLogicOf,
  validateStats,
} from '../schema/contract.js';
import {
  COLOR_PATTERN,
  COMMON_FIELDS,
  ENVIRONMENT_KINDS,
  FORBIDDEN_KEYS,
  FOUNDATION_KINDS,
  KINDS,
  SCHEMA_VERSION,
  SLUG_PATTERN,
  SUMMON_KINDS,
  isLabeled,
  kindOf,
  slugOf,
  standsInWorld,
} from '../schema/definitions.js';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim().length > 0;
/** An item type with its article: `a skin`, `an obstacle`. */
const aType = (itemType) => `${/^[aeiou]/.test(itemType) ? 'an' : 'a'} ${itemType}`;

/**
 * What a reference to no definition names: its id, its kind, and whether only the foundation defines
 * that kind, so that a saga can only name one the foundation holds.
 * @param {string} id
 * @returns {{id:string, kind:string, foundationOnly:boolean}}
 */
export const unknownReference = (id) => ({ id, kind: kindOf(id), foundationOnly: FOUNDATION_KINDS.includes(kindOf(id)) });

/** Every forbidden spatial or render key inside a value, as dotted paths. */
export function forbiddenKeyPaths(value, path = '') {
  if (Array.isArray(value)) return value.flatMap((entry, index) => forbiddenKeyPaths(entry, `${path}[${index}]`));
  if (!isPlainObject(value)) return [];
  return Object.entries(value).flatMap(([key, entry]) => [
    ...(FORBIDDEN_KEYS.includes(key) ? [`${path}${path ? '.' : ''}${key}`] : []),
    ...forbiddenKeyPaths(entry, `${path}${path ? '.' : ''}${key}`),
  ]);
}

/** The Object Layer item type of a definition, or '' when it materializes as none. */
const itemTypeOf = (definition) => definition?.objectLayer?.itemType ?? '';

/** Whether an ability is a manual skill that aims at a direction: what a bot attacks with. */
const isAttack = (ability) => {
  const logic = skillLogicOf(ability?.logicEventId);
  return logic?.activation === 'manual' && logic.targeting === 'direction';
};

/**
 * A finding when `id` names an item a player never holds as a bag stack. With `wallet` the wallet coin
 * is also one: a drop of it scatters a coin token, a reward credits the wallet, a price debits it.
 */
function checkCarried(id, field, context, { wallet = false } = {}) {
  const itemType = itemTypeOf(context.lookup(id));
  if (!itemType || (wallet ? isHeld(itemType) : isCarried(itemType))) return;
  if (itemType === CONTRACT.wallet.itemType)
    return context.report(
      `${field} names ${id}, the wallet coin: it takes an item stack (${CONTRACT.carriedItemTypes.join(', ')}); coins move as a price, a fee or a reward`,
    );
  const types = wallet ? CONTRACT.heldItemTypes : CONTRACT.carriedItemTypes;
  context.report(`${field} names ${id}, ${aType(itemType)}: a player holds only ${types.join(', ')}`);
}

/** A currency is the wallet coin: the one currency, whose slug is the wallet item. */
function checkCurrency(definition, context) {
  const { itemId } = CONTRACT.wallet;
  if (slugOf(definition.id) !== itemId)
    context.report(
      `only currency.${itemId}, the wallet coin, is a currency: define ${definition.id} as an ordinary item, such as resource.${slugOf(definition.id)}, and price shop lines in it`,
    );
}

/** Checks a value against its field spec. */
function checkValue(spec, value, field, context) {
  const { report, resolve } = context;
  if (value === undefined || value === null) {
    if (spec.required) report(`${field} is required`);
    return;
  }
  switch (spec.type) {
    case 'string':
      if (!isText(value)) report(`${field} must be non-empty text`);
      return;
    case 'strings':
      if (!Array.isArray(value) || !value.every(isText)) report(`${field} must be a list of non-empty texts`);
      else if (spec.required && value.length === 0) report(`${field} must not be empty`);
      return;
    case 'enum':
      if (!spec.values.includes(value)) report(`${field} must be one of: ${spec.values.join(', ')}`);
      return;
    case 'boolean':
      if (typeof value !== 'boolean') report(`${field} must be true or false`);
      return;
    case 'color':
      if (typeof value !== 'string' || !COLOR_PATTERN.test(value)) report(`${field} must be a #rrggbb color`);
      return;
    case 'integer':
      if (!Number.isInteger(value) || value < spec.min || value > spec.max)
        report(`${field} must be an integer from ${spec.min}${spec.max === Infinity ? '' : ` to ${spec.max}`}`);
      return;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < spec.min || value > spec.max)
        report(`${field} must be a number from ${spec.min}${spec.max === Infinity ? '' : ` to ${spec.max}`}`);
      return;
    case 'ref':
      resolve(value, spec.kinds, field);
      return;
    case 'refs':
      if (!Array.isArray(value)) return report(`${field} must be a list of definition ids`);
      if (spec.required && value.length === 0) report(`${field} must not be empty`);
      if (new Set(value).size !== value.length) report(`${field} repeats an id`);
      value.forEach((id) => resolve(id, spec.kinds, field));
      return;
    case 'object':
      checkFields(spec.fields, value, `${field}.`, context);
      return;
    case 'list':
      if (!Array.isArray(value)) return report(`${field} must be a list`);
      if (spec.required && value.length === 0) report(`${field} must not be empty`);
      value.forEach((entry, index) => checkValue({ ...spec.of, required: true }, entry, `${field}[${index}]`, context));
      return;
    default:
      return;
  }
}

/** Checks the fields of an object: no unknown key, and each declared field against its spec. */
function checkFields(fields, value, prefix, context) {
  if (!isPlainObject(value)) return context.report(`${prefix.slice(0, -1)} must be an object`);
  const unknown = Object.keys(value).filter((key) => !fields[key]);
  if (unknown.length > 0)
    context.report(`${prefix ? `${prefix.slice(0, -1)} has ` : ''}unknown field(s): ${unknown.join(', ')}`);
  for (const [key, spec] of Object.entries(fields)) checkValue(spec, value[key], `${prefix}${key}`, context);
}

function checkObjectLayer(definition, kind, report) {
  const layer = definition.objectLayer;
  if (!isPlainObject(layer)) return report('objectLayer must be an object');
  const unknown = Object.keys(layer).filter((key) => !['itemType', 'activable', 'stats'].includes(key));
  if (unknown.length > 0) report(`objectLayer has unknown field(s): ${unknown.join(', ')}`);
  if (!KINDS[kind].itemTypes.includes(layer.itemType))
    report(`objectLayer.itemType must be one of: ${KINDS[kind].itemTypes.join(', ')}`);
  if (typeof layer.activable !== 'boolean') report('objectLayer.activable must be true or false');
  else if (KINDS[kind].itemTypes.includes(layer.itemType) && layer.activable !== isActivable(layer.itemType))
    report(
      `objectLayer.activable must be ${!layer.activable}: an entity ${layer.activable ? 'never wears' : 'wears'} ${aType(layer.itemType)}`,
    );
  let stats;
  try {
    stats = validateStats(layer.stats ?? {});
  } catch (error) {
    return report(`objectLayer.stats: ${error.message}`);
  }
  const bounds = CONTRACT.stats.bounds[layer.itemType];
  if (!bounds) return;
  for (const [key, value] of Object.entries(stats)) {
    const [min, max] = bounds[key];
    if (value < min || value > max)
      report(`objectLayer.stats.${key} ${value} is outside ${layer.itemType} bounds [${min}, ${max}]`);
  }
}

/**
 * A harvest depletes a resource, or a destructible obstacle: its depleted state shows the same item
 * type, and its yield is an item a player holds.
 */
function checkHarvest(definition, context) {
  const { harvest } = definition;
  const itemType = itemTypeOf(definition);
  if (itemType !== 'resource' && !(itemType === 'obstacle' && definition.behavior === 'destructible'))
    context.report('a harvestable definition materializes as a resource, or is an obstacle with behavior destructible');
  const depleted = context.lookup(harvest.depleted);
  if (depleted && itemTypeOf(depleted) !== itemType)
    context.report(`harvest.depleted must materialize as ${aType(itemType)}, as the definition it depletes`);
  if (depleted?.harvest) context.report('harvest.depleted must not be harvestable itself');
  checkCarried(harvest.yields, 'harvest.yields', context, { wallet: true });
}

/** A world behavior runs on an entity of its item type only. */
function checkBehavior(definition, context) {
  const itemType = itemTypeOf(definition);
  const behaviors = CONTRACT.entityBehaviors[itemType] ?? [];
  if (!behaviors.includes(definition.behavior))
    context.report(
      `behavior ${definition.behavior} does not run on ${aType(itemType)}${behaviors.length > 0 ? `: it takes ${behaviors.join(', ')}` : ''}`,
    );
}

function checkCharacter(definition, context) {
  const worn = (definition.loadout ?? []).map((id) => context.lookup(id)).filter(Boolean);
  const types = worn.map(itemTypeOf);
  if (types.filter((type) => type === 'skin').length !== 1) context.report('loadout must name exactly one skin');
  if (new Set(types).size !== types.length) context.report('loadout names two items of one type');
  const { entity } = definition;
  if (!isPlainObject(entity) || !ENTITY_TYPES.includes(entity.type)) return;
  const allowed = CONTRACT.entityItemTypes[entity.type];
  if (!types.every((type) => allowed.includes(type)))
    context.report(`entity.type ${entity.type} cannot hold every item of the loadout`);
  if (entity.type === 'bot' && !entity.behavior) context.report('entity.behavior is required for a bot');
  if (entity.type !== 'bot' && entity.behavior) context.report('entity.behavior applies to a bot only');
  if (entity.type === 'bot' && entity.behavior === 'hostile') {
    if (!types.includes('weapon')) context.report('a hostile bot wears a weapon: its loadout names none');
    else if (!worn.some((wornItem) => (wornItem.abilities ?? []).some((id) => isAttack(context.lookup(id)))))
      context.report(
        'a hostile bot attacks with a manual skill that aims at a direction: no item of its loadout has one',
      );
  }
  (entity.drops ?? []).forEach(({ item }, index) =>
    checkCarried(item, `entity.drops[${index}].item`, context, { wallet: true }),
  );
  (definition.carries ?? []).forEach((id) => checkCarried(id, 'carries', context, { wallet: true }));
  if (entity.type === 'player') {
    // A player spawns with every item it wears and carries; each stack but the wallet takes a bag slot.
    const stacks = new Set(
      [...(definition.loadout ?? []), ...(definition.carries ?? [])].filter(
        (id) => slugOf(id) !== CONTRACT.wallet.itemId,
      ),
    );
    const { base } = CONTRACT.inventoryCapacity;
    if (stacks.size > base) context.report(`a player spawns with ${stacks.size} stacks; its level-1 bag opens ${base}`);
  }
}

function checkAbility(definition, context) {
  const logic = skillLogicOf(definition.logicEventId);
  if (!logic || logic.summons === null || logic.summonsTrigger) {
    if (definition.summons === undefined) return;
    if (!logic) context.report('summons needs a logicEventId');
    else
      context.report(
        `${logic.id} summons ${logic.summonsTrigger ? 'the item that carries it' : "the caster's skin"}; remove summons`,
      );
    return;
  }
  const summoned = context.resolve(definition.summons, SUMMON_KINDS, 'summons', true);
  if (summoned && itemTypeOf(summoned) !== logic.summons)
    context.report(`${logic.id} summons a ${logic.summons}; ${definition.summons} is a ${itemTypeOf(summoned)}`);
}

/**
 * An ability that summons the item carrying it needs an item of the type its logic summons. A manual
 * ability runs only from an item an entity wears.
 */
function checkCarriedAbilities(definition, context) {
  const itemType = itemTypeOf(definition);
  for (const ability of definition.abilities.map((id) => context.lookup(id)).filter(Boolean)) {
    const logic = skillLogicOf(ability.logicEventId);
    if (logic?.summonsTrigger && itemType !== logic.summons)
      context.report(`${ability.id} summons the item that carries it, which must be a ${logic.summons}`);
    if (logic?.activation === 'manual' && itemType && !isActivable(itemType))
      context.report(
        `${ability.id} is a manual skill: it runs only from an item an entity wears, never from ${aType(itemType)}`,
      );
  }
}

/** A map places what stands in the world and belongs to its biome: each entity is located in the biome or its region. */
function checkComposition(definition, context) {
  const biome = context.lookup(definition.biome);
  const ids = (definition.composition ?? []).map((entry) => entry?.entity);
  if (new Set(ids).size !== ids.length) context.report('composition repeats an entity');
  if (!biome) return;
  for (const id of ids) {
    const entity = context.lookup(id);
    if (entity && !standsInWorld(entity))
      context.report(`${id} stands in the world only as a node: give it a harvest with its depleted state and yield`);
    if (entity && !(entity.locations ?? []).some((location) => location === biome.id || location === biome.region))
      context.report(`${id} is not located in ${biome.id} or ${biome.region}`);
  }
}

/** Objective targets by type: an item to collect, a bot to kill, a character to talk to. */
function checkQuest(definition, context) {
  const objectives = (definition.steps ?? []).flatMap((step) => step?.objectives ?? []);
  for (const { type, target } of objectives) {
    if (type === 'collect' && target && !isLabeled(target)) context.report(`collect targets an item, not ${target}`);
    if (type === 'collect' && target) checkCarried(target, 'collect', context);
    if ((type === 'kill' || type === 'talk') && target && kindOf(target) !== 'character')
      context.report(`${type} targets a character, not ${target}`);
    const entityType = context.lookup(target)?.entity?.type;
    if (type === 'kill' && kindOf(target) === 'character' && entityType && entityType !== 'bot')
      context.report(`kill targets a bot; ${target} spawns as a ${entityType}`);
  }
  (definition.rewards ?? []).forEach(({ item }, index) =>
    checkCarried(item, `rewards[${index}].item`, context, { wallet: true }),
  );
  if (objectives.some(({ type }) => type === 'talk') && !definition.talk?.length)
    context.report('talk is required when an objective is to talk');
  const stepIds = (definition.steps ?? []).map((step) => step?.id);
  if (new Set(stepIds).size !== stepIds.length) context.report('steps repeat an id');
  if ([...(definition.prerequisites ?? []), ...(definition.unlocks ?? [])].includes(definition.id))
    context.report('a quest cannot require or unlock itself');
}

/**
 * An economy names each item once, salvages only what a burn allows into other items, and never
 * caps the wallet below a spawn wallet.
 */
function checkEconomy(definition, context) {
  const items = (definition.items ?? []).map((entry) => entry?.item);
  if (new Set(items).size !== items.length) context.report('items repeat an item');
  const burns = definition.defaults?.burn ?? CONTRACT.economy.itemPolicy.defaults.burn;
  for (const entry of definition.items ?? []) {
    const outputs = (entry?.salvage ?? []).map((line) => line?.item);
    if (outputs.length > CONTRACT.economy.salvage.lines)
      context.report(`${entry.item} salvages more than ${CONTRACT.economy.salvage.lines} items`);
    if (new Set(outputs).size !== outputs.length || outputs.includes(entry.item))
      context.report(`${entry.item} salvages an item twice or itself`);
    if (outputs.length > 0 && !(entry.burn ?? burns)) context.report(`${entry.item} salvages without a burn`);
  }
  const rules = { ...CONTRACT.economy.rules.defaults, ...definition.rules };
  const maxBalance = definition.currency?.maxBalance ?? CONTRACT.economy.maxBalance;
  if (maxBalance < Math.max(rules.playerSpawnCoins, rules.botSpawnCoins))
    context.report('currency.maxBalance is below a spawn wallet');
}

/**
 * A market terminal lists in modes its market supports, each once, and names items only for the
 * selection items.
 */
function checkMarket(market, context) {
  const listingModes = market.listingModes ?? [];
  if (new Set(listingModes).size !== listingModes.length) context.report('market.listingModes must name each mode once');
  const profile = context.lookup(market.market);
  const unsupported = listingModes.filter((mode) => profile && !(profile.modes ?? []).includes(mode));
  if (unsupported.length > 0) context.report(`market.listingModes: ${market.market} supports no ${unsupported.join(', ')}`);
  if (market.selection === 'policy' && (market.items ?? []).length > 0)
    context.report('market.items apply only to the selection items');
}

/**
 * A market profile offers each mode and duration once, a price range that is not empty, and a sale
 * fee no higher than its lowest price, so no sale leaves a seller with negative proceeds.
 */
function checkMarketProfile(definition, context) {
  const { defaults } = CONTRACT.market;
  for (const field of ['modes', 'hours']) {
    const values = definition[field] ?? defaults[field];
    if (values.length === 0 || new Set(values).size !== values.length) context.report(`${field} must name each value once`);
  }
  const limits = { ...defaults.limits, ...definition.limits };
  const fees = { ...defaults.fees, ...definition.fees };
  if (limits.priceMin > limits.priceMax) context.report('limits.priceMin is above limits.priceMax');
  if (fees.sale > limits.priceMin) context.report('fees.sale is above limits.priceMin');
}

/**
 * Every line of a terminal trades an item stack: what it sells, crafts from and into, buys back, burns
 * and lists. A shop line costs the wallet coin or, as a barter, an item a player holds.
 */
function checkAction(definition, context) {
  (definition.shop ?? []).forEach(({ item, price }, index) => {
    checkCarried(item, `shop[${index}].item`, context);
    checkCarried(price, `shop[${index}].price`, context, { wallet: true });
    if (item && item === price) context.report(`shop[${index}] sells ${item} for itself`);
  });
  (definition.recipes ?? []).forEach(({ outputs = [], ingredients = [] }, index) => {
    outputs.forEach(({ item }, line) => checkCarried(item, `recipes[${index}].outputs[${line}].item`, context));
    ingredients.forEach(({ item }, line) => checkCarried(item, `recipes[${index}].ingredients[${line}].item`, context));
  });
  for (const field of ['buyback', 'burn']) (definition[field] ?? []).forEach((id) => checkCarried(id, field, context));
  (definition.market?.items ?? []).forEach((id) => checkCarried(id, 'market.items', context));
}

function checkDefinition(definition, context) {
  const { report } = context;
  if (!isPlainObject(definition)) return report('a definition must be an object');
  const kind = kindOf(definition.id);
  const schema = KINDS[kind];
  if (!schema) return report(`unknown kind "${kind}"`);
  if (!SLUG_PATTERN.test(slugOf(definition.id))) report('id must be <kind>.<lowercase-kebab-slug>');
  for (const path of forbiddenKeyPaths(definition)) report(`${path} is spatial or render data`);

  checkFields({ ...COMMON_FIELDS, ...schema.fields }, definition, '', context);
  if (schema.itemTypes && definition.objectLayer !== undefined) checkObjectLayer(definition, kind, report);
  if (ENVIRONMENT_KINDS.includes(kind) && !(definition.locations ?? []).some((id) => kindOf(id) === 'biome'))
    report('locations must name at least one biome');
  if (definition.harvest) checkHarvest(definition, context);
  if (definition.behavior !== undefined && ENVIRONMENT_KINDS.includes(kind)) checkBehavior(definition, context);
  if (kind === 'currency') checkCurrency(definition, context);
  if (kind === 'character') checkCharacter(definition, context);
  if (kind === 'ability') checkAbility(definition, context);
  if (Array.isArray(definition.abilities) && schema.itemTypes) checkCarriedAbilities(definition, context);
  if (kind === 'map') checkComposition(definition, context);
  if (kind === 'quest') checkQuest(definition, context);
  if (kind === 'economy') checkEconomy(definition, context);
  if (kind === 'action') checkAction(definition, context);
  if (kind === 'action' && definition.market) checkMarket(definition.market, context);
  if (kind === 'market') checkMarketProfile(definition, context);
  if (kind === 'faction' && definition.parent === definition.id) report('a faction cannot be its own parent');
  if (kind === 'region' && (definition.connectsTo ?? []).includes(definition.id))
    report('a region cannot connect to itself');
}

/**
 * One finding per definition that repeats an id, an item label or a (kind, name). The label of a
 * labeled definition is its slug, so two labeled kinds never share a slug.
 */
function duplicateFindings(definitions, base) {
  const findings = [];
  const claims = (keyOf, label) => {
    const seen = new Map(
      base ? [...base.definitions.values()].map((definition) => [keyOf(definition), definition.id]) : [],
    );
    for (const definition of definitions) {
      const key = keyOf(definition);
      if (!key) continue;
      if (seen.has(key)) findings.push({ id: definition.id, message: `${label} is already used by ${seen.get(key)}` });
      else seen.set(key, definition.id);
    }
  };
  claims((definition) => definition?.id, 'id');
  claims((definition) => (isLabeled(definition?.id) ? slugOf(definition.id) : ''), 'item label');
  claims((definition) => (definition?.name ? `${kindOf(definition.id)}:${definition.name.toLowerCase()}` : ''), 'name');
  return findings;
}

/** A region graph edge declared from both ends is one edge written twice. */
function topologyFindings(definitions) {
  const edges = new Set();
  const findings = [];
  for (const region of definitions.filter((definition) => kindOf(definition?.id) === 'region')) {
    for (const target of region.connectsTo ?? []) {
      if (edges.has(`${target}|${region.id}`))
        findings.push({ id: region.id, message: `the connection to ${target} is already declared by ${target}` });
      edges.add(`${region.id}|${target}`);
    }
  }
  return findings;
}

/** A faction whose parent chain loops never reaches a confederation. */
function factionCycleFindings(definitions, lookup) {
  const findings = [];
  for (const faction of definitions.filter((definition) => kindOf(definition?.id) === 'faction')) {
    const seen = new Set([faction.id]);
    for (let parent = lookup(faction.parent); parent; parent = lookup(parent.parent)) {
      if (seen.has(parent.id)) {
        findings.push({ id: faction.id, message: 'the parent chain loops' });
        break;
      }
      seen.add(parent.id);
    }
  }
  return findings;
}

/**
 * The quest graph. The runtime gates a quest by its prerequisites alone, so a quest that unlocks
 * another is one of its prerequisites, and a prerequisite of the same set unlocks the quest it
 * gates. A loop of prerequisites makes every quest in it unreachable.
 */
function questGraphFindings(definitions, lookup) {
  const quests = definitions.filter((definition) => kindOf(definition?.id) === 'quest');
  const own = new Set(quests.map(({ id }) => id));
  const findings = [];
  for (const quest of quests) {
    for (const target of quest.unlocks ?? []) {
      const unlocked = lookup(target);
      if (unlocked && !(unlocked.prerequisites ?? []).includes(quest.id))
        findings.push({ id: quest.id, message: `unlocks ${target}, which does not name it in prerequisites` });
    }
    for (const prerequisite of quest.prerequisites ?? [])
      if (own.has(prerequisite) && !(lookup(prerequisite).unlocks ?? []).includes(quest.id))
        findings.push({ id: quest.id, message: `requires ${prerequisite}, which does not name it in unlocks` });
    const seen = new Set();
    const loops = (id) => {
      if (id === quest.id && seen.size > 0) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return (lookup(id)?.prerequisites ?? []).some(loops);
    };
    if ((quest.prerequisites ?? []).some(loops))
      findings.push({ id: quest.id, message: 'its prerequisites loop back to it: no player can start it' });
  }
  return findings;
}

/**
 * The interactions a set of definitions owns. A quest provider and every character a quest has you
 * talk to stand behind an action of the same set, so each quest can be offered and completed. A
 * greeting is the dialogue of the greeter's skin, so the greeter wears a skin of the same set.
 */
function interactionFindings(definitions) {
  const own = new Map(definitions.map((definition) => [definition?.id, definition]));
  const providers = new Set(
    definitions.filter((definition) => kindOf(definition?.id) === 'action').map(({ provider }) => provider),
  );
  const findings = [];
  for (const quest of definitions.filter((definition) => kindOf(definition?.id) === 'quest')) {
    const talkTargets = (quest.steps ?? [])
      .flatMap((step) => step?.objectives ?? [])
      .filter(({ type }) => type === 'talk')
      .map(({ target }) => target);
    for (const character of new Set([quest.provider, ...talkTargets]))
      if (character && !providers.has(character))
        findings.push({ id: quest.id, message: `${character} needs an action to offer or complete this quest` });
  }
  for (const character of definitions.filter(
    (definition) => kindOf(definition?.id) === 'character' && definition.greeting,
  )) {
    const skin = (character.loadout ?? []).find((id) => kindOf(id) === 'skin');
    if (skin && !own.has(skin))
      findings.push({ id: character.id, message: `a greeting needs a skin of its own: ${skin}` });
  }
  return findings;
}

/**
 * Validates a set of definitions.
 *
 * With a `base` registry the set extends it: references resolve against both, and an id, item
 * label or name the base already holds is a duplicate.
 *
 * @param {Object[]} definitions
 * @param {Object} [params]
 * @param {Object} [params.base] - A registry the definitions extend.
 * @returns {Array<{id:string,message:string}>} Findings, empty when valid.
 */
export function validateDefinitions(definitions, { base = null } = {}) {
  const own = new Map(
    definitions.filter((definition) => definition?.id).map((definition) => [definition.id, definition]),
  );
  const lookup = (id) => own.get(id) ?? base?.definitions.get(id);
  const findings = [];
  for (const definition of definitions) {
    const report = (message, detail = {}) => findings.push({ id: definition?.id ?? '(no id)', message, ...detail });
    const resolve = (id, kinds, field, required = false) => {
      if (id === undefined || id === null) {
        if (required) report(`${field} is required`);
        return null;
      }
      const target = lookup(id);
      if (!target) report(`${field} names unknown definition ${id}`, { reference: unknownReference(id) });
      else if (kinds && !kinds.includes(kindOf(id))) report(`${field} must name a ${kinds.join(' | ')}, not ${id}`);
      return target ?? null;
    };
    checkDefinition(definition, { report, resolve, lookup });
  }
  return [
    ...findings,
    ...duplicateFindings(definitions, base),
    ...topologyFindings(definitions),
    ...factionCycleFindings(definitions, lookup),
    ...questGraphFindings(definitions, lookup),
    ...interactionFindings(definitions),
  ];
}

/**
 * Validates the foundation manifest: its schema version, the baseline each runtime entity type
 * resolves against when a world authors none of its own, the item each item type gives a new
 * item its function from, and the economy of a world that names none.
 *
 * @param {Object} manifest - `foundation.json`.
 * @param {(id:string)=>Object|undefined} lookup - Definition by id.
 * @returns {Array<{id:string,message:string}>}
 */
export function validateManifest(manifest, lookup) {
  const findings = [];
  const report = (message) => findings.push({ id: 'foundation.json', message });
  if (manifest?.schemaVersion !== SCHEMA_VERSION) report(`schemaVersion must be ${SCHEMA_VERSION}`);

  const baseline = manifest?.baseline ?? {};
  const fragmentation = lookup(baseline.fragmentation);
  if (!fragmentation || itemTypeOf(fragmentation) !== 'skin') report('baseline.fragmentation must name a skin');

  for (const [entityType, value] of Object.entries(baseline.entities ?? {})) {
    if (!ENTITY_TYPES.includes(entityType)) {
      report(`baseline.entities.${entityType} is not an entity type`);
      continue;
    }
    const allowed = CONTRACT.entityItemTypes[entityType];
    for (const id of [value].flat()) {
      const definition = lookup(id);
      if (!definition) {
        report(`baseline.entities.${entityType} names unknown definition ${id}`);
        continue;
      }
      const types =
        kindOf(id) === 'character'
          ? (definition.loadout ?? []).map((itemId) => itemTypeOf(lookup(itemId)))
          : [itemTypeOf(definition)];
      if (!types.every((type) => allowed.includes(type)))
        report(`baseline.entities.${entityType}: ${id} carries an item type a ${entityType} cannot hold`);
    }
  }
  for (const [itemType, id] of Object.entries(baseline.items ?? {})) {
    if (!CONTRACT.itemTypes.includes(itemType)) report(`baseline.items.${itemType} is not an item type`);
    else if (itemTypeOf(lookup(id)) !== itemType) report(`baseline.items.${itemType} must name a ${itemType}`);
  }
  // A world whose conf names no economy runs the default economy, so the foundation defines it.
  if (kindOf(baseline.economy) !== 'economy' || !lookup(baseline.economy))
    report('baseline.economy must name an economy');
  else if (slugOf(baseline.economy) !== CONTRACT.economy.defaultCode)
    report(`baseline.economy must be economy.${CONTRACT.economy.defaultCode}, the economy of a world that names none`);
  return findings;
}

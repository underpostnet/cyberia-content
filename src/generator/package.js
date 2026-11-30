/**
 * The package of a saga: the definitions it adds to the foundation, the ids of other sources they
 * name, and the maps of other sources it uses as places. A package uses the definition model of the
 * foundation, so the compiler turns both into the same runtime documents. It carries no spatial and
 * no render data.
 *
 * @module src/generator/package.js
 */
import { clampStats, isActivable } from '../schema/contract.js';
import {
  COLOR_PATTERN,
  COMMON_FIELDS,
  FOUNDATION_KINDS,
  KINDS,
  SLUG_PATTERN,
  isLabeled,
  kindOf,
  referencesOf,
  slugOf,
} from '../schema/definitions.js';
import { unknownReference, validateDefinitions } from '../validation/definitions.js';

/** Version of the package format. */
export const PACKAGE_SCHEMA_VERSION = 3;

const PACKAGE_KEYS = Object.freeze(['schemaVersion', 'saga', 'references', 'places', 'definitions']);
const SAGA_KEYS = Object.freeze(['code', 'name', 'description', 'color']);

/**
 * Slugify a free-text string into a stable kebab-case code.
 * @param {string} input
 * @returns {string}
 */
export function slugify(input) {
  return String(input || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 64);
}

const asArray = (value) => (Array.isArray(value) ? value : []);
const text = (value) => (typeof value === 'string' ? value.trim() : '');
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (list) => (list.length > 0 ? list : undefined);

/**
 * A definition id as `<kind>.<slug>`, whatever case or spacing the model used; a kind alone names nothing,
 * a slug alone takes the kind of a field that takes one kind, and an item label of `labels` names the
 * definition that holds it: one label is one item.
 */
const normalizeRef = (value, { kinds = [], labels } = {}) => {
  const raw = text(value).toLowerCase();
  const kind = kindOf(raw);
  if (!KINDS[kind])
    return kinds.length === 1 && raw && !raw.includes('.')
      ? normalizeRef(`${kinds[0]}.${raw}`, { labels })
      : raw || undefined;
  const slug = slugify(slugOf(raw));
  if (!slug) return undefined;
  const id = `${kind}.${slug}`;
  return (isLabeled(id) && labels?.get(slug)) || id;
};

const normalizeObjectLayer = (layer, kind) => {
  const { itemTypes } = KINDS[kind];
  const itemType = itemTypes.includes(layer?.itemType) ? layer.itemType : itemTypes[0];
  return {
    itemType,
    activable: isActivable(itemType),
    stats: clampStats(layer?.stats, itemType),
  };
};

/** A value repaired to its field spec, or undefined when nothing of it survives. `scope`: `{ kind, labels }`. */
function normalizeValue(spec, value, scope) {
  if (value === undefined || value === null) return undefined;
  switch (spec.type) {
    case 'string':
      return text(value) || undefined;
    case 'strings':
      return nonEmpty(asArray(value).map(text).filter(Boolean));
    case 'enum':
      return spec.values.find((entry) => entry === text(value).toLowerCase());
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined;
    case 'color':
      return COLOR_PATTERN.test(text(value).toLowerCase()) ? text(value).toLowerCase() : undefined;
    case 'integer': {
      const number = Math.floor(Number(value));
      return Number.isFinite(number) ? Math.max(spec.min, number) : undefined;
    }
    case 'number': {
      const number = Number(value);
      return Number.isFinite(number) ? Math.min(spec.max, Math.max(spec.min, number)) : undefined;
    }
    case 'ref':
      return normalizeRef(value, { kinds: spec.kinds, labels: scope.labels });
    case 'refs':
      return nonEmpty([
        ...new Set(
          asArray(value)
            .map((id) => normalizeRef(id, { kinds: spec.kinds, labels: scope.labels }))
            .filter(Boolean),
        ),
      ]);
    case 'object':
      return normalizeFields(spec.fields, value, scope);
    case 'list':
      return nonEmpty(
        asArray(value)
          .map((entry) => normalizeValue(spec.of, entry, scope))
          .filter((entry) => entry !== undefined),
      );
    case 'objectLayer':
      return normalizeObjectLayer(value, scope.kind);
    default:
      return undefined;
  }
}

/** The declared fields of an object, each one repaired; undefined when none survives. */
function normalizeFields(fields, value, scope) {
  if (!isPlainObject(value)) return undefined;
  const entries = Object.entries(fields)
    .map(([key, spec]) => [key, normalizeValue(spec, value[key], scope)])
    .filter(([, entry]) => entry !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * One generated definition with only the fields its kind declares, each one repaired to its spec.
 * @param {Object} raw
 * @param {Map<string,string>} [labels] - The item labels of the registry, each with the id that holds it.
 * @returns {Object|null} Null for an unknown kind, or a kind only the foundation defines.
 */
function normalizeDefinition(raw, labels) {
  const id = normalizeRef(raw?.id, { labels });
  const kind = kindOf(id);
  if (!KINDS[kind] || FOUNDATION_KINDS.includes(kind)) return null;
  const definition = { ...normalizeFields({ ...COMMON_FIELDS, ...KINDS[kind].fields }, raw, { kind, labels }), id };
  if (isLabeled(id)) definition.objectLayer ??= normalizeObjectLayer({}, kind);
  return definition;
}

/** The characters a quest sends the player to talk to. */
export const talkTargetsOf = (quest) =>
  (quest.steps ?? []).flatMap(({ objectives = [] }) =>
    objectives.filter(({ type }) => type === 'talk').map(({ target }) => target),
  );

/**
 * The entries of a stage answer the package takes: a new definition of a kind the stage creates,
 * or fields for a definition the saga holds. Any other id would become a definition without the
 * fields its kind needs.
 * @param {Object} answer - A stage answer: `{ definitions }`.
 * @param {Object} scope
 * @param {string[]} scope.kinds - The kinds the stage creates.
 * @param {Set<string>} scope.existing - The ids the saga holds.
 * @returns {Object[]}
 */
export const stageDefinitions = (answer, { kinds, existing }) =>
  asArray(answer?.definitions).filter((entry) => {
    const id = normalizeRef(entry?.id);
    return existing.has(id) || kinds.includes(kindOf(id));
  });

/** The fields of an action that list what it offers. */
const OFFER_LISTS = Object.entries(KINDS.action.fields)
  .filter(([, { type }]) => type === 'list' || type === 'refs')
  .map(([field]) => field);

/**
 * A saga id a later stage names again: the earlier definition keeps every field it has and takes the
 * fields it lacks, and an action also takes each new entry of what it offers.
 */
function mergeDefinitions(earlier, later) {
  const merged = normalizeDefinition({ ...later, ...earlier });
  if (kindOf(earlier.id) !== 'action') return merged;
  for (const field of OFFER_LISTS.filter((key) => earlier[key] && later[key])) {
    const held = new Set(earlier[field].map((entry) => JSON.stringify(entry)));
    merged[field] = [...earlier[field], ...later[field].filter((entry) => !held.has(JSON.stringify(entry)))];
  }
  return merged;
}

/** A location that names a map names the biome of that map: a map is a place of one biome. */
function locateMapsByBiome(definitions, registry) {
  const biomeOf = (id) => kindOf(id) === 'map' && (definitions.get(id) ?? registry.definitions.get(id))?.biome;
  for (const definition of definitions.values())
    if (definition.locations) definition.locations = [...new Set(definition.locations.map((id) => biomeOf(id) || id))];
}

/**
 * Makes each interaction of a saga complete: a map places an entity once, a greeting speaks for a
 * skin of the saga, a quest with a talk objective has talk, a gate between two quests of the saga
 * holds both ways, and each quest provider and talk target stands behind an action of the saga.
 */
function completeInteractions(definitions, { registry, saga }) {
  const lookup = (id) => definitions.get(id) ?? registry.definitions.get(id);
  for (const definition of definitions.values()) {
    const kind = kindOf(definition.id);
    if (kind === 'map' && definition.composition) {
      const counts = new Map();
      for (const { entity, count = 1 } of definition.composition.filter((entry) => entry.entity))
        counts.set(entity, (counts.get(entity) ?? 0) + count);
      definition.composition = [...counts].map(([entity, count]) => ({ entity, count }));
    }
    if (kind === 'character' && definition.greeting) {
      const skin = (definition.loadout ?? []).find((id) => kindOf(id) === 'skin');
      if (!definitions.has(skin)) delete definition.greeting;
    }
    if (kind === 'quest' && talkTargetsOf(definition).length > 0)
      definition.talk ??= [{ text: `${definition.name}: report received.` }];
  }
  const providers = new Set(
    [...definitions.values()].filter(({ id }) => kindOf(id) === 'action').map(({ provider }) => provider),
  );
  const quests = [...definitions.values()].filter(({ id }) => kindOf(id) === 'quest');
  const link = (quest, field, id) => {
    if (!definitions.has(id) || kindOf(id) !== 'quest') return;
    const target = definitions.get(id);
    if (!(target[field] ?? []).includes(quest.id)) target[field] = [...(target[field] ?? []), quest.id];
  };
  for (const quest of quests) {
    for (const id of quest.prerequisites ?? []) link(quest, 'unlocks', id);
    for (const id of quest.unlocks ?? []) link(quest, 'prerequisites', id);
  }
  for (const character of new Set(quests.flatMap((quest) => [quest.provider, ...talkTargetsOf(quest)]))) {
    const definition = lookup(character);
    if (!definition || providers.has(character)) continue;
    const id = `action.${slugOf(character)}-${saga.code}`;
    definitions.set(id, {
      id,
      name: `${definition.name} of ${saga.name}`,
      description: `${definition.name} offers and completes the quests of ${saga.name}.`,
      role: `The quest post of ${definition.name}.`,
      provider: character,
    });
    providers.add(character);
  }
}

/**
 * Normalize raw stage output, or a package file, into a package.
 *
 * Deterministic and idempotent. Only declared fields survive, so no spatial or render key can. A
 * definition that repeats an id or an item label of the registry is a reference to that registry
 * definition, not a new definition, and so is each id that names it. A repeated saga id adds the
 * fields the earlier definition lacks, and the new offers of an action ({@link mergeDefinitions}).
 * `references` is the set of registry ids the definitions name; `places` the map ids of other sources
 * the saga plays on, absent when none. A package keeps the foundation version it was composed against.
 *
 * @param {Object} raw - `{ saga, places, definitions }`.
 * @param {Object} params
 * @param {Object} params.registry - The foundation, and the sagas the package may reuse.
 * @param {string} [params.theme] - Theme seed, the fallback for the saga name and code.
 * @returns {Object} The package.
 */
export function normalizePackage(raw, { registry, theme = '' }) {
  const color = text(raw?.saga?.color).toLowerCase();
  const saga = {
    code: slugify(raw?.saga?.code) || slugify(raw?.saga?.name) || slugify(theme),
    name: text(raw?.saga?.name) || text(theme),
    description: text(raw?.saga?.description),
    ...(COLOR_PATTERN.test(color) && { color }),
  };
  saga.name ||= saga.code;

  const labels = new Map([...registry.definitions.keys()].filter(isLabeled).map((id) => [slugOf(id), id]));
  const definitions = new Map();
  for (const entry of asArray(raw?.definitions)) {
    const definition = normalizeDefinition(entry, labels);
    if (!definition || registry.definitions.has(definition.id)) continue;
    const earlier = definitions.get(definition.id);
    definitions.set(definition.id, earlier ? mergeDefinitions(earlier, definition) : definition);
  }
  locateMapsByBiome(definitions, registry);
  completeInteractions(definitions, { registry, saga });

  const sorted = [...definitions.values()].sort((a, b) => a.id.localeCompare(b.id));
  return {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    saga,
    references: [...referencesOf(sorted)].filter((id) => registry.definitions.has(id)).sort(),
    places: nonEmpty(
      [
        ...new Set(
          asArray(raw?.places)
            .map((id) => normalizeRef(id))
            .filter(Boolean),
        ),
      ].sort(),
    ),
    definitions: sorted,
  };
}

/** The findings of the places of a package: each one a map another source defines, named once. */
function placeFindings(pkg, registry) {
  if (pkg.places === undefined) return [];
  if (!Array.isArray(pkg.places) || pkg.places.length === 0)
    return [{ id: 'package', message: 'places must list map ids; leave it out when there is none' }];
  const own = new Set(pkg.definitions.map(({ id }) => id));
  return pkg.places.flatMap((id, index) => {
    const at = `places[${index}]`;
    if (kindOf(String(id)) === 'map' && !own.has(id) && !registry.definitions.has(id))
      return [{ id: 'package', message: `${at} names unknown definition ${id}`, reference: unknownReference(id) }];
    const message =
      kindOf(String(id)) !== 'map'
        ? `${at} must name a map, not ${id}`
        : own.has(id)
          ? `${at} names ${id}, a map this saga defines: its own maps are its places already`
          : pkg.places.indexOf(id) !== index
            ? `${at} repeats ${id}`
            : '';
    return message ? [{ id: 'package', message }] : [];
  });
}

/**
 * Every finding of a package against the foundation and the sagas it may reuse.
 * @param {Object} pkg - A package.
 * @param {Object} registry - The foundation, and the sagas the package may reuse.
 * @returns {Array<{id:string,message:string}>} Findings, empty when the package compiles.
 */
export function validatePackage(pkg, registry) {
  const findings = [];
  const report = (message) => findings.push({ id: 'package', message });
  if (!isPlainObject(pkg)) return [{ id: 'package', message: 'a package must be an object' }];
  const unknown = [
    ...Object.keys(pkg).filter((key) => !PACKAGE_KEYS.includes(key)),
    ...Object.keys(pkg.saga ?? {})
      .filter((key) => !SAGA_KEYS.includes(key))
      .map((key) => `saga.${key}`),
  ];
  if (unknown.length > 0) report(`unknown field(s): ${unknown.join(', ')}`);
  if (pkg.schemaVersion !== PACKAGE_SCHEMA_VERSION) report(`schemaVersion must be ${PACKAGE_SCHEMA_VERSION}`);
  if (!SLUG_PATTERN.test(pkg.saga?.code ?? '')) report('saga.code must be a lowercase kebab-case slug');
  if (!text(pkg.saga?.name)) report('saga.name is required');
  if (pkg.saga?.color !== undefined && !COLOR_PATTERN.test(pkg.saga.color))
    report('saga.color must be a #rrggbb color in lowercase');
  if (!Array.isArray(pkg.definitions) || !Array.isArray(pkg.references)) {
    report('definitions and references must be lists');
    return findings;
  }

  for (const { id } of pkg.definitions)
    if (FOUNDATION_KINDS.includes(kindOf(id)))
      findings.push({ id, message: `a saga cannot define a ${kindOf(id)}; the foundation owns the world` });
  findings.push(...validateDefinitions(pkg.definitions, { base: registry }));

  const expected = [...referencesOf(pkg.definitions)].filter((id) => registry.definitions.has(id)).sort();
  if (JSON.stringify(pkg.references) !== JSON.stringify(expected))
    report(`references must list the ids of other sources the definitions name: ${expected.join(', ')}`);
  findings.push(...placeFindings(pkg, registry));
  return findings;
}

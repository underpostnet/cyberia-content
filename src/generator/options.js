/**
 * The options of a generation: what a request may set, the values each option takes, the defaults
 * of an option it leaves empty, and the lore documents a theme may draw on. A caller reads them to
 * offer the options; the theme step checks a request against them.
 *
 * @module src/generator/options.js
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CONTENT_ROOT, definitionsOfKind } from '../foundation.js';
import { CONTRACT_FILE } from '../schema/contract.js';
import { slugOf } from '../schema/definitions.js';
import {
  CHARACTER_NAMES_POOL,
  CULTURAL_EXPOSURES,
  SPACE_CONTEXTS,
  TONES,
  resolveCharacterContext,
  resolveCulturalExposure,
  resolveSpaceContext,
  resolveTone,
} from './prompts.js';

/** The lore source of a theme that names none: the index of the foundation world. */
export const FOUNDATION_LORE = 'foundation';

/** The defaults of the options a request leaves empty. */
export const GENERATOR_DEFAULTS = Object.freeze({ loreSource: FOUNDATION_LORE });

/** The fields a generation request takes. The LLM and its settings are fixed: a request never sets them. */
const REQUEST_KEYS = Object.freeze([
  'prompt',
  'loreSource',
  'saga',
  'reuse',
  'sagas',
  'spaceContext',
  'tone',
  'factionContext',
  'characterContext',
  'culturalExposure',
  'coverage',
  'repair',
  'world',
  'rework',
  'source',
  'addition',
]);

/** The directory of the lore documents a theme may draw on: one Markdown file each. */
const LORE_DIR = path.join(CONTENT_ROOT, 'lore');

/** The confederations of the foundation: the factions with no parent. */
const confederationsOf = (registry) => definitionsOfKind(registry, 'faction').filter((faction) => !faction.parent);

/**
 * The lore documents of the content, by slug: the foundation index first, then each file of the lore
 * directory with its first heading as name.
 * @returns {Array<{id:string,name:string}>}
 */
export function loreSources() {
  const files = fs.existsSync(LORE_DIR) ? fs.readdirSync(LORE_DIR).filter((file) => file.endsWith('.md')) : [];
  return [
    { id: FOUNDATION_LORE, name: 'World foundation' },
    ...files.sort().map((file) => {
      const id = path.basename(file, '.md');
      const heading = /^#\s+(.+)$/m.exec(fs.readFileSync(path.join(LORE_DIR, file), 'utf8'))?.[1];
      return { id, name: heading?.trim() || id };
    }),
  ];
}

/**
 * The text of a lore document. The foundation lore has none: the theme reads the foundation index.
 * @param {string} id - A {@link loreSources} id.
 * @returns {string}
 */
export const loreText = (id) =>
  id === FOUNDATION_LORE ? '' : fs.readFileSync(path.join(LORE_DIR, `${id}.md`), 'utf8');

/** The SHA-256 of the runtime contract the content validates and generates against. */
const contractDigest = () => createHash('sha256').update(fs.readFileSync(CONTRACT_FILE)).digest('hex');

/**
 * What a caller offers a moderator: the defaults and the values of each option, and the digest of the
 * runtime contract, so a caller can tell whether it runs the same contract.
 * @param {Object} registry - The foundation registry.
 * @returns {Object}
 */
export const generatorOptions = (registry) => ({
  defaults: GENERATOR_DEFAULTS,
  contract: contractDigest(),
  spaceContexts: Object.keys(SPACE_CONTEXTS),
  tones: Object.keys(TONES),
  culturalExposures: Object.keys(CULTURAL_EXPOSURES),
  characterPools: Object.keys(CHARACTER_NAMES_POOL),
  factions: confederationsOf(registry).map(({ id, name, color }) => ({ id: slugOf(id), name, color: color ?? '' })),
  lore: loreSources(),
});

const list = (value) =>
  String(value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

/**
 * A request with the default of each option it leaves empty: the foundation lore, and one random draw
 * of the space context, the tone, the naming pools and the cultural exposure. The faction context stays
 * empty: the confederations stay in the background. A generation freezes it, so a retry or a resume
 * runs the same settings. Idempotent.
 * @param {Object} request - A generation request.
 * @returns {Object}
 */
export const effectiveRequest = (request) => ({
  ...request,
  loreSource: request.loreSource || GENERATOR_DEFAULTS.loreSource,
  spaceContext: resolveSpaceContext(request.spaceContext),
  tone: resolveTone(request.tone),
  characterContext: resolveCharacterContext(request.characterContext).join(','),
  culturalExposure: resolveCulturalExposure(request.culturalExposure),
});

/**
 * The findings of a request against the options: it sets only the fields a request takes, and each
 * value is one its option takes.
 * @param {Object} request - A generation request.
 * @param {Object} registry - The foundation registry.
 * @returns {string[]} Empty when every value is valid.
 */
export function requestProblems(request, registry) {
  const options = generatorOptions(registry);
  const problems = [];
  const oneOf = (key, values) => {
    if (request[key] && !values.includes(request[key])) problems.push(`${key} is one of ${values.join(', ')}`);
  };
  const unknown = Object.keys(request).filter((key) => !REQUEST_KEYS.includes(key));
  if (unknown.length > 0) problems.push(`a request does not take ${unknown.join(', ')}`);
  oneOf('spaceContext', options.spaceContexts);
  oneOf('tone', options.tones);
  oneOf('culturalExposure', options.culturalExposures);
  oneOf(
    'loreSource',
    options.lore.map(({ id }) => id),
  );
  const unknownPools = list(request.characterContext).filter((key) => !options.characterPools.includes(key));
  if (unknownPools.length > 0) problems.push(`characterContext names no pool ${unknownPools.join(', ')}`);
  const factions = options.factions.map(({ id }) => id);
  const unknownFactions = list(request.factionContext).filter(
    (key) => !factions.some((id) => id === key || id.startsWith(`${key}-`)),
  );
  if (unknownFactions.length > 0) problems.push(`factionContext names no confederation ${unknownFactions.join(', ')}`);
  return problems;
}

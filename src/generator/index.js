/**
 * The semantic generator: dynamic semantic composition over the foundation.
 *
 * From a theme (given, or synthesized from the base lore), the LLM composes a saga in six bounded
 * stages: composition (which foundation definitions the saga uses, and the few new ones it needs),
 * maps, quests, dialogues, actions and abilities. Every stage returns definitions of the foundation
 * model. The result is a saga package, normalized and validated against the foundation and the sagas
 * it may reuse, and written to `src/content/sagas/`. The foundation never changes; spatial and
 * graphic authoring follow.
 *
 * A completion runs the same stages over an existing package, its `base`: the composition is the
 * base, and a stage runs only for a gap of the base or of the request `coverage`. A definition of the
 * base keeps every field it has; a stage only adds the fields it lacks, and the new offers of an action.
 *
 * The repair step corrects the findings the request names and each finding the stages added to the
 * base. It replaces the definitions of its scope ({@link repairScope}) it corrects, and adds the
 * definitions a correction needs; it changes no other definition.
 *
 * A generation is a state that each step advances: the theme, each stage, then the package. The
 * state is JSON, so a caller can store it after each step and resume a generation that stopped.
 *
 * @module src/generator/index.js
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AnthropicClient } from './anthropic-client.js';
import {
  CONTENT_ROOT,
  ContentError,
  createRegistry,
  definitionsOfKind,
  readFoundation,
  sagaBase,
} from '../foundation.js';
import {
  FOUNDATION_KINDS,
  KINDS,
  MOODS,
  isLabeled,
  kindOf,
  referenceEntries,
  referencesOf,
  standsInWorld,
} from '../schema/definitions.js';
import { readSagas } from '../validation/content.js';
import { effectiveRequest, loreText, requestProblems } from './options.js';
import {
  GENERATED_KINDS,
  SPACE_CONTEXTS,
  STAGES,
  STAGE_KINDS,
  SUBJECTS,
  TONES,
  actionCapabilitiesOf,
  buildCustomizationGuidance,
  buildNamingGuidance,
  buildOriginalityGuidance,
  buildStagePrompt,
  buildStageUser,
  buildTemporalDistortionGuidance,
  factionGuidance,
  foundationCatalog,
  pickRandom,
  resolveFactionContext,
  resolveSpaceContext,
  resolveTone,
} from './prompts.js';
import { normalizePackage, stageDefinitions, talkTargetsOf, validatePackage } from './package.js';
import { CONTRACT } from '../schema/contract.js';
import { canonicalJson } from '../validation/format.js';

/** The structured output of theme synthesis. */
const THEME_SCHEMA = Object.freeze({
  type: 'object',
  properties: { theme: { type: 'string' } },
  required: ['theme'],
  additionalProperties: false,
});

/**
 * Invent a distinct, lore-grounded saga theme. Variety is driven by a random world-first subject,
 * an explicit narrative tone and an entropy token. Confederations stay in the background unless
 * named, in which case they drive the saga.
 * @param {{chat:Function}} model - {@link modelOf}.
 * @param {string} lore - Base lore document text; the world foundation when empty.
 * @param {Object} params
 * @param {Object} params.registry - Foundation registry.
 * @param {string} [params.spaceContext]
 * @param {string} [params.tone]
 * @param {string} [params.factionContext]
 * @param {(line:string)=>void} params.log
 * @returns {Promise<{theme:string, spaceContext:string, tone:string, subject:string, factions:Object[]}>}
 */
async function synthesizeTheme(model, lore, { registry, spaceContext, tone, factionContext, log }) {
  const contextKey = resolveSpaceContext(spaceContext);
  const toneKey = resolveTone(tone);
  const subject = pickRandom(SUBJECTS);
  const factions = resolveFactionContext(factionContext, registry);

  const system = [
    'You are the lore-master of Cyberia. Using the BASE LORE below, invent ONE distinct, specific saga',
    'premise that lives inside this world. Make it novel and grounded — never a generic or repeated setup,',
    'and do NOT default to a "spaceship mission" or a war between confederations.',
    buildOriginalityGuidance(),
    buildTemporalDistortionGuidance(contextKey),
    'Return ONLY JSON: { "theme": string } where theme is 1-2 concrete, evocative sentences.',
    '',
    "CRITICAL — the saga's MAIN SUBJECT (what it is really about) is:",
    `${subject}.`,
    '',
    'CRITICAL — the premise MUST be set in this spatial context:',
    SPACE_CONTEXTS[contextKey],
    '',
    'CRITICAL — the premise MUST commit fully to this narrative type / tone:',
    TONES[toneKey],
    '',
    ...factionGuidance(factions, registry),
    '',
    'BASE LORE:',
    lore || foundationCatalog(registry, FOUNDATION_KINDS),
  ].join('\n');
  const user = [
    'Invent a fresh saga premise now, built around the MAIN SUBJECT above.',
    `Creative entropy token: ${crypto.randomBytes(4).toString('hex')}.`,
    'Honor the spatial context, narrative tone, subject and faction emphasis exactly, and choose an',
    'unexpected, lived-in corner of the lore.',
  ].join('\n');

  log(
    `Theme: subject="${subject}" | context=${contextKey} | tone=${toneKey} | ` +
      `factions=${factions.length ? factions.map(({ id }) => id).join(', ') : 'background'}`,
  );
  const res = await model.chat(
    { template: 'theme', purpose: CALL_PURPOSES.theme[0] },
    { system, user, schema: THEME_SCHEMA },
  );
  const theme = String(res.theme || '').trim();
  if (!theme) throw new Error('Theme synthesis returned an empty theme.');
  return { theme, spaceContext: contextKey, tone: toneKey, subject, factions };
}

/** The full definitions of the given ids a stage works with, without their art briefs. */
const fullDefinitions = (lookup, ids) =>
  [...new Set(ids)]
    .map(lookup)
    .filter(Boolean)
    .map((definition) => Object.fromEntries(Object.entries(definition).filter(([key]) => key !== 'artBrief')));

/**
 * The definitions of a package a repair may change: each target, each definition linked to a target
 * by a reference in either direction, and each map whose biome holds one of them, where a definition
 * gets its place in the world.
 * @param {Object} pkg
 * @param {string[]} targets - Definition ids of the package.
 * @returns {string[]}
 */
export function repairScope(pkg, targets) {
  const scope = new Set(targets);
  for (const definition of pkg.definitions) {
    const names = referenceEntries(definition).map(({ id }) => id);
    if (targets.includes(definition.id)) names.forEach((id) => scope.add(id));
    else if (names.some((id) => targets.includes(id))) scope.add(definition.id);
  }
  const biomes = new Set(pkg.definitions.filter(({ id }) => scope.has(id)).flatMap(({ locations = [] }) => locations));
  for (const { id, biome } of pkg.definitions) if (kindOf(id) === 'map' && biomes.has(biome)) scope.add(id);
  return pkg.definitions.map(({ id }) => id).filter((id) => scope.has(id));
}

/**
 * The world entities of the registry that give each item of `ids`: a node whose harvest yields it, or a
 * character that drops it. A saga reuses one by placing it on a map.
 */
function worldSources(registry, ids) {
  const sources = {};
  for (const definition of registry.definitions.values()) {
    if (!standsInWorld(definition)) continue;
    const given = [definition.harvest?.yields, ...(definition.entity?.drops ?? []).map(({ item }) => item)];
    for (const id of new Set(given.filter((item) => ids.includes(item))))
      (sources[id] ??= []).push({ id: definition.id, locations: definition.locations ?? [] });
  }
  return sources;
}

/** The findings of a package that its base does not have, as repair findings: what the stages added. */
function addedFindings(pkg, base, registry) {
  const key = ({ id, message }) => `${id}\n${message}`;
  const known = new Set(base ? validatePackage(normalizePackage(base, { registry }), registry).map(key) : []);
  return validatePackage(pkg, registry)
    .filter((finding) => !known.has(key(finding)))
    .map(({ id, message }) => ({ target: id, problem: message }));
}

/** The steps of a generation, in order: the theme, the six stages, the repair, then the package. */
export const GENERATION_STEPS = Object.freeze(['theme', ...STAGES, 'repair', 'package']);

/** The steps of a rework: the theme, the rework of the whole package, then the package. */
export const REWORK_STEPS = Object.freeze(['theme', 'rework', 'package']);

/** The steps of a repair: the correction of what the findings name, then the package. */
export const REPAIR_STEPS = Object.freeze(['repair', 'package']);

/** The steps of an addition: the content the moderator asks to add, then the package. */
export const ADDITION_STEPS = Object.freeze(['addition', 'package']);

/** What a rework asks for when the moderator gives no instruction. */
const DEFAULT_REWORK =
  'Bring the package in line with the rules and the runtime contract; keep its story and what is valid.';

/** What a request asks for: a rework, an addition, a repair of its findings alone, or a generation. */
const operationOf = (request) =>
  request.rework !== undefined
    ? 'rework'
    : request.addition !== undefined
      ? 'addition'
      : request.repair !== undefined && request.coverage === undefined
        ? 'repair'
        : 'generate';

const OPERATION_STEPS = Object.freeze({
  generate: GENERATION_STEPS,
  repair: REPAIR_STEPS,
  rework: REWORK_STEPS,
  addition: ADDITION_STEPS,
});

/** The steps a request runs. */
const stepsOf = (request) => OPERATION_STEPS[operationOf(request)];

/** What the model call of each step asks for: in a generation, then in a completion. */
const CALL_PURPOSES = Object.freeze({
  theme: ['Invent the saga premise from the lore'],
  composition: ['Compose the identity, characters and items of the saga'],
  maps: ['Compose the maps of the saga', 'Add the maps the saga lacks'],
  quests: ['Write the quests of the saga', 'Add quests with the objective types the saga lacks'],
  dialogues: ['Write the greetings and the quest talk', 'Add the greetings and the quest talk the saga lacks'],
  actions: [
    'Write the actions of the quest providers',
    'Add the action capabilities and the item sources the saga lacks',
  ],
  abilities: ['Give an ability to each item that bears one'],
  repair: ['Repair the definitions the checks name'],
  rework: ['Rework the package as the moderator asks'],
  addition: ['Add the content the moderator asks for'],
});

/** The ids or names a stage call completes, from the context the stage sends. */
const CALL_TARGETS = Object.freeze({
  maps: () => [],
  quests: (context) => context.missingObjectives ?? [],
  dialogues: (context) => [...context.characters, ...context.quests].map(({ id }) => id),
  actions: (context) => [...(context.missingCapabilities ?? []), ...(context.obtain ?? [])],
  abilities: (context) => context.items.map(({ id }) => id),
  repair: (context) => context.definitions.map(({ id }) => id),
});

/**
 * The model of one step: each call goes to `onCall` when it is sent, then again when it ends, with its
 * attempts, token usage, estimated cost, provider, model and stop reason; `call` holds the last one. A
 * call record names the prompt template and the digest of its system prompt, never the prompt itself.
 */
function modelOf(client, onCall) {
  let call = null;
  return {
    get call() {
      return call;
    },
    async chat({ template, purpose, targets = [] }, params) {
      call = {
        template,
        purpose,
        targets,
        promptDigest: crypto.createHash('sha256').update(params.system).digest('hex').slice(0, 12),
        sentAt: new Date().toISOString(),
      };
      onCall(call);
      try {
        const { answer, usage, cost, attempts, provider, model, stopReason } = await client.chatJson(params);
        call = { ...call, respondedAt: new Date().toISOString(), attempts, usage, cost, provider, model, stopReason };
        onCall(call);
        return answer;
      } catch (error) {
        call = { ...call, failedAt: new Date().toISOString(), attempts: error.attempts ?? 1 };
        if (error.usage) Object.assign(call, { usage: error.usage, cost: error.cost });
        onCall(call);
        throw error;
      }
    },
  };
}

/**
 * A generation that has run no step: what the moderator asks for. The values a request may take are
 * the options of `options.js`.
 * @param {Object} request
 * @param {string} [request.prompt] - Theme seed; synthesized from the lore when omitted.
 * @param {string} [request.loreSource] - The lore document of theme synthesis; the world foundation by default.
 * @param {{code?:string, name?:string, description?:string, color?:string}} [request.saga] - The identity the
 *   saga keeps.
 * @param {string[]} [request.reuse] - Ids of the foundation or of `sagas` the saga must use.
 * @param {string[]} [request.sagas] - Codes of the sagas whose definitions the saga may reuse.
 * @param {string} [request.spaceContext]
 * @param {string} [request.tone]
 * @param {string} [request.factionContext] - Comma-separated foundation faction slugs that drive the saga.
 * @param {string} [request.characterContext]
 * @param {string} [request.culturalExposure]
 * @param {{objectives?:string[], capabilities?:string[], obtain?:string[]}} [request.coverage] - What a
 *   completion adds: quests with these objective types, actions with these capabilities, and a source
 *   for each item id of `obtain`.
 * @param {Array<{target:string, problem:string, document?:string, evidence?:Object[]}>} [request.repair] -
 *   What a completion or a repair corrects: each finding with the id of the saga definition it names, the
 *   world document that may clear it instead (`<domain>:<code>`), and the world documents that run its
 *   definition now (`evidence`). Without `coverage`, the request is a repair of the base alone: no theme,
 *   no stage.
 * @param {{code:string, economyCode:string, documents:Object[], shared:Object}} [request.world] - The
 *   target world: each document as the store holds it (`stored`) and as the foundation defines it
 *   (`foundation`), and the economies other worlds run (`shared`). A repair, an addition and a rework
 *   read it and may draft its documents.
 * @param {string} [request.rework] - A rework: what the moderator asks the whole package to become.
 *   The rework returns the whole package, and may add, change or remove any definition of the saga.
 * @param {{instruction:string, findings:Object[]}} [request.addition] - An addition to the base: what
 *   the moderator asks to add, and the findings of the checks it must meet. It adds definitions and
 *   extends existing ones; it removes none and keeps the saga identity.
 * @param {string} [request.source] - In a rework without a base: the text of a package that does not
 *   parse as JSON.
 * @param {Object} [params]
 * @param {Object} [params.base] - The package a completion completes, or a rework reworks.
 * @param {string} [params.lore] - The lore text, instead of the document of `loreSource`.
 * @returns {{request:Object, steps:string[], done:string[]}} `request` is the {@link effectiveRequest} of
 *   an operation with a theme step, else the request as given;
 *   `steps` are every step in order; `done` the steps run.
 */
export const generationState = (request, { base, lore } = {}) => ({
  request: stepsOf(request).includes('theme') ? effectiveRequest(request) : request,
  ...(base && { base }),
  ...(lore !== undefined && { lore }),
  steps: [...stepsOf(request)],
  done: [],
});

/**
 * The next step of a generation, or null when every step is done.
 * @param {{request:Object, done:string[]}} state
 * @returns {string|null}
 */
export const nextStep = ({ request, done }) => stepsOf(request).find((step) => !done.includes(step)) ?? null;

/**
 * The registry a generation composes against: the foundation and the sagas it may reuse.
 * @param {string[]} [codes] - Saga codes.
 * @param {string} [root] - Content directory.
 * @returns {Object}
 * @throws {RangeError} When a code names no saga of the content.
 */
export function generationRegistry(codes = [], root = CONTENT_ROOT) {
  const registry = createRegistry(readFoundation(path.join(root, 'foundation')));
  const sagas = readSagas(root);
  const unknown = codes.filter((code) => !sagas.has(code));
  if (unknown.length > 0) throw new RangeError(`No saga ${unknown.join(', ')} in the content`);
  return sagaBase(registry, new Map(codes.map((code) => [code, sagas.get(code)])));
}

/** The saga identity of an answer: never a color, which only the moderator sets. */
const answeredIdentity = ({ color, ...identity } = {}) => identity;

const nonEmpty = (identity = {}) =>
  Object.fromEntries(Object.entries(identity).filter(([, value]) => typeof value === 'string' && value.trim()));

/** The theme, the lore and the guidance every stage shares. */
async function themeStep(state, { registry, model, log }) {
  const { request, base } = state;
  const problems = requestProblems(request, registry);
  if (problems.length > 0) throw new RangeError(`The request cannot run: ${problems.join('; ')}`);
  const unknown = (request.reuse ?? []).filter((id) => !registry.definitions.has(id));
  if (unknown.length > 0) throw new RangeError(`Unknown definitions to reuse: ${unknown.join(', ')}`);
  const lore = state.lore ?? loreText(request.loreSource);
  let facets;
  if (!request.prompt && !base && request.rework === undefined) {
    log('No prompt provided; synthesizing a distinct lore-grounded theme...');
    facets = await synthesizeTheme(model, lore, { registry, ...request, log });
    log(`Synthesized theme: "${facets.theme}"`);
  } else {
    // A prompt, the saga a completion completes, or the saga a rework reworks drives the theme.
    const saga = base?.saga ?? request.saga ?? {};
    facets = {
      theme: request.prompt || [saga.name, saga.description].filter(Boolean).join(': '),
      spaceContext: resolveSpaceContext(request.spaceContext),
      tone: resolveTone(request.tone),
      factions: resolveFactionContext(request.factionContext, registry),
      subject: '',
    };
    log(`Composing semantics from theme: "${facets.theme}"`);
  }
  const { theme, factions, ...kept } = facets;
  return {
    theme,
    lore,
    facets: { ...kept, factions: factions.map(({ id }) => id) },
    guidance: {
      naming: buildNamingGuidance(request),
      customization: buildCustomizationGuidance({
        spaceContextKey: facets.spaceContext,
        toneKey: facets.tone,
        factions,
        subject: facets.subject,
        registry,
      }),
      spaceContextKey: facets.spaceContext,
    },
  };
}

/**
 * What each stage after the composition reads, from the package so far. A stage whose context is
 * null has nothing to do. In a completion, `completion` holds the coverage the request names and
 * `baseOf` the definition the base holds for an id.
 */
const STAGE_CONTEXTS = {
  maps: ({ pkg, registry, selected, own, completion }) => {
    if (completion && (own('map').length > 0 || (pkg.places ?? []).length > 0)) return null;
    const entities = [...registry.definitions.values(), ...pkg.definitions].filter(standsInWorld);
    return {
      saga: pkg.saga,
      definitions: selected(),
      biomes: definitionsOfKind(registry, 'biome').map(({ id, name, region }) => ({
        id,
        name,
        entities: entities
          .filter(({ locations = [] }) => locations.includes(id) || locations.includes(region))
          .map((entity) => entity.id),
      })),
    };
  },
  quests: ({ selected, own, completion }) => {
    if (!completion) return { definitions: selected() };
    const objectives = completion.objectives ?? [];
    if (objectives.length === 0 && own('quest').length > 0) return null;
    return {
      definitions: selected(),
      quests: own('quest').map(({ id, provider, prerequisites, steps }) => ({
        id,
        provider,
        prerequisites,
        objectives: (steps ?? []).flatMap((step) => step.objectives ?? []),
      })),
      missingObjectives: objectives,
    };
  },
  dialogues: ({ own, lookup, completion, baseOf }) => {
    const characters = own('character').filter(({ id }) => !completion || !baseOf(id)?.greeting);
    const quests = own('quest').filter(
      (quest) => talkTargetsOf(quest).length > 0 && (!completion || !baseOf(quest.id)?.talk),
    );
    if (completion && characters.length === 0 && quests.length === 0) return null;
    return {
      characters: fullDefinitions(
        lookup,
        characters.map(({ id }) => id),
      ),
      quests,
    };
  },
  actions: ({ own, lookup, registry, selected, completion, baseOf }) => {
    const providers = [...new Set(own('quest').flatMap((quest) => [quest.provider, ...talkTargetsOf(quest)]))];
    const missingCapabilities = completion?.capabilities ?? [];
    const obtain = completion?.obtain ?? [];
    const unserved = own('action').filter(({ id }) => !baseOf(id));
    if (completion && missingCapabilities.length === 0 && obtain.length === 0 && unserved.length === 0) return null;
    const economy = registry.definitions.get(registry.baseline.economy);
    return {
      providers: fullDefinitions(lookup, providers),
      items: selected().filter(({ id }) => isLabeled(id)),
      currencies: definitionsOfKind(registry, 'currency').map(({ id, name }) => ({ id, name })),
      markets: definitionsOfKind(registry, 'market').map(({ id, name, scope, modes }) => ({ id, name, scope, modes })),
      economy: { id: economy.id, defaults: economy.defaults, items: economy.items ?? [] },
      ...(completion && {
        actions: own('action').map((action) => ({
          id: action.id,
          provider: action.provider,
          capabilities: actionCapabilitiesOf(action),
        })),
        missingCapabilities,
        obtain,
      }),
    };
  },
  abilities: ({ pkg, lookup, registry }) => {
    const bearers = pkg.definitions.filter(({ id, abilities }) => KINDS[kindOf(id)].fields.abilities && !abilities);
    if (bearers.length === 0) return null;
    return {
      items: fullDefinitions(
        lookup,
        bearers.map(({ id }) => id),
      ),
      abilities: definitionsOfKind(registry, 'ability'),
      effects: definitionsOfKind(registry, 'effect').map(({ id, name }) => ({ id, name })),
    };
  },
  repair: ({ pkg, base, lookup, registry, repair, world }) => {
    const own = new Set(pkg.definitions.map(({ id }) => id));
    // A finding a world draft clears needs no saga definition: the target world gives its context.
    const findings = [...repair, ...addedFindings(pkg, base, registry)].filter(
      ({ target, document }) => own.has(target) || (document && world),
    );
    if (findings.length === 0) return null;
    const scope = repairScope(pkg, [...new Set(findings.map(({ target }) => target).filter((id) => own.has(id)))]);
    const definitions = scope.map(lookup);
    const named = [...referencesOf(definitions)];
    const sources = worldSources(registry, named.filter(isLabeled));
    // A reference of a kind only the foundation defines can only name a definition the foundation holds.
    const unknownKinds = [
      ...new Set(named.filter((id) => !lookup(id) && FOUNDATION_KINDS.includes(kindOf(id))).map(kindOf)),
    ];
    return {
      findings: findings.map(({ target, problem, document, evidence }) => ({
        definition: target,
        problem,
        ...(document && { document }),
        ...(evidence?.length > 0 && { evidence }),
      })),
      definitions,
      dependencies: fullDefinitions(
        lookup,
        named.filter((id) => !scope.includes(id)),
      ),
      ...(unknownKinds.length > 0 && {
        foundation: Object.fromEntries(
          unknownKinds.map((kind) => [
            kind,
            definitionsOfKind(registry, kind).map(({ id, name, description }) => ({ id, name, description })),
          ]),
        ),
      }),
      ...(Object.keys(sources).length > 0 && { sources }),
      ...(world && { world }),
      contract: { market: CONTRACT.market, economy: CONTRACT.economy },
      moods: MOODS,
    };
  },
};

/** The world documents of an answer: each a market, an economy or the conf of the target world. */
const worldChanges = (answer) =>
  (Array.isArray(answer?.world) ? answer.world : [])
    .filter((entry) => ['market', 'economy', 'conf'].includes(entry?.domain) && typeof entry.code === 'string')
    .map(({ domain, code, data, reason }) => ({
      domain,
      code,
      data,
      reason: typeof reason === 'string' ? reason : '',
    }));

/**
 * The repair answer applied: each target becomes its corrected definition, each new definition joins
 * the package, and each world document of the answer becomes a draft when the request read the world.
 * A definition outside the scope of the repair keeps its place unchanged. Each finding the answer
 * cannot clear stays in `unresolved`, with its reason.
 */
function applyRepair(state, answer, targets, existing) {
  const corrected = new Map();
  const added = [];
  for (const entry of stageDefinitions(answer, { kinds: GENERATED_KINDS, existing })) {
    const id = String(entry.id).trim();
    if (!existing.has(id)) added.push(entry);
    else if (targets.includes(id)) corrected.set(id, { ...entry, id });
  }
  return {
    raw: {
      ...state.raw,
      definitions: [...state.raw.definitions.map((definition) => corrected.get(definition.id) ?? definition), ...added],
    },
    changed: [...corrected.keys()],
    drafts: state.request.world ? worldChanges(answer) : [],
    unresolved: (Array.isArray(answer?.unresolved) ? answer.unresolved : [])
      .filter((entry) => typeof entry?.definition === 'string' && typeof entry.reason === 'string')
      .map(({ definition, reason }) => ({ definition, reason })),
  };
}

/**
 * One stage: the model answers it, and the package takes the definitions of the kinds it creates.
 * The repair replaces the definitions of its scope it corrects.
 */
async function stageStep(stage, state, { registry, model, log }) {
  const { request, theme, guidance, lore, base } = state;
  const completion = base ? (request.coverage ?? {}) : null;
  const purposes = CALL_PURPOSES[stage];
  const label = stage === 'repair' ? 'repair' : `${STAGES.indexOf(stage) + 1}/${STAGES.length}: ${stage}`;
  const ask = ({ catalog = '', context } = {}) =>
    model.chat(
      {
        template: stage,
        purpose: purposes[completion ? purposes.length - 1 : 0],
        targets: context && CALL_TARGETS[stage] ? CALL_TARGETS[stage](context) : [],
      },
      {
        system: buildStagePrompt(stage, guidance, { completion: Boolean(completion) }),
        user: buildStageUser({ theme, lore, catalog, context }),
      },
    );
  log(`Stage ${label}`);
  if (stage === 'composition' && base) {
    log(`The saga ${base.saga.code} is the composition: the completion adds no definition here`);
    const { saga, places, definitions, references } = base;
    return { raw: { saga, places, definitions }, references };
  }
  if (stage === 'composition') {
    const identity = nonEmpty(request.saga);
    const fixed = Object.keys(identity).length > 0 || request.reuse?.length > 0;
    const answer = await ask({
      catalog: foundationCatalog(registry),
      context: fixed ? { saga: identity, reuse: request.reuse ?? [] } : undefined,
    });
    const raw = {
      saga: answer?.saga,
      definitions: stageDefinitions(answer, { kinds: STAGE_KINDS.composition, existing: new Set() }),
    };
    const pkg = normalizePackage(raw, { registry, theme });
    raw.saga = { ...answeredIdentity(pkg.saga), ...identity };
    const references = [
      ...(Array.isArray(answer?.references) ? answer.references : []),
      ...(request.reuse ?? []),
      ...pkg.references,
    ];
    return { raw, references: [...new Set(references)] };
  }
  const pkg = normalizePackage(state.raw, { registry, theme });
  const lookup = (id) => pkg.definitions.find((definition) => definition.id === id) ?? registry.definitions.get(id);
  const own = (kind) => pkg.definitions.filter(({ id }) => kindOf(id) === kind);
  const selected = () => fullDefinitions(lookup, [...state.references, ...pkg.definitions.map(({ id }) => id)]);
  const baseOf = (id) => base?.definitions.find((definition) => definition.id === id);
  const repair = base ? (request.repair ?? []) : [];
  const context = STAGE_CONTEXTS[stage]({
    pkg,
    base,
    registry,
    lookup,
    own,
    selected,
    completion,
    baseOf,
    repair,
    world: request.world,
  });
  if (!context) {
    log(`Stage ${label} — nothing needs it`);
    return {};
  }
  const existing = new Set(pkg.definitions.map(({ id }) => id));
  if (stage === 'repair')
    return applyRepair(
      state,
      await ask({ context }),
      context.definitions.map(({ id }) => id),
      existing,
    );
  const added = stageDefinitions(await ask({ context }), { kinds: STAGE_KINDS[stage], existing });
  return { raw: { ...state.raw, definitions: [...state.raw.definitions, ...added] } };
}

/**
 * The repair of the base as it is: the definitions the findings name are corrected, a new definition
 * joins only when a correction needs it, and the saga identity and every other definition stay.
 */
async function repairStep(state, context) {
  const { saga, places, definitions, references } = state.base;
  const seeded = { ...state, raw: { saga, places, definitions }, references };
  return { raw: seeded.raw, references, ...(await stageStep('repair', seeded, context)) };
}

/**
 * The rework: the model answers the whole package the moderator asks for, from the package it
 * reworks, or from the text of a package that does not parse. Each definition it leaves out is
 * removed, and each world document of the answer becomes a draft. The saga keeps its code and color.
 */
async function reworkStep(state, { registry, model, log }) {
  const { request, theme, guidance, lore, base } = state;
  const identity = nonEmpty(base?.saga ?? request.saga);
  log('Stage rework');
  const answer = await model.chat(
    { template: 'rework', purpose: CALL_PURPOSES.rework[0], targets: (base?.definitions ?? []).map(({ id }) => id) },
    {
      system: buildStagePrompt('rework', guidance),
      user: buildStageUser({
        theme,
        lore,
        catalog: foundationCatalog(registry),
        context: {
          instruction: request.rework || DEFAULT_REWORK,
          saga: identity,
          ...(base ? { package: base } : { source: request.source ?? '' }),
          ...(request.world && { world: request.world }),
          contract: { market: CONTRACT.market, economy: CONTRACT.economy },
          moods: MOODS,
        },
      }),
    },
  );
  const definitions = stageDefinitions(answer, { kinds: GENERATED_KINDS, existing: new Set() });
  const before = new Map((base?.definitions ?? []).map((definition) => [definition.id, definition]));
  const after = new Set(definitions.map(({ id }) => String(id).trim()));
  return {
    raw: {
      saga: {
        ...answeredIdentity(answer?.saga ?? {}),
        ...(identity.code && { code: identity.code }),
        ...(identity.color && { color: identity.color }),
      },
      places: answer?.places,
      definitions,
    },
    changed: definitions
      .filter(
        (definition) =>
          before.has(definition.id) && JSON.stringify(before.get(definition.id)) !== JSON.stringify(definition),
      )
      .map(({ id }) => id),
    removed: [...before.keys()].filter((id) => !after.has(id)),
    drafts: worldChanges(answer),
  };
}

/**
 * The addition: the model answers the definitions it adds and the existing definitions it extends to
 * connect them, from the whole base. The base keeps its identity and every definition the answer
 * leaves out; an answered definition with an id of the base replaces it. A world document of the
 * answer becomes a draft, and each conflict the answer names stays in the state for the review.
 */
async function additionStep(state, { registry, model, log }) {
  const { request, base } = state;
  const { instruction, findings } = request.addition;
  log('Stage addition');
  const answer = await model.chat(
    { template: 'addition', purpose: CALL_PURPOSES.addition[0], targets: findings.map(({ key }) => key) },
    {
      system: buildStagePrompt('addition'),
      user: buildStageUser({
        catalog: foundationCatalog(registry),
        context: {
          instruction,
          findings,
          package: base,
          ...(request.world && { world: request.world }),
          contract: { market: CONTRACT.market, economy: CONTRACT.economy },
          moods: MOODS,
        },
      }),
    },
  );
  const existing = new Set(base.definitions.map(({ id }) => id));
  const answered = new Map(
    stageDefinitions(answer, { kinds: GENERATED_KINDS, existing }).map((entry) => [
      String(entry.id).trim(),
      { ...entry, id: String(entry.id).trim() },
    ]),
  );
  const changed = base.definitions
    .filter(
      (definition) =>
        answered.has(definition.id) && JSON.stringify(answered.get(definition.id)) !== JSON.stringify(definition),
    )
    .map(({ id }) => id);
  return {
    raw: {
      saga: base.saga,
      places: base.places,
      definitions: [
        ...base.definitions.map((definition) => answered.get(definition.id) ?? definition),
        ...[...answered.values()].filter(({ id }) => !existing.has(id)),
      ],
    },
    references: base.references,
    changed,
    drafts: worldChanges(answer),
    conflicts: (Array.isArray(answer?.conflicts) ? answer.conflicts : [])
      .filter((entry) => typeof entry?.definition === 'string' && typeof entry.conflict === 'string')
      .map(({ definition, conflict, resolution }) => ({
        definition,
        conflict,
        resolution: typeof resolution === 'string' ? resolution : '',
      })),
  };
}

/**
 * Runs the next step of a generation. A step reads only the state and the registry, so a step that
 * fails runs again from the same state, and the steps done before it never run again. The next state
 * holds `call`: the model call of the step with the definition ids it added and changed, or null.
 * @param {Object} state - {@link generationState}, or the state a step returned.
 * @param {Object} params
 * @param {Object} params.registry - {@link generationRegistry}.
 * @param {AnthropicClient} params.client
 * @param {(line:string)=>void} [params.log]
 * @param {(call:Object)=>void} [params.onCall] - Takes each model call before it is sent: its
 *   `template`, `purpose`, `targets`, `promptDigest` and `sentAt`.
 * @returns {Promise<Object>} The next state. After the `package` step it holds `package` and `findings`.
 * @throws {RangeError} When the request cannot run; a retry meets the same refusal.
 */
export async function runStep(state, { registry, client, log = console.log, onCall = () => {} }) {
  const step = nextStep(state);
  if (!step) return state;
  const model = modelOf(client, onCall);
  let result;
  if (step === 'theme') result = await themeStep(state, { registry, model, log });
  else if (step === 'rework') result = await reworkStep(state, { registry, model, log });
  else if (step === 'addition') result = await additionStep(state, { registry, model, log });
  else if (step === 'repair' && operationOf(state.request) === 'repair')
    result = await repairStep(state, { registry, model, log });
  else if (step === 'package') {
    const pkg = normalizePackage(state.raw, { registry, theme: state.theme });
    log(`Normalized: saga=${pkg.saga.code} references=${pkg.references.length} definitions=${pkg.definitions.length}`);
    result = { package: pkg, findings: validatePackage(pkg, registry) };
  } else result = await stageStep(step, state, { registry, model, log });
  const { changed = [], removed = [], ...next } = result;
  const before = new Set((state.raw?.definitions ?? state.base?.definitions ?? []).map(({ id }) => id));
  const added = (next.raw?.definitions ?? []).map(({ id }) => id).filter((id) => !before.has(id));
  return {
    ...state,
    ...next,
    call: model.call && { ...model.call, added, changed, ...(removed.length > 0 && { removed }) },
    steps: [...stepsOf(state.request)],
    done: [...state.done, step],
  };
}

/**
 * Full pipeline: theme → staged composition → normalize → validate → write.
 *
 * An invalid package is written too, so a human can fix it; the call then fails with its findings.
 * @param {Object} params - The request of {@link generationState}, and:
 * @param {string} [params.lorePath] - Lore document for theme synthesis; the world foundation by default.
 * @param {string} [params.apiKey]
 * @param {string} [params.out] - Package file; `src/content/sagas/<saga-code>.json` by default.
 * @param {boolean} [params.dryRun=false] - Validate without writing.
 * @param {AnthropicClient} [params.client]
 * @param {(line:string)=>void} [params.log]
 * @returns {Promise<{pkg:Object, file:string|null}>}
 * @throws {ContentError} When the package has findings.
 */
export async function generateSaga({ lorePath, apiKey, out, dryRun = false, log = console.log, client, ...request }) {
  const registry = generationRegistry(request.sagas);
  client ??= new AnthropicClient({ apiKey, log });
  let state = generationState(request, lorePath ? { lore: fs.readFileSync(path.resolve(lorePath), 'utf8') } : {});
  while (nextStep(state)) state = await runStep(state, { registry, client, log });
  const { package: pkg, findings } = state;
  let file = null;
  if (!dryRun) {
    file = path.resolve(out || path.join(CONTENT_ROOT, 'sagas', `${pkg.saga.code}.json`));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, canonicalJson(pkg));
    log(`Package written to ${file}`);
  }
  if (findings.length > 0) throw new ContentError(findings);
  return { pkg, file };
}

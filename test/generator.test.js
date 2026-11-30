import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContentError } from '../src/foundation.js';
import {
  GENERATION_STEPS,
  generateSaga,
  generationRegistry,
  generationState,
  nextStep,
  repairScope,
  runStep,
} from '../src/generator/index.js';
import { AnthropicClient, PRICING, costOf, retryAfterOf } from '../src/generator/anthropic-client.js';
import { FOUNDATION_LORE, effectiveRequest, generatorOptions, requestProblems } from '../src/generator/options.js';
import { ACTION_CAPABILITY_FIELDS, actionCapabilitiesOf } from '../src/generator/prompts.js';
import { CONTRACT } from '../src/schema/contract.js';
import { canonicalJson } from '../src/validation/format.js';
import { brief } from './fixtures.js';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cyberia-generator-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

// What each stage of the model answers, keyed by the stage its system prompt names.
const answers = () => ({
  composition: {
    saga: { code: 'relay-watch', name: 'Relay Watch', description: 'A relay goes quiet.' },
    references: ['character.drift-merchant', 'biome.ash-wastes'],
    definitions: [
      {
        id: 'weapon.relay-rifle',
        name: 'Relay Rifle',
        description: 'A rifle built from a relay mast.',
        role: 'The weapon of the saga.',
        artBrief: brief,
        objectLayer: { itemType: 'weapon', stats: { effect: 7 } },
      },
    ],
  },
  maps: {
    definitions: [
      {
        id: 'map.relay-camp',
        name: 'Relay Camp',
        description: 'A camp by the relay.',
        role: 'The hub of the saga.',
        biome: 'biome.ash-wastes',
        composition: [
          { entity: 'floor.ash-crust', count: 1 },
          { entity: 'character.ash-raider', count: 3 },
        ],
      },
    ],
  },
  quests: {
    definitions: [
      {
        id: 'quest.relay-first',
        name: 'Relay First',
        description: 'Talk to the merchant.',
        role: 'The first quest of the saga.',
        provider: 'character.drift-merchant',
        steps: [
          {
            id: 'ask',
            description: 'Ask the merchant.',
            objectives: [{ type: 'talk', target: 'character.drift-merchant', quantity: 1 }],
          },
        ],
        rewards: [{ item: 'weapon.relay-rifle', quantity: 1 }],
      },
    ],
  },
  dialogues: { definitions: [{ id: 'quest.relay-first', talk: [{ text: 'The relay went quiet at dusk.' }] }] },
  actions: {
    definitions: [
      {
        id: 'action.relay-stall',
        name: 'Relay Stall',
        description: 'The merchant sells relay parts.',
        role: 'Offers the relay quest.',
        provider: 'character.drift-merchant',
        shop: [{ item: 'weapon.relay-rifle', price: 'currency.coin', quantity: 30 }],
      },
    ],
  },
  abilities: { definitions: [{ id: 'weapon.relay-rifle', abilities: ['ability.pulse-shot'] }] },
});

/** A model double: no network, no engine. It records every prompt it receives. */
const stubClient = (edit = () => {}) => {
  const stages = answers();
  edit(stages);
  const prompts = [];
  return {
    prompts,
    chatJson: async ({ system, user }) => {
      prompts.push({ system, user });
      const stage = system.match(/STAGE: (\w+)/)?.[1];
      return {
        answer: stage ? stages[stage] : { theme: 'A relay keeper waits in the ash wastes.' },
        usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
        cost: { usd: 0.004, pricing: 'test' },
        attempts: 1,
        provider: 'anthropic',
        model: 'claude-haiku-5-5',
        stopReason: 'end_turn',
      };
    },
  };
};

const log = () => {};

describe('saga generation', () => {
  it('composes, normalizes, validates and writes a package without the engine', async () => {
    const out = path.join(scratch, 'relay-watch.json');
    const { pkg, file } = await generateSaga({ prompt: 'A relay keeper', out, client: stubClient(), log });
    expect(file).toBe(out);
    expect(fs.readFileSync(out, 'utf8')).toBe(canonicalJson(pkg));
    expect(pkg.saga.code).toBe('relay-watch');
    expect(pkg.definitions.map(({ id }) => id)).toEqual([
      'action.relay-stall',
      'map.relay-camp',
      'quest.relay-first',
      'weapon.relay-rifle',
    ]);
    expect(pkg.definitions.find(({ id }) => id === 'weapon.relay-rifle').abilities).toEqual(['ability.pulse-shot']);
    expect(pkg.definitions.find(({ id }) => id === 'quest.relay-first').talk).toEqual([
      { text: 'The relay went quiet at dusk.' },
    ]);
    expect(pkg.references).toEqual(expect.arrayContaining(['character.drift-merchant', 'biome.ash-wastes']));
  });

  it('reads the compact foundation index once, then the full definitions each stage works with', async () => {
    const client = stubClient();
    await generateSaga({ prompt: 'A relay keeper', dryRun: true, client, log });
    const stage = (name) => client.prompts.find(({ system }) => system.includes(`STAGE: ${name}.`)).user;
    expect(stage('composition')).toContain('CYBERIA FOUNDATION (reuse these ids):');
    expect(stage('maps')).not.toContain('CYBERIA FOUNDATION');
    expect(stage('maps')).toContain('"id":"character.drift-merchant"');
    expect(stage('maps')).toContain('"voice":');
    expect(stage('maps')).not.toContain('"artBrief"');
    expect(stage('maps')).toMatch(
      /"id":"biome\.ash-wastes","name":"Ash Wastes","entities":\[[^\]]*"character\.ash-raider"/,
    );
    expect(stage('actions')).toContain('"providers":[{"id":"character.drift-merchant"');
  });

  it('gives the actions stage every capability, the markets and the economy policy', async () => {
    const client = stubClient();
    await generateSaga({ prompt: 'A relay keeper', dryRun: true, client, log });
    const { system, user } = client.prompts.find((prompt) => prompt.system.includes('STAGE: actions.'));
    for (const field of ['shop', 'recipes', 'storageSlots', 'buyback', 'burn', 'market'])
      expect(system).toContain(`- ${field}`);
    expect(user).toContain('"markets":[{"id":"market.frontier-exchange"');
    expect(user).toContain('"economy":{"id":"economy.standard","defaults":{');
  });

  it('runs as steps over a JSON state that resumes after a failed stage', async () => {
    const registry = generationRegistry();
    const client = stubClient();
    let failed = false;
    const flaky = {
      prompts: client.prompts,
      chatJson: async (params) => {
        if (!failed && params.system.includes('STAGE: quests.')) {
          failed = true;
          throw new Error('The LLM answered 503');
        }
        return client.chatJson(params);
      },
    };
    let state = generationState({ prompt: 'A relay keeper' });
    const done = [];
    while (nextStep(state)) {
      const step = nextStep(state);
      try {
        state = JSON.parse(JSON.stringify(await runStep(state, { registry, client: flaky, log })));
        done.push(step);
      } catch (error) {
        expect([step, error.message]).toEqual(['quests', 'The LLM answered 503']);
      }
    }
    expect(done).toEqual(GENERATION_STEPS);
    expect(client.prompts.filter(({ system }) => system.includes('STAGE: composition.'))).toHaveLength(1);
    expect(state.findings).toEqual([]);
    const { pkg } = await generateSaga({ prompt: 'A relay keeper', dryRun: true, client: stubClient(), log });
    expect(state.package).toEqual(pkg);
  });

  it('keeps the badge color of the request, and never a color of the model', async () => {
    const painted = () => stubClient((stages) => Object.assign(stages.composition.saga, { color: '#ffffff' }));
    const request = { prompt: 'A relay keeper', dryRun: true, log };
    const { pkg } = await generateSaga({ ...request, saga: { color: '#1A2B3C' }, client: painted() });
    expect(pkg.saga.color).toBe('#1a2b3c');
    expect((await generateSaga({ ...request, client: painted() })).pkg.saga).not.toHaveProperty('color');
  });

  it('announces each model call before it is sent and records its answer and the definitions it added', async () => {
    const registry = generationRegistry();
    const client = stubClient();
    const announced = [];
    let state = generationState({ prompt: 'A relay keeper' });
    const calls = {};
    while (nextStep(state)) {
      const step = nextStep(state);
      state = await runStep(state, {
        registry,
        client: {
          chatJson: async (params) => {
            expect(announced.at(-1)).toMatchObject({ template: step, sentAt: expect.any(String) });
            return client.chatJson(params);
          },
        },
        log,
        onCall: (call) => announced.push(call),
      });
      calls[step] = state.call;
    }
    expect(calls.theme).toBeNull();
    expect(calls.package).toBeNull();
    expect(calls.composition).toMatchObject({
      template: 'composition',
      purpose: 'Compose the identity, characters and items of the saga',
      targets: [],
      promptDigest: expect.stringMatching(/^[0-9a-f]{12}$/),
      respondedAt: expect.any(String),
      attempts: 1,
      usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
      cost: { usd: 0.004, pricing: 'test' },
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      stopReason: 'end_turn',
      added: expect.arrayContaining(['weapon.relay-rifle']),
      changed: [],
    });
    expect(calls.repair).toBeNull();
    expect(calls.abilities).toMatchObject({ targets: ['weapon.relay-rifle'], added: [] });
    const sent = announced.filter(({ respondedAt }) => !respondedAt);
    expect(announced.filter(({ respondedAt }) => respondedAt)).toHaveLength(sent.length);
    expect(sent.map(({ template }) => template)).toEqual([
      'composition',
      'maps',
      'quests',
      'dialogues',
      'actions',
      'abilities',
    ]);
  });

  it('names the gaps a completion call adds', async () => {
    const base = (await generateSaga({ prompt: 'A relay keeper', dryRun: true, client: stubClient(), log })).pkg;
    const announced = [];
    let state = generationState({ coverage: { objectives: ['kill'] } }, { base });
    while (nextStep(state))
      state = await runStep(state, {
        registry: generationRegistry(),
        client: stubClient(),
        log,
        onCall: (call) => announced.push(call),
      });
    expect(announced.filter(({ respondedAt }) => !respondedAt)).toEqual([
      expect.objectContaining({
        template: 'quests',
        purpose: 'Add quests with the objective types the saga lacks',
        targets: ['kill'],
      }),
    ]);
  });

  it('reworks the whole package as the moderator asks: it may add, change and remove definitions, and keeps the code and color', async () => {
    const base = (await generateSaga({ prompt: 'A relay keeper', dryRun: true, client: stubClient(), log })).pkg;
    base.saga.color = '#1a2b3c';
    const kept = base.definitions.filter(({ id }) => id !== 'quest.relay-first');
    const rifle = kept.find(({ id }) => id === 'weapon.relay-rifle');
    const client = stubClient((stages) => {
      stages.rework = {
        saga: {
          code: 'renamed',
          name: 'Relay Watch Reworked',
          description: 'The relay speaks again.',
          color: '#ffffff',
        },
        definitions: kept.map((definition) =>
          definition.id === rifle.id ? { ...definition, description: 'A rifle tuned to the relay.' } : definition,
        ),
        world: [{ domain: 'conf', code: 'relay-watch', data: { economyCode: 'relay-watch' }, reason: 'own economy' }],
      };
    });
    const announced = [];
    const world = { code: 'relay-watch', economyCode: 'standard', documents: [], shared: { economies: [] } };
    let state = generationState({ rework: 'Drop the first quest and retune the rifle', world }, { base });
    expect(state.steps).toEqual(['theme', 'rework', 'package']);
    while (nextStep(state))
      state = await runStep(state, {
        registry: generationRegistry(),
        client,
        log,
        onCall: (call) => announced.push(call),
      });
    expect(state.package.saga).toEqual({
      code: 'relay-watch',
      name: 'Relay Watch Reworked',
      description: 'The relay speaks again.',
      color: '#1a2b3c',
    });
    expect(state.package.definitions.map(({ id }) => id)).not.toContain('quest.relay-first');
    expect(state.package.definitions.find(({ id }) => id === rifle.id).description).toBe('A rifle tuned to the relay.');
    expect(announced.filter(({ respondedAt }) => respondedAt)).toEqual([
      expect.objectContaining({ template: 'rework', purpose: 'Rework the package as the moderator asks' }),
    ]);
    const rework = client.prompts.find(({ system }) => system.includes('STAGE: rework.'));
    expect(rework.user).toContain('"instruction":"Drop the first quest and retune the rifle"');
    expect(rework.user).toContain('"package":');
    expect(rework.user).toContain('"world":{"code":"relay-watch"');
    expect(rework.system).toContain('WORLD DOCUMENTS');
    expect(state.drafts).toEqual([
      { domain: 'conf', code: 'relay-watch', data: { economyCode: 'relay-watch' }, reason: 'own economy' },
    ]);
  });

  it('reworks the text of a package that does not parse into a package of the saga it names', async () => {
    const client = stubClient((stages) => {
      stages.rework = { saga: { name: 'Relay Watch' }, definitions: answers().composition.definitions };
    });
    let state = generationState({
      rework: '',
      source: '{ "saga": { "code": "relay-watch" ',
      saga: { code: 'relay-watch' },
    });
    while (nextStep(state)) state = await runStep(state, { registry: generationRegistry(), client, log });
    expect(state.package.saga.code).toBe('relay-watch');
    const rework = client.prompts.find(({ system }) => system.includes('STAGE: rework.')).user;
    expect(rework).toContain('"source":"{ \\"saga\\": { \\"code\\": \\"relay-watch\\" "');
    expect(rework).toContain('Bring the package in line with the rules and the runtime contract');
  });

  it('keeps the identity the moderator fixes and names what to reuse', async () => {
    const client = stubClient();
    const { pkg } = await generateSaga({
      prompt: 'A relay keeper',
      saga: { code: 'signal-watch', name: 'Signal Watch' },
      reuse: ['weapon.hatchet'],
      dryRun: true,
      client,
      log,
    });
    expect(pkg.saga).toEqual({ code: 'signal-watch', name: 'Signal Watch', description: 'A relay goes quiet.' });
    expect(client.prompts.find(({ system }) => system.includes('STAGE: composition.')).user).toContain(
      '{"saga":{"code":"signal-watch","name":"Signal Watch"},"reuse":["weapon.hatchet"]}',
    );
  });

  it('refuses a request that names an unknown definition or saga', async () => {
    const state = generationState({ prompt: 'A relay keeper', reuse: ['weapon.nothing'] });
    await expect(runStep(state, { registry: generationRegistry(), client: stubClient(), log })).rejects.toThrow(
      new RangeError('Unknown definitions to reuse: weapon.nothing'),
    );
    expect(() => generationRegistry(['no-saga'])).toThrow(new RangeError('No saga no-saga in the content'));
  });

  it('writes nothing on a dry run', async () => {
    const { pkg, file } = await generateSaga({ prompt: 'A relay keeper', dryRun: true, client: stubClient(), log });
    expect(file).toBe(null);
    expect(pkg.definitions.some(({ id }) => id === 'quest.relay-first')).toBe(true);
  });

  it('synthesizes a theme from the world foundation when no prompt or lore is given', async () => {
    const client = stubClient();
    await generateSaga({ dryRun: true, client, log });
    expect(client.prompts[0].system).toContain('BASE LORE:');
    expect(client.prompts[0].system).toMatch(/region\.\S+ — /);
    expect(client.prompts[1].user).toContain('Theme seed: A relay keeper waits in the ash wastes.');
  });

  it('takes from each stage only the kinds it creates, and fields for definitions the saga holds', async () => {
    const client = stubClient((stages) => {
      stages.maps.definitions.push({ id: 'quest.stray', name: 'Stray', steps: [] });
      stages.dialogues.definitions.push(
        { id: 'quest.relay-ghost', talk: [{ text: 'No quest asked for this.' }] },
        { id: 'character.nobody', greeting: [{ text: 'No one wrote me.' }] },
      );
    });
    const { pkg } = await generateSaga({ prompt: 'A relay keeper', dryRun: true, client, log });
    const ids = pkg.definitions.map(({ id }) => id);
    expect(ids).toContain('quest.relay-first');
    expect(ids).not.toContain('quest.stray');
    expect(ids).not.toContain('quest.relay-ghost');
    expect(ids).not.toContain('character.nobody');
    expect(pkg.definitions.find(({ id }) => id === 'quest.relay-first').talk).toEqual([
      { text: 'The relay went quiet at dusk.' },
    ]);
  });

  it('reports a quest without steps as a finding rather than failing mid-generation', async () => {
    const client = stubClient((stages) => {
      delete stages.quests.definitions[0].steps;
    });
    const error = await generateSaga({ prompt: 'A relay keeper', dryRun: true, client, log }).catch((caught) => caught);
    expect(error).toBeInstanceOf(ContentError);
    expect(error.findings.some(({ id }) => id === 'quest.relay-first')).toBe(true);
  });

  it('writes an invalid package for a human to fix, then fails with its findings', async () => {
    const out = path.join(scratch, 'broken.json');
    const client = stubClient((stages) => {
      stages.quests.definitions[0].provider = 'character.nobody';
    });
    const error = await generateSaga({ prompt: 'A relay keeper', out, client, log }).catch((caught) => caught);
    expect(error).toBeInstanceOf(ContentError);
    expect(error.findings).toContainEqual({
      id: 'quest.relay-first',
      message: 'provider names unknown definition character.nobody',
      reference: { id: 'character.nobody', kind: 'character', foundationOnly: false },
    });
    expect(fs.existsSync(out)).toBe(true);
  });
});

describe('generation options', () => {
  const registry = generationRegistry();

  it('offers the defaults, each accepted value and the lore, and no LLM setting', () => {
    const options = generatorOptions(registry);
    expect(options.defaults).toEqual({ loreSource: 'foundation' });
    expect(Object.keys(options)).not.toEqual(expect.arrayContaining(['models']));
    expect(options.contract).toMatch(/^[0-9a-f]{64}$/);
    expect(options.spaceContexts).toEqual(['physical', 'mixed', 'hyperspace']);
    expect(options.tones).toEqual(['adventure', 'politics', 'tragic', 'comedy']);
    expect(options.culturalExposures).toEqual(['cosmopolitan', 'local']);
    expect(options.characterPools).toContain('mutagen_clans');
    expect(options.factions.map(({ id }) => id)).toContain('nova-republic');
    expect(options.lore[0]).toEqual({ id: FOUNDATION_LORE, name: 'World foundation' });
  });

  it('accepts an empty request and every offered value', () => {
    expect(requestProblems({}, registry)).toEqual([]);
    expect(
      requestProblems(
        {
          spaceContext: 'mixed',
          tone: 'comedy',
          culturalExposure: 'local',
          characterContext: 'mutagen_clans,low_level_synthetics',
          factionContext: 'nova,zenith-empire',
          loreSource: 'foundation',
        },
        registry,
      ),
    ).toEqual([]);
  });

  it('refuses a value no option takes, and any LLM setting', () => {
    expect(
      requestProblems(
        {
          model: 'any-model',
          thinkingLevel: 'low',
          temperature: 2.5,
          tone: 'epic',
          characterContext: 'nobody_pool',
          factionContext: 'mars',
          loreSource: '../../etc/passwd',
        },
        registry,
      ),
    ).toEqual([
      'a request does not take model, thinkingLevel, temperature',
      'tone is one of adventure, politics, tragic, comedy',
      'loreSource is one of foundation',
      'characterContext names no pool nobody_pool',
      'factionContext names no confederation mars',
    ]);
  });

  it('fails a generation whose request takes a refused value before any model call', async () => {
    const client = stubClient();
    const state = generationState({ prompt: 'A relay keeper', model: 'any-model' });
    await expect(runStep(state, { registry, client, log })).rejects.toThrow(
      new RangeError('The request cannot run: a request does not take model'),
    );
    expect(client.prompts).toEqual([]);
  });

  it('freezes one draw of each option a request leaves empty, and keeps each value it sets', () => {
    const options = generatorOptions(registry);
    const effective = effectiveRequest({ prompt: 'A relay keeper', tone: 'tragic' });
    expect(effective).toMatchObject({ prompt: 'A relay keeper', loreSource: 'foundation', tone: 'tragic' });
    expect(options.spaceContexts).toContain(effective.spaceContext);
    expect(options.culturalExposures).toContain(effective.culturalExposure);
    expect(effective.characterContext.split(',').every((pool) => options.characterPools.includes(pool))).toBe(true);
    expect(effective).not.toHaveProperty('factionContext');
    expect(effectiveRequest(effective)).toEqual(effective);
    expect(generationState(effective).request).toEqual(effective);
    expect(requestProblems(effective, registry)).toEqual([]);
  });

  it('names a field of the action definition for every capability of the runtime contract', () => {
    for (const id of CONTRACT.actionCapabilities)
      expect(Boolean(ACTION_CAPABILITY_FIELDS[id]) || ['talk', 'quest-talk'].includes(id)).toBe(true);
    expect(actionCapabilitiesOf({ shop: [{}], recipes: [], storageSlots: 8, market: { market: 'market.x' } })).toEqual([
      'shop',
      'storage',
      'market',
    ]);
  });

  it('gives each stage the lore text of the state', async () => {
    const client = stubClient();
    let state = generationState({ prompt: 'A relay keeper' }, { lore: 'The relays sing at night.' });
    while (nextStep(state)) state = await runStep(state, { registry, client, log });
    expect(client.prompts.every(({ user }) => user.includes('The relays sing at night.'))).toBe(true);
  });
});

describe('saga completion', () => {
  const registry = generationRegistry();
  /** The package of a full generation: the base a completion completes. */
  const basePackage = async () =>
    (await generateSaga({ prompt: 'A relay keeper', dryRun: true, client: stubClient(), log })).pkg;
  const complete = async (base, coverage, edit) => {
    const client = stubClient(edit);
    let state = generationState({ coverage }, { base });
    while (nextStep(state)) state = JSON.parse(JSON.stringify(await runStep(state, { registry, client, log })));
    const stages = client.prompts.map(({ system }) => system.match(/STAGE: (\w+)/)?.[1]);
    return { state, stages, prompts: client.prompts };
  };

  it('asks the model nothing for a saga with no gap, and keeps the package as it is', async () => {
    const base = await basePackage();
    const { state, stages } = await complete(base, {});
    expect(stages).toEqual([]);
    expect(state.findings).toEqual([]);
    expect(state.package).toEqual(base);
  });

  it('adds quests for a missing objective type, and capabilities and offers to an action that keeps what it holds', async () => {
    const base = await basePackage();
    const { state, stages, prompts } = await complete(
      base,
      { objectives: ['kill'], capabilities: ['craft', 'storage'], obtain: ['weapon.relay-rifle'] },
      (answers) => {
        answers.quests.definitions = [
          {
            id: 'quest.raider-sweep',
            name: 'Raider Sweep',
            description: 'Drive the raiders off.',
            role: 'The second quest.',
            provider: 'character.drift-merchant',
            prerequisites: ['quest.relay-first'],
            steps: [
              {
                id: 'sweep',
                description: 'Defeat the raiders.',
                objectives: [{ type: 'kill', target: 'character.ash-raider', quantity: 3 }],
              },
            ],
          },
        ];
        answers.actions.definitions = [
          {
            id: 'action.relay-stall',
            shop: [
              { item: 'weapon.relay-rifle', price: 'currency.coin', quantity: 30 },
              { item: 'weapon.hatchet', price: 'currency.coin', quantity: 1 },
            ],
            recipes: [
              {
                outputs: [{ item: 'weapon.relay-rifle', quantity: 1 }],
                ingredients: [{ item: 'weapon.hatchet', quantity: 2 }],
              },
            ],
            storageSlots: 12,
          },
        ];
      },
    );
    expect(stages).toEqual(['quests', 'actions']);
    const quests = prompts.find(({ system }) => system.includes('STAGE: quests.'));
    expect(quests.system).toContain('COMPLETION: the saga exists');
    expect(quests.user).toContain('"missingObjectives":["kill"]');
    const actions = prompts.find(({ system }) => system.includes('STAGE: actions.'));
    expect(actions.user).toContain('"missingCapabilities":["craft","storage"]');
    expect(actions.user).toContain('"capabilities":["shop"]');
    expect(actions.system).toContain('An existing action keeps what it offers');
    expect(state.findings).toEqual([]);
    const definition = (id) => state.package.definitions.find((entry) => entry.id === id);
    expect(definition('quest.raider-sweep').prerequisites).toEqual(['quest.relay-first']);
    expect(definition('quest.relay-first').unlocks).toEqual(['quest.raider-sweep']);
    const stall = definition('action.relay-stall');
    expect(stall.shop).toEqual([
      ...base.definitions.find(({ id }) => id === 'action.relay-stall').shop,
      { item: 'weapon.hatchet', price: 'currency.coin', quantity: 1 },
    ]);
    expect(stall.recipes[0].outputs).toEqual([{ item: 'weapon.relay-rifle', quantity: 1 }]);
    expect(stall.storageSlots).toBe(12);
    for (const before of base.definitions.filter(({ id }) => id !== 'action.relay-stall' && id !== 'quest.relay-first'))
      expect(definition(before.id)).toEqual(before);
  });

  it('repairs only the definitions of its scope, with no theme and the saga identity kept, and records each change', async () => {
    const base = await basePackage();
    const stall = base.definitions.find(({ id }) => id === 'action.relay-stall');
    const scope = repairScope(base, ['action.relay-stall']);
    const outside = base.definitions.find(({ id }) => !scope.includes(id));
    expect(scope).toEqual(expect.arrayContaining(['action.relay-stall', 'weapon.relay-rifle']));
    const announced = [];
    const client = stubClient((answers) => {
      answers.repair = {
        definitions: [
          { ...stall, storageSlots: 6 },
          { ...base.definitions.find(({ id }) => id === 'weapon.relay-rifle'), name: 'Changed Rifle' },
          { ...outside, name: 'Changed Outside' },
        ],
        unresolved: [{ definition: 'action.relay-stall', reason: 'The economy owns the buyback rule' }, { reason: 3 }],
      };
    });
    let state = generationState(
      {
        repair: [
          {
            target: 'action.relay-stall',
            problem: 'buyback of weapon.hatchet: the economy refuses it',
            evidence: [{ source: 'snapshot', text: 'The action relay-stall of the instance snapshot relay names it' }],
          },
        ],
      },
      { base },
    );
    while (nextStep(state))
      state = await runStep(state, { registry, client, log, onCall: (call) => announced.push(call) });
    expect(state.done).toEqual(['repair', 'package']);
    expect(client.prompts).toHaveLength(1);
    const [repair] = client.prompts;
    expect(repair.system).toContain('Make the smallest change that clears each finding');
    expect(repair.user).not.toContain('Theme seed');
    expect(repair.user).toContain(
      '"findings":[{"definition":"action.relay-stall","problem":"buyback of weapon.hatchet',
    );
    expect(repair.user).toContain('"dependencies":[{"id":"character.drift-merchant"');
    expect(repair.user).toContain('"evidence":[{"source":"snapshot","text":"The action relay-stall');
    expect(repair.system).toContain('"unresolved"');
    expect(repair.user).toContain('"moods":[');
    expect(announced.filter(({ respondedAt }) => !respondedAt)).toEqual([
      expect.objectContaining({
        template: 'repair',
        purpose: 'Repair the definitions the checks name',
        targets: scope,
      }),
    ]);
    expect(state.findings).toEqual([]);
    const definition = (id) => state.package.definitions.find((entry) => entry.id === id);
    expect(definition('action.relay-stall').storageSlots).toBe(6);
    expect(definition('weapon.relay-rifle').name).toBe('Changed Rifle');
    expect(definition(outside.id)).toEqual(outside);
    expect(state.unresolved).toEqual([
      { definition: 'action.relay-stall', reason: 'The economy owns the buyback rule' },
    ]);
    expect(state.package.saga).toEqual(base.saga);
    expect(state.package.definitions.map(({ id }) => id)).toEqual(base.definitions.map(({ id }) => id));
  });

  it('adds content to the base with no theme and no narrative guidance, extends what it connects, and removes nothing', async () => {
    const base = await basePackage();
    const stall = base.definitions.find(({ id }) => id === 'action.relay-stall');
    const rifle = base.definitions.find(({ id }) => id === 'weapon.relay-rifle');
    const salvage = { ...rifle, id: 'weapon.relay-carbine', name: 'Relay Carbine' };
    const client = stubClient((answers) => {
      answers.addition = {
        saga: { code: 'renamed', name: 'Renamed' },
        definitions: [{ ...stall, storageSlots: 9 }, salvage, { id: 'region.elsewhere', name: 'Elsewhere' }],
        conflicts: [
          { definition: 'quest.relay-first', conflict: 'It ends the chain', resolution: 'A new quest follows it' },
          { bad: true },
        ],
      };
    });
    const finding = { key: 'coverage:capability:storage', level: 'warning', message: 'Recommended: storage' };
    let state = generationState(
      { addition: { instruction: 'Add a second rifle and a bigger locker', findings: [finding] } },
      { base },
    );
    const added = await runStep(state, { registry, client, log });
    expect(added.call).toMatchObject({
      template: 'addition',
      added: ['weapon.relay-carbine'],
      changed: ['action.relay-stall'],
    });
    expect(added.call.removed).toBeUndefined();
    state = await runStep(added, { registry, client, log });
    expect(state.done).toEqual(['addition', 'package']);
    expect(client.prompts).toHaveLength(1);
    const [prompt] = client.prompts;
    expect(prompt.system).toContain('STAGE: addition');
    expect(prompt.system).not.toContain('ORIGINALITY');
    expect(prompt.system).toContain('never remove a definition');
    expect(prompt.user).not.toContain('Theme seed');
    expect(state.request).not.toHaveProperty('loreSource');
    expect(prompt.user).toContain('"instruction":"Add a second rifle and a bigger locker"');
    expect(prompt.user).toContain('"key":"coverage:capability:storage"');
    expect(state.package.saga).toEqual(base.saga);
    const ids = state.package.definitions.map(({ id }) => id);
    expect(ids).toEqual(expect.arrayContaining([...base.definitions.map(({ id }) => id), 'weapon.relay-carbine']));
    expect(ids).not.toContain('region.elsewhere');
    expect(state.package.definitions.find(({ id }) => id === 'action.relay-stall').storageSlots).toBe(9);
    expect(state.conflicts).toEqual([
      { definition: 'quest.relay-first', conflict: 'It ends the chain', resolution: 'A new quest follows it' },
    ]);
  });

  it('scopes a repair to the definitions linked to its targets and the maps of their biomes', () => {
    const pkg = {
      definitions: [
        {
          id: 'resource.sap-vial',
          locations: ['biome.violet-strata'],
          artBrief: { matches: ['resource.sap-vial-empty'] },
        },
        {
          id: 'resource.sap-vial-empty',
          locations: ['biome.violet-strata'],
          artBrief: { matches: ['resource.sap-vial'] },
        },
        { id: 'map.foliage', biome: 'biome.violet-strata', composition: [] },
        { id: 'map.outpost', biome: 'biome.frontier', composition: [] },
        { id: 'quest.survey', steps: [] },
      ],
    };
    expect(repairScope(pkg, ['resource.sap-vial-empty'])).toEqual([
      'resource.sap-vial',
      'resource.sap-vial-empty',
      'map.foliage',
    ]);
  });

  it('teaches each stage that writes entities how they become their entity-type defaults', async () => {
    const base = await basePackage();
    const client = stubClient((answers) => {
      answers.repair = { definitions: [] };
    });
    let state = generationState({ repair: [{ target: 'action.relay-stall', problem: 'x' }] }, { base });
    while (nextStep(state)) state = await runStep(state, { registry, client, log });
    const [repair] = client.prompts;
    for (const field of ['liveItemIds', 'deadItemIds', 'dropItemIds', 'inventoryItemsIds', 'entity.behavior'])
      expect(repair.system).toContain(field);
    expect(repair.system).toContain('a resource stands in the world only as a node');
    expect(repair.system).toContain(`obstacle ${CONTRACT.entityBehaviors.obstacle.join(' | ')}`);
    expect(repair.system).toContain('never remove it');
  });

  it('names a market the foundation holds for an unknown one, reads the target world and drafts its world documents', async () => {
    const base = await basePackage();
    const stall = base.definitions.find(({ id }) => id === 'action.relay-stall');
    const broken = {
      ...stall,
      market: {
        market: 'market.nowhere-exchange',
        selection: 'items',
        items: ['weapon.relay-rifle'],
        listingModes: ['fixed'],
      },
    };
    const pkg = {
      ...base,
      definitions: base.definitions.map((definition) => (definition === stall ? broken : definition)),
    };
    const corrected = { ...broken, market: { ...broken.market, market: 'market.frontier-exchange' } };
    const client = stubClient((answers) => {
      answers.repair = {
        definitions: [corrected],
        world: [{ domain: 'economy', code: 'relay-watch', data: { code: 'relay-watch' }, reason: 'allow the rifle' }],
      };
    });
    const world = {
      code: 'relay-watch',
      economyCode: 'standard',
      documents: [{ domain: 'economy', code: 'standard', stored: null, foundation: { code: 'standard' } }],
      shared: { economies: ['standard'] },
    };
    let state = generationState(
      {
        repair: [
          {
            target: 'action.relay-stall',
            problem: 'market.market names unknown definition market.nowhere-exchange',
            document: 'economy:standard',
          },
        ],
        world,
      },
      { base: pkg },
    );
    while (nextStep(state)) state = await runStep(state, { registry, client, log });
    const repair = client.prompts.find(({ system }) => system.includes('STAGE: repair.'));
    expect(repair.system).toContain('WORLD DOCUMENTS');
    expect(repair.user).toContain('"document":"economy:standard"');
    expect(repair.user).toContain('"foundation":{"market":[{"id":"market.frontier-exchange"');
    expect(repair.user).toContain('"world":{"code":"relay-watch"');
    expect(state.drafts).toEqual([
      { domain: 'economy', code: 'relay-watch', data: { code: 'relay-watch' }, reason: 'allow the rifle' },
    ]);
    expect(state.package.definitions.find(({ id }) => id === 'action.relay-stall').market.market).toBe(
      'market.frontier-exchange',
    );
  });

  it('gives the repair the world entities of other sources that give an item, to place before it defines one', async () => {
    const base = await basePackage();
    const stall = base.definitions.find(({ id }) => id === 'action.relay-stall');
    stall.recipes = [
      {
        outputs: [{ item: 'weapon.relay-rifle', quantity: 1 }],
        ingredients: [{ item: 'resource.rustbark-log', quantity: 2 }],
      },
    ];
    const client = stubClient();
    let state = generationState(
      { repair: [{ target: 'action.relay-stall', problem: 'rustbark-log: no source' }] },
      { base },
    );
    while (nextStep(state)) state = await runStep(state, { registry, client, log });
    const [repair] = client.prompts;
    expect(repair.system).toContain('context.sources lists, for each item the definitions name');
    expect(repair.user).toMatch(/"sources":\{[^}]*"resource\.rustbark-log":\[[^\]]*"id":"tree\.rustbark"/);
  });

  it('skips the repair of a finding on a definition the saga does not hold', async () => {
    const base = await basePackage();
    const client = stubClient();
    let state = generationState({ repair: [{ target: 'weapon.hatchet', problem: 'foundation' }] }, { base });
    while (nextStep(state)) state = await runStep(state, { registry, client, log });
    expect(client.prompts).toEqual([]);
    expect(state.package).toEqual(base);
  });

  it('repairs each content finding its stages made, and no finding of the base the request leaves out', async () => {
    const client = stubClient((stages) => {
      const [quest] = stages.quests.definitions;
      stages.repair = {
        definitions: [structuredClone(quest)],
        world: [{ domain: 'economy', code: 'relay-watch', data: { code: 'relay-watch' }, reason: 'unread' }],
      };
      quest.steps[0].objectives[0].target = 'character.relay-ghost';
    });
    let generated = generationState({ prompt: 'A relay keeper' });
    while (nextStep(generated)) generated = await runStep(generated, { registry, client, log });
    expect(generated.findings).toEqual([]);
    expect(generated.drafts).toEqual([]);
    const pkg = generated.package;
    const repair = client.prompts.find(({ system }) => system.includes('STAGE: repair.'));
    expect(repair.user).toContain(
      '"problem":"steps[0].objectives[0].target names unknown definition character.relay-ghost"',
    );
    expect(pkg.definitions.find(({ id }) => id === 'quest.relay-first').steps[0].objectives[0].target).toBe(
      'character.drift-merchant',
    );

    const base = structuredClone(pkg);
    base.definitions.find(({ id }) => id === 'quest.relay-first').steps[0].objectives[0].target =
      'character.relay-ghost';
    const asked = stubClient();
    let state = generationState({ repair: [{ target: 'action.relay-stall', problem: 'x' }] }, { base });
    while (nextStep(state)) state = await runStep(state, { registry, client: asked, log });
    expect(asked.prompts[0].user).not.toContain('names unknown definition');
  });
});

describe('the LLM client', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });
  const answer = (status, body, headers = {}) => ({
    ok: status < 300,
    status,
    headers: new Headers(headers),
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  });
  const message = (text, extra = {}) =>
    answer(200, {
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text },
      ],
      usage: { input_tokens: 1000, output_tokens: 400, cache_read_input_tokens: 2000 },
      ...extra,
    });
  /** A client whose API answers each entry of `script` in turn, and the requests it sent. */
  const scripted = (script) => {
    const sent = [];
    const send = vi.fn(async (url, init) => {
      sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      const next = script.shift();
      if (next instanceof Error) throw next;
      return next;
    });
    return { client: new AnthropicClient({ apiKey: 'test-key', log, fetch: send }), sent };
  };
  const ask = async (client, params = {}) => {
    vi.useFakeTimers();
    const settled = client.chatJson({ system: 'S', user: 'U', ...params }).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await vi.runAllTimersAsync();
    return await settled;
  };

  it('sends one request on the fixed model and effort, with the key only in its header and no sampling setting', async () => {
    const { client, sent } = scripted([message('{"ok":true}')]);
    expect((await ask(client)).value).toEqual({
      answer: { ok: true },
      usage: { inputTokens: 1000, outputTokens: 400, cacheReadTokens: 2000, cacheWriteTokens: 0 },
      cost: { usd: 0.00032, pricing: PRICING.version },
      attempts: 1,
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      stopReason: 'end_turn',
    });
    const [{ url, headers, body }] = sent;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(headers).toMatchObject({ 'x-api-key': 'test-key', 'anthropic-version': '2026-10-21' });
    expect(body).toEqual({
      model: 'claude-haiku-5-5',
      max_tokens: 64000,
      system: 'S',
      messages: [{ role: 'user', content: 'U' }],
      output_config: { effort: 'high' },
    });
  });

  it('asks for structured output when a call gives its schema', async () => {
    const schema = {
      type: 'object',
      properties: { theme: { type: 'string' } },
      required: ['theme'],
      additionalProperties: false,
    };
    const { client, sent } = scripted([message('{"theme":"A relay"}')]);
    expect((await ask(client, { schema })).value.answer).toEqual({ theme: 'A relay' });
    expect(sent[0].body.output_config).toEqual({ effort: 'high', format: { type: 'json_schema', schema } });
  });

  it('retries a 429 after its retry-after, a 529, a lost connection and an answer that is not JSON', async () => {
    const lost = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    const { client, sent } = scripted([
      answer(429, { error: { type: 'rate_limit_error', message: 'slow down' } }, { 'retry-after': '7' }),
      answer(529, { error: { type: 'overloaded_error', message: 'busy' } }),
      message('{"ok":true}'),
    ]);
    expect((await ask(client)).value).toMatchObject({ answer: { ok: true }, attempts: 3 });
    expect(sent).toHaveLength(3);
    const flaky = scripted([lost, message('not json'), message('```json\n{"ok":1}\n```')]);
    expect((await ask(flaky.client)).value).toMatchObject({
      answer: { ok: 1 },
      attempts: 3,
      usage: { inputTokens: 2000, outputTokens: 800 },
    });
    expect(retryAfterOf(new Headers({ 'retry-after': '900' }))).toBe(60000);
    expect(retryAfterOf(new Headers())).toBeUndefined();
  });

  it('fails a refused request at once, and a transient failure after two retries', async () => {
    const refused = scripted([answer(401, { error: { type: 'authentication_error', message: 'invalid x-api-key' } })]);
    const { error } = await ask(refused.client);
    expect(error).toMatchObject({
      permanent: true,
      message: 'The LLM answered 401 authentication_error: invalid x-api-key',
    });
    expect(refused.sent).toHaveLength(1);
    const busy = scripted([answer(503, {}), answer(503, {}), answer(503, {})]);
    expect((await ask(busy.client)).error).toMatchObject({ permanent: false, message: 'The LLM answered 503' });
    expect(busy.sent).toHaveLength(3);
  });

  it('fails a timeout, a declined request and a cut answer without a retry, for its caller to decide', async () => {
    const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    for (const [reply, text] of [
      [timeout, 'The LLM request timed out after 600 s'],
      [
        message('', { stop_reason: 'refusal', stop_details: { category: 'cyber' } }),
        'The LLM declined the request (cyber)',
      ],
      [message('{"definitions":[', { stop_reason: 'max_tokens' }), 'The LLM answer reached its output limit'],
    ]) {
      const { client, sent } = scripted([reply]);
      expect((await ask(client)).error).toMatchObject({
        permanent: false,
        transient: false,
        message: text,
        attempts: 1,
        usage: { inputTokens: reply instanceof Error ? 0 : 1000 },
      });
      expect(sent).toHaveLength(1);
    }
  });

  it('sends to the endpoint ANTHROPIC_BASE_URL names, and estimates each answer on the card of its prompt length', () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:9/proxy/');
    expect(new AnthropicClient({ apiKey: 'k', log }).url).toBe('http://127.0.0.1:9/proxy/v1/messages');
    const short = { input_tokens: 60000, cache_read_input_tokens: 40000, output_tokens: 1000 };
    const long = { input_tokens: 60001, cache_read_input_tokens: 40000, output_tokens: 1000 };
    expect(costOf([short])).toEqual({ usd: 0.0069, pricing: PRICING.version });
    expect(costOf([long])).toEqual({ usd: 0.034501, pricing: PRICING.version });
    expect(costOf([short, long]).usd).toBe(0.041401);
  });

  it('refuses to start without ANTHROPIC_API_KEY, as a request that cannot run', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    expect(() => new AnthropicClient({ log })).toThrow(/^ANTHROPIC_API_KEY is not set/);
    try {
      new AnthropicClient({ log });
    } catch (error) {
      expect(error.permanent).toBe(true);
    }
  });
});

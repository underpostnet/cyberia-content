# Graph Report - cyberia-content  (2026-11-28)

## Corpus Check
- 19 files · ~31,592 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 319 nodes · 959 edges · 13 communities
- Extraction: 99% EXTRACTED · 1% INFERRED · 0% AMBIGUOUS · INFERRED: 10 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `8aa52d47`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- prompts.js
- schema/definitions.js
- content.js
- compiler.js
- validation/definitions.js
- synthesizeTheme
- package.js
- validation/procedural.js
- anthropic-client.js
- options.js
- index.js
- content.js
- stageStep

## God Nodes (most connected - your core abstractions)
1. `kindOf()` - 43 edges
2. `slugOf()` - 38 edges
3. `checkDefinition()` - 20 edges
4. `compileDefinitions()` - 19 edges
5. `readContent()` - 18 edges
6. `compileSaga()` - 16 edges
7. `isLabeled()` - 16 edges
8. `normalizePackage()` - 14 edges
9. `validateDefinitions()` - 14 edges
10. `runStep()` - 13 edges

## Surprising Connections (you probably didn't know these)
- `readProcedural()` --indirect_call--> `slugOf()`  [INFERRED]
  src/procedural.js → src/schema/definitions.js
- `summonedEntityOf()` --calls--> `skillLogicOf()`  [EXTRACTED]
  src/compiler.js → src/schema/contract.js
- `compileDefinitions()` --calls--> `validateStats()`  [EXTRACTED]
  src/compiler.js → src/schema/contract.js
- `compileDefinitions()` --indirect_call--> `standsInWorld()`  [INFERRED]
  src/compiler.js → src/schema/definitions.js
- `compileFoundation()` --calls--> `slugOf()`  [EXTRACTED]
  src/compiler.js → src/schema/definitions.js

## Import Cycles
- None detected.

## Communities (13 total, 0 thin omitted)

### Community 0 - "prompts.js"
Cohesion: 0.11
Nodes (17): ACTION_CAPABILITY_FIELDS, actionCapabilitiesOf(), buildCustomizationGuidance(), COMPLETION_PROMPTS, definitionGuide(), describeFields(), describeSpec(), factionGuidance() (+9 more)

### Community 1 - "schema/definitions.js"
Cohesion: 0.07
Nodes (39): repairScope(), abilities, ART_BRIEF_FIELDS, artBrief(), behaviorsOf(), boolean(), bounded(), CHARACTER_ARCHETYPES (+31 more)

### Community 2 - "content.js"
Cohesion: 0.11
Nodes (26): compileFoundation(), defaultKey(), FAMILIES, IGNORED_SAGAS, ignoredSagas(), sagaCodeOf(), CONTENT_ROOT, ARTIFACT_SCHEMA_VERSION (+18 more)

### Community 3 - "compiler.js"
Cohesion: 0.14
Nodes (39): compileBaseline(), compileContext(), compileDefinitions(), compileSaga(), dialogues(), economyDocument(), entityRow(), entitySignature() (+31 more)

### Community 4 - "validation/definitions.js"
Cohesion: 0.15
Nodes (31): CONTRACT, CONTRACT_FILE, ENTITY_TYPES, isActivable(), isCarried(), isHeld(), skillLogicOf(), validateStats() (+23 more)

### Community 5 - "synthesizeTheme"
Cohesion: 0.36
Nodes (11): synthesizeTheme(), themeStep(), effectiveRequest(), buildNamingGuidance(), pickRandom(), resolveCharacterContext(), resolveCulturalExposure(), resolveFactionContext() (+3 more)

### Community 6 - "package.js"
Cohesion: 0.21
Nodes (21): asArray(), completeInteractions(), isPlainObject(), nonEmpty(), normalizeDefinition(), normalizeFields(), normalizeObjectLayer(), normalizePackage() (+13 more)

### Community 7 - "validation/procedural.js"
Cohesion: 0.22
Nodes (16): readProcedural(), readTemplates(), COLOR_PATTERN, SLUG_PATTERN, checkDirections(), checkFrame(), checkIdentity(), checkRoles() (+8 more)

### Community 8 - "anthropic-client.js"
Cohesion: 0.29
Nodes (9): answerOf(), AnthropicClient, costOf(), failure(), parseJson(), PRICING, REQUEST_TIMEOUT_MS, retryAfterOf() (+1 more)

### Community 9 - "options.js"
Cohesion: 0.14
Nodes (16): definitionsOfKind(), confederationsOf(), contractDigest(), FOUNDATION_LORE, GENERATOR_DEFAULTS, generatorOptions(), LORE_DIR, loreSources() (+8 more)

### Community 10 - "index.js"
Cohesion: 0.13
Nodes (21): ADDITION_STEPS, CALL_PURPOSES, CALL_TARGETS, generateSaga(), GENERATION_STEPS, generationState(), modelOf(), nextStep() (+13 more)

### Community 11 - "content.js"
Cohesion: 0.25
Nodes (21): createRegistry(), readFoundation(), sagaBase(), generationRegistry(), walletProblem(), checkPackage(), economyFindings(), entriesOf() (+13 more)

### Community 12 - "stageStep"
Cohesion: 0.25
Nodes (14): additionStep(), applyRepair(), fullDefinitions(), nonEmpty(), repairStep(), reworkStep(), stageStep(), worldChanges() (+6 more)

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `kindOf()` connect `compiler.js` to `prompts.js`, `schema/definitions.js`, `validation/definitions.js`, `package.js`, `validation/procedural.js`, `options.js`, `index.js`, `content.js`, `stageStep`?**
  _High betweenness centrality (0.092) - this node is a cross-community bridge._
- **Are the 4 inferred relationships involving `compileDefinitions()` (e.g. with `economyDocument()` and `itemStack()`) actually correct?**
  _`compileDefinitions()` has 4 INFERRED edges - model-reasoned connections that need verification._
- **Should `prompts.js` be split into smaller, more focused modules?**
  _Cohesion score 0.10822510822510822 - nodes in this community are weakly interconnected._
- **Why does `slugOf()` connect `compiler.js` to `prompts.js`, `schema/definitions.js`, `content.js`, `validation/definitions.js`, `synthesizeTheme`, `package.js`, `validation/procedural.js`, `options.js`?**
  _High betweenness centrality (0.080) - this node is a cross-community bridge._
- **Should `schema/definitions.js` be split into smaller, more focused modules?**
  _Cohesion score 0.06659619450317125 - nodes in this community are weakly interconnected._
- **Why does `AnthropicClient` connect `anthropic-client.js` to `index.js`?**
  _High betweenness centrality (0.018) - this node is a cross-community bridge._
- **Should `content.js` be split into smaller, more focused modules?**
  _Cohesion score 0.10810810810810811 - nodes in this community are weakly interconnected._
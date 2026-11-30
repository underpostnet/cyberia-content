# Graph Report - cyberia-content  (2026-11-30)

## Corpus Check
- 19 files · ~32,281 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 325 nodes · 979 edges · 13 communities
- Extraction: 99% EXTRACTED · 1% INFERRED · 0% AMBIGUOUS · INFERRED: 10 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `a31e741e`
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
- runStep
- content.js
- index.js

## God Nodes (most connected - your core abstractions)
1. `kindOf()` - 45 edges
2. `slugOf()` - 39 edges
3. `checkDefinition()` - 20 edges
4. `compileDefinitions()` - 19 edges
5. `normalizePackage()` - 19 edges
6. `isLabeled()` - 18 edges
7. `readContent()` - 18 edges
8. `compileSaga()` - 16 edges
9. `validateDefinitions()` - 14 edges
10. `stageStep()` - 13 edges

## Surprising Connections (you probably didn't know these)
- `normalizePackage()` --indirect_call--> `isLabeled()`  [INFERRED]
  src/generator/package.js → src/schema/definitions.js
- `readProcedural()` --indirect_call--> `slugOf()`  [INFERRED]
  src/procedural.js → src/schema/definitions.js
- `skinOf()` --calls--> `kindOf()`  [EXTRACTED]
  src/compiler.js → src/schema/definitions.js
- `labelOf()` --calls--> `kindOf()`  [EXTRACTED]
  src/compiler.js → src/schema/definitions.js
- `entityTypeDefault()` --calls--> `kindOf()`  [EXTRACTED]
  src/compiler.js → src/schema/definitions.js

## Import Cycles
- None detected.

## Communities (13 total, 0 thin omitted)

### Community 0 - "prompts.js"
Cohesion: 0.10
Nodes (20): ACTION_CAPABILITY_FIELDS, buildCustomizationGuidance(), COMPLETION_PROMPTS, confederations(), definitionGuide(), describeFields(), describeSpec(), factionGuidance() (+12 more)

### Community 1 - "schema/definitions.js"
Cohesion: 0.07
Nodes (38): abilities, ART_BRIEF_FIELDS, artBrief(), behaviorsOf(), boolean(), bounded(), CATEGORIES, CHARACTER_ARCHETYPES (+30 more)

### Community 2 - "content.js"
Cohesion: 0.11
Nodes (22): FAMILIES, IGNORED_SAGAS, ignoredSagas(), sagaCodeOf(), ARTIFACT_SCHEMA_VERSION, artifactManifest(), PACKAGE_ROOT, writeArtifact() (+14 more)

### Community 3 - "compiler.js"
Cohesion: 0.18
Nodes (30): compileBaseline(), compileContext(), compileDefinitions(), compileFoundation(), compileSaga(), defaultKey(), dialogues(), economyDocument() (+22 more)

### Community 4 - "validation/definitions.js"
Cohesion: 0.17
Nodes (30): CONTRACT, ENTITY_TYPES, isActivable(), isCarried(), isHeld(), skillLogicOf(), validateStats(), aType() (+22 more)

### Community 5 - "synthesizeTheme"
Cohesion: 0.36
Nodes (11): synthesizeTheme(), themeStep(), effectiveRequest(), buildNamingGuidance(), pickRandom(), resolveCharacterContext(), resolveCulturalExposure(), resolveFactionContext() (+3 more)

### Community 6 - "package.js"
Cohesion: 0.14
Nodes (34): addedFindings(), repairScope(), asArray(), completeInteractions(), isPlainObject(), locateMapsByBiome(), mergeDefinitions(), nonEmpty() (+26 more)

### Community 7 - "validation/procedural.js"
Cohesion: 0.20
Nodes (17): readProcedural(), readTemplates(), COLOR_PATTERN, SLUG_PATTERN, checkDirections(), checkFrame(), checkIdentity(), checkRoles() (+9 more)

### Community 8 - "anthropic-client.js"
Cohesion: 0.29
Nodes (9): answerOf(), AnthropicClient, costOf(), failure(), parseJson(), PRICING, REQUEST_TIMEOUT_MS, retryAfterOf() (+1 more)

### Community 9 - "options.js"
Cohesion: 0.16
Nodes (14): confederationsOf(), contractDigest(), FOUNDATION_LORE, GENERATOR_DEFAULTS, generatorOptions(), LORE_DIR, loreSources(), loreText() (+6 more)

### Community 10 - "runStep"
Cohesion: 0.48
Nodes (7): generateSaga(), generationState(), modelOf(), nextStep(), operationOf(), runStep(), stepsOf()

### Community 11 - "content.js"
Cohesion: 0.19
Nodes (27): CONTENT_ROOT, createRegistry(), extendRegistry(), foundationFindings(), indexRegistry(), readFoundation(), readJson(), sagaBase() (+19 more)

### Community 12 - "index.js"
Cohesion: 0.13
Nodes (28): definitionsOfKind(), ADDITION_STEPS, additionStep(), answeredIdentity(), applyRepair(), CALL_PURPOSES, CALL_TARGETS, fullDefinitions() (+20 more)

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `kindOf()` connect `package.js` to `prompts.js`, `schema/definitions.js`, `compiler.js`, `validation/definitions.js`, `validation/procedural.js`, `content.js`, `index.js`?**
  _High betweenness centrality (0.096) - this node is a cross-community bridge._
- **Are the 4 inferred relationships involving `compileDefinitions()` (e.g. with `economyDocument()` and `itemStack()`) actually correct?**
  _`compileDefinitions()` has 4 INFERRED edges - model-reasoned connections that need verification._
- **Should `prompts.js` be split into smaller, more focused modules?**
  _Cohesion score 0.09666666666666666 - nodes in this community are weakly interconnected._
- **Why does `slugOf()` connect `compiler.js` to `prompts.js`, `schema/definitions.js`, `content.js`, `validation/definitions.js`, `synthesizeTheme`, `package.js`, `validation/procedural.js`, `options.js`, `content.js`?**
  _High betweenness centrality (0.081) - this node is a cross-community bridge._
- **Should `schema/definitions.js` be split into smaller, more focused modules?**
  _Cohesion score 0.0664451827242525 - nodes in this community are weakly interconnected._
- **Why does `AnthropicClient` connect `anthropic-client.js` to `runStep`, `index.js`?**
  _High betweenness centrality (0.018) - this node is a cross-community bridge._
- **Should `content.js` be split into smaller, more focused modules?**
  _Cohesion score 0.1140819964349376 - nodes in this community are weakly interconnected._
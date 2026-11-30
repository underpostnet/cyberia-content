#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import dotenv from 'dotenv';
import { ignoredSagas } from '../src/config.js';
import { CONTENT_ROOT } from '../src/foundation.js';
import { AnthropicClient } from '../src/generator/anthropic-client.js';
import { generateSaga, generationRegistry, generationState, nextStep, runStep } from '../src/generator/index.js';
import { generatorOptions, requestProblems } from '../src/generator/options.js';
import {
  PACKAGE_ROOT,
  artifactContent,
  artifactManifest,
  sourceRevision,
  writeArtifact,
} from '../src/packaging/build.js';
import { sagaInstanceBackup, writeInstanceBackup } from '../src/saga-instance.js';
import { checkPackage, migratePackage, readContent } from '../src/validation/content.js';
import { canonicalJson, formatContent } from '../src/validation/format.js';

const { version } = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
const program = new Command();
program
  .name('cyberia-content')
  .description('Cyberia content: validate, generate and build the versioned content artifact.')
  .version(version)
  .option('--env-file <path>', 'read environment variables from this file instead of ./.env');
program.addHelpCommand(false);

// ./.env is where ANTHROPIC_API_KEY lives. A variable already in the environment wins.
program.hook('preAction', () => {
  const { envFile } = program.opts();
  const file = path.resolve(envFile ?? '.env');
  if (fs.existsSync(file)) dotenv.config({ path: file, override: false, quiet: true });
  else if (envFile) throw new Error(`Environment file not found: ${file}`);
});

const fail = (findings) => {
  for (const { id, message } of findings) console.error(`${id}: ${message}`);
  process.exit(1);
};

program
  .command('validate')
  .option('--fix', 'rewrite each content JSON file in canonical form first')
  .description('Validate the content: canonical form, foundation, procedural templates, sagas and instances')
  .action((options) => {
    if (options.fix) for (const file of formatContent(CONTENT_ROOT)) console.log(`Rewrote ${file}`);
    const { findings, registry, sagas, instances, procedural } = readContent();
    if (findings.length > 0) fail(findings);
    console.log(
      `Content ${version} is valid: ${registry.definitions.size} definitions, ${sagas.size} saga(s), ` +
        `${instances.length} instance(s), ${procedural.templates.length} genesis template(s), ` +
        `${procedural.palettes.length} palette(s)`,
    );
    for (const { code, file, present } of ignoredSagas(CONTENT_ROOT))
      console.log(
        present
          ? `Ignored saga ${code}: ${file} parses; it is not checked, built or imported`
          : `Ignored saga ${code}: no ${file}`,
      );
  });

program
  .command('config')
  .description('Print the configuration of this checkout as JSON: each ignored saga and the status of its package')
  .action(() => console.log(JSON.stringify({ ignoreSagas: ignoredSagas(CONTENT_ROOT) })));

const saga = program.command('saga').description('Saga generation over the foundation');
saga.addHelpCommand(false);

saga
  .command('generate')
  .option('--prompt <theme>', 'theme seed; a distinct theme is synthesized from the lore when omitted')
  .option(
    '--lore-source <id>',
    'lore document of src/content/lore/ for theme synthesis (default: the world foundation)',
  )
  .option('--lore-path <path>', 'lore document file for theme synthesis, instead of --lore-source')
  .option('--space-context <context>', 'spatial layer: physical | mixed | hyperspace (default: random)')
  .option('--tone <tone>', 'narrative type: adventure | politics | tragic | comedy (default: random)')
  .option('--faction-context <keys>', "comma-separated confederations that drive the saga, e.g. 'nova,zenith'")
  .option(
    '--character-context <keys>',
    'comma-separated name pools: low_level_synthetics | high_fidelity_synthetics | global_latin_diaspora | ' +
      'east_asian_pacific_diaspora | middle_eastern_turkish_diaspora | sub_saharan_african_diaspora | ' +
      'classic_western_scifi | mutagen_clans (default: a random subset)',
  )
  .option('--cultural-exposure <mode>', 'naming diversity: cosmopolitan | local (default: random)')
  .option('--out <file>', 'package file (default: src/content/sagas/<saga-code>.json)')
  .option('--dry-run', 'generate, normalize and validate without writing')
  .description('Compose a saga over the foundation with the LLM and write its package')
  .action(async (options) => {
    try {
      await generateSaga({ ...options, dryRun: !!options.dryRun });
    } catch (error) {
      if (!error.findings) throw error;
      fail(error.findings);
    }
  });

saga
  .command('options')
  .option('--request <file>', 'also check this generation request and resolve its defaults')
  .description(
    'Print JSON: the defaults and the accepted values of each generation option, the lore documents and the ' +
      'digest of the runtime contract; with --request, the problems of that request (empty when it runs), ' +
      'the request with its defaults and the steps it runs',
  )
  .action(({ request: file }) => {
    const registry = generationRegistry();
    const state = file ? generationState(JSON.parse(fs.readFileSync(file, 'utf8'))) : null;
    process.stdout.write(
      JSON.stringify({
        ...generatorOptions(registry),
        problems: state ? requestProblems(state.request, registry) : [],
        ...(state && { effective: state.request, steps: state.steps }),
      }),
    );
  });

saga
  .command('migrate')
  .requiredOption('--file <file>', 'saga package file, or a file with only { saga: { code, name, description } }')
  .description(
    'Print JSON: the package in the current schema and canonical form, as a generation writes it. A package in ' +
      'canonical form comes back as it is; a saga identity alone becomes its empty package',
  )
  .action(({ file }) => {
    process.stdout.write(JSON.stringify({ package: migratePackage(JSON.parse(fs.readFileSync(file, 'utf8'))) }));
  });

saga
  .command('step')
  .requiredOption('--state <file>', 'generation state file: each run advances it by one step')
  .description(
    'Run the next step of a stored generation: the theme, one stage, the repair or the package. Each LLM call ' +
      'prints one line when it is sent and one when it ends: "saga-call " and the call as JSON, the second with ' +
      'its attempts, token usage and estimated cost. A failed step leaves the state as it was; exit code 2 means ' +
      'the request cannot run',
  )
  .action(async ({ state: file }) => {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    const step = nextStep(state);
    if (!step) return console.log('Every step is done');
    let client;
    const lazyClient = { chatJson: (params) => (client ??= new AnthropicClient()).chatJson(params) };
    try {
      const next = await runStep(state, {
        registry: generationRegistry(state.request.sagas),
        client: lazyClient,
        onCall: (call) => console.log(`saga-call ${JSON.stringify(call)}`),
      });
      fs.writeFileSync(`${file}.next`, JSON.stringify(next));
      fs.renameSync(`${file}.next`, file);
      console.log(`Step ${step} done`);
    } catch (error) {
      console.error(error.message);
      process.exit(error instanceof RangeError || error.permanent ? 2 : 1);
    }
  });

saga
  .command('check')
  .requiredOption('--file <file>', 'saga package file')
  .option('--write', 'write a valid package to src/content/sagas/<saga-code>.json in canonical form')
  .description(
    'Check a saga package against the content and print JSON: its findings, and for a valid package its ' +
      'runtime documents and the context of its definitions',
  )
  .action(({ file, write }) => {
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
    } catch (error) {
      return process.stdout.write(JSON.stringify({ findings: [{ id: 'package', message: error.message }] }));
    }
    const result = checkPackage(pkg);
    let written = null;
    if (write && result.findings.length === 0) {
      written = path.join(CONTENT_ROOT, 'sagas', `${pkg.saga.code}.json`);
      fs.writeFileSync(`${written}.next`, canonicalJson(pkg));
      fs.renameSync(`${written}.next`, written);
    }
    process.stdout.write(JSON.stringify({ ...result, file: written }));
  });

saga
  .command('instance <saga-code>')
  .option('--force', 'replace the instance directory when it exists')
  .option('--dry-run', 'list the files without writing')
  .description(
    'Write the instance backup of a saga to src/content/instances/<saga-code>/: its runtime documents, ' +
      'with no render and no placement',
  )
  .action((code, options) => {
    const { findings, registry, sagas } = readContent();
    if (findings.length > 0) fail(findings);
    if (!sagas.has(code)) fail([{ id: `sagas/${code}.json`, message: 'is not a saga of the content' }]);
    const files = sagaInstanceBackup(sagas.get(code), registry, sagas);
    const directory = path.join(CONTENT_ROOT, 'instances', code);
    if (options.dryRun) {
      for (const file of [...files.keys()].sort()) console.log(file);
      return;
    }
    if (fs.existsSync(directory) && !options.force)
      fail([{ id: `instances/${code}`, message: 'exists; --force replaces it, with its render and placement' }]);
    writeInstanceBackup(directory, files);
    console.log(`Wrote ${directory}: ${files.size} file(s)`);
  });

program
  .command('build')
  .description('Build dist/: the artifact of the committed content')
  .action(() => {
    const content = artifactContent();
    const manifest = artifactManifest({ ...content, sourceRevision: sourceRevision() });
    const dist = writeArtifact({ files: content.files, manifest });
    console.log(`Built ${dist}: content ${manifest.contentVersion}, ${manifest.contentDigest}`);
  });

program
  .command('pack')
  .description('Build the artifact and pack it as artifacts/cyberia-content-<version>.tgz')
  .action(() => {
    fs.mkdirSync(path.join(PACKAGE_ROOT, 'artifacts'), { recursive: true });
    execFileSync('npm', ['pack', '--pack-destination', 'artifacts'], { cwd: PACKAGE_ROOT, stdio: 'inherit' });
  });

await program.parseAsync();

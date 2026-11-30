/**
 * The configuration of this checkout: `cyberia-content.config.js` at the package root.
 *
 * @module src/config.js
 */
import fs from 'node:fs';
import path from 'node:path';
import config from '../cyberia-content.config.js';

const { ignoreSagas = [] } = config;
if (!Array.isArray(ignoreSagas) || !ignoreSagas.every((code) => typeof code === 'string'))
  throw new Error('cyberia-content.config.js: ignoreSagas must be a list of saga codes');

/** Saga codes every process skips, as if their package does not exist. */
export const IGNORED_SAGAS = new Set(ignoreSagas);

/** The saga code a content file path names, or ''. */
export const sagaCodeOf = (file) => /^sagas\/([^/]+)\.json$/.exec(file)?.[1] ?? '';

/**
 * The status of each ignored saga in a content directory: its package file, whether it is there, and
 * why it does not parse. An ignored package keeps only the JSON syntax check.
 * @param {string} root - Content directory.
 * @returns {Array<{code:string, file:string, present:boolean, error:string}>}
 */
export const ignoredSagas = (root) =>
  [...IGNORED_SAGAS].sort().map((code) => {
    const file = `sagas/${code}.json`;
    const target = path.join(root, file);
    if (!fs.existsSync(target)) return { code, file, present: false, error: '' };
    try {
      JSON.parse(fs.readFileSync(target, 'utf8'));
      return { code, file, present: true, error: '' };
    } catch (error) {
      return { code, file, present: true, error: error.message };
    }
  });

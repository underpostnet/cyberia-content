import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ignoredSagas } from '../src/config.js';
import { CONTENT_ROOT } from '../src/foundation.js';
import { readContent } from '../src/validation/content.js';
import { formatContent, formatFindings } from '../src/validation/format.js';

vi.mock('../cyberia-content.config.js', () => ({ default: { ignoreSagas: ['ignored', 'absent'] } }));

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cyberia-content-config-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe('an ignored saga', () => {
  beforeEach(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
    fs.cpSync(path.join(CONTENT_ROOT, 'foundation'), path.join(scratch, 'foundation'), { recursive: true });
    fs.mkdirSync(path.join(scratch, 'sagas'));
  });

  it('keeps its package out of the content rules, the canonical form and the content', () => {
    // A package that names definitions nobody defines is valid while the saga is ignored.
    const incomplete = { saga: { code: 'ignored' }, definitions: [{ id: 'action.nowhere', provider: 'character.none' }] };
    fs.writeFileSync(path.join(scratch, 'sagas', 'ignored.json'), JSON.stringify(incomplete));
    fs.writeFileSync(path.join(scratch, 'sagas', 'kept.json'), '{');
    expect(formatFindings(scratch).map(({ id }) => id)).toEqual(['sagas/kept.json']);

    fs.rmSync(path.join(scratch, 'sagas', 'kept.json'));
    expect(formatContent(scratch)).toEqual([]);
    expect(fs.readFileSync(path.join(scratch, 'sagas', 'ignored.json'), 'utf8')).toBe(JSON.stringify(incomplete));
    const { findings, sagas } = readContent(scratch);
    expect(findings).toEqual([]);
    expect([...sagas.keys()]).toEqual([]);
  });

  it('still has to parse as JSON', () => {
    fs.writeFileSync(path.join(scratch, 'sagas', 'ignored.json'), '{');
    expect(formatFindings(scratch)).toEqual([{ id: 'sagas/ignored.json', message: expect.any(String) }]);
  });

  it('reports the status of each package the configuration ignores', () => {
    fs.writeFileSync(path.join(scratch, 'sagas', 'ignored.json'), '{}');
    expect(ignoredSagas(scratch)).toEqual([
      { code: 'absent', file: 'sagas/absent.json', present: false, error: '' },
      { code: 'ignored', file: 'sagas/ignored.json', present: true, error: '' },
    ]);
  });
});

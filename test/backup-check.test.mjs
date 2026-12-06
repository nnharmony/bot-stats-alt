import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { decide, verify } from '../scripts/backup-check.mjs';

const saved = (timestamp, ...bots) => ({ timestamp, bots });
const valid = { messages: 200 };
const stale = { messages: 199, stale: true };

test('a saved day skips the backup even when a bot is stale', () => {
  const h = { snapshots: [saved('2026-12-02T13:00:00Z', valid, stale)] };
  assert.deepEqual(decide(h, '2026-12-02T20:07:00Z'), { day: '2026-12-02', run: false });
});

test('a missing day is selected even outside the former evening window', () => {
  const h = { snapshots: [saved('2026-12-01T13:00:00Z', valid)] };
  for (const now of ['2026-12-02T08:30:00Z', '2026-12-02T15:02:00Z', '2026-12-02T20:07:00Z']) {
    assert.deepEqual(decide(h, now), { day: '2026-12-02', run: true });
  }
});

test('a late start uses the real local date, never fabricating the prior day', () => {
  const h = { snapshots: [saved('2026-12-02T20:30:00Z', valid)] };
  assert.deepEqual(decide(h, '2026-12-02T23:10:00Z'), { day: '2026-12-03', run: true });
  assert.throws(() => verify(h, '2026-12-03'), /checked tracker day/);
});

test('an all-stale collection neither covers a day nor passes verification', () => {
  const h = { snapshots: [saved('2026-12-02T19:00:00Z', stale)] };
  assert.equal(decide(h, '2026-12-02T20:07:00Z').run, true);
  assert.throws(() => verify(h, '2026-12-02'), /No bot was collected/);
});

test('workflow entry points collect a missing day once and preserve the preceding snapshot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'alt-autorun-'));
  try {
    await mkdir(join(dir, 'data'));
    await mkdir(join(dir, 'scripts'));
    const history = { snapshots: [saved('2026-11-30T13:00:00Z', valid)] };
    await writeFile(join(dir, 'data/history.json'), JSON.stringify(history));
    await writeFile(join(dir, 'bots.json'), JSON.stringify([{ cid: 'sample', name: 'Sample', url: 'https://example.test' }]));
    for (const file of ['package.json', 'tracker.mjs', 'scripts/backup-check.mjs']) {
      await cp(fileURLToPath(new URL('../' + file, import.meta.url)), join(dir, file));
    }
    await writeFile(join(dir, 'mock.mjs'), `
      globalThis.fetch = async () => new Response('<script type="application/ld+json">{"interactionStatistic":[{"interactionType":"WriteAction","userInteractionCount":201}]}</script>');
      const native = globalThis.setTimeout;
      globalThis.setTimeout = (cb, delay, ...args) => native(cb, delay === 30000 ? 0 : delay, ...args);
    `);
    const file = join(dir, 'options');
    const run = (binary, args, extra = {}) => execFileSync(binary, args, {
      cwd: dir, env: { ...process.env, GITHUB_OUTPUT: file, GITHUB_STEP_SUMMARY: '', ...extra },
    });
    run(process.execPath, ['scripts/backup-check.mjs', 'decide']);
    const output = await readFile(file, 'utf8');
    assert.match(output, /^run_update=true/m);
    const day = /^tracker_day=(.+)$/m.exec(output)[1];
    run('npm', ['run', 'track'], { NODE_OPTIONS: '--import=./mock.mjs' });
    run(process.execPath, ['scripts/backup-check.mjs', 'verify'], { TRACKER_DAY: day });
    const updated = JSON.parse(await readFile(join(dir, 'data/history.json'), 'utf8'));
    assert.equal(updated.snapshots.length, 2);
    assert.deepEqual(updated.snapshots[0], history.snapshots[0]);
    assert.equal(updated.snapshots[1].bots[0].messages, 201);
    await writeFile(file, '');
    run(process.execPath, ['scripts/backup-check.mjs', 'decide']);
    assert.match(await readFile(file, 'utf8'), /^run_update=false/m);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

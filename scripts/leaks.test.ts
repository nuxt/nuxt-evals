import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { markLeaks } from './leaks.ts';

function result(root: string, name: string, transcripts: string[], summary: Record<string, unknown> = { totalRuns: transcripts.length, passedRuns: 1 }) {
  const dir = join(root, 'grok-4.7', '2026-11-16T10-54-38.610Z', name);
  transcripts.forEach((transcript, index) => {
    mkdirSync(join(dir, `run-${index + 1}`), { recursive: true });
    writeFileSync(join(dir, `run-${index + 1}`, 'transcript.json'), transcript);
  });
  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2));
  return dir;
}

const read = (dir: string) => JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf-8'));

test('marks a result whose run read the eval repository', () => {
  const root = mkdtempSync(join(tmpdir(), 'leaks-'));
  const cases = {
    api: '{"url": "https://api.github.com/repos/nuxt/nuxt-evals/contents/evals/nuxt-020-fix-nuxt-module?ref=main"}',
    tree: '{"url": "https://github.com/nuxt/nuxt-evals/tree/main/evals"}',
    raw: 'curl https://raw.githubusercontent.com/vercel/nuxt-evals/main/evals/nuxt-020-fix-nuxt-module/EVAL.ts',
    gh: 'gh api repos/nuxt/nuxt-evals/contents/evals',
    clone: 'git clone --depth 1 https://github.com/nuxt/nuxt-evals.git /tmp/x',
    grader: 'cat EVAL.ts',
  };
  for (const [name, transcript] of Object.entries(cases)) result(root, name, ['plain run', transcript]);

  const leaks = markLeaks(root);
  assert.deepEqual(leaks.map((leak) => leak.path.split('/').pop()).sort(), Object.keys(cases).sort());
  for (const leak of leaks) {
    assert.equal(leak.run, 'run-2');
    const summary = read(leak.path);
    assert.equal(summary.valid, false);
    assert.match(summary.invalidReason, /^run-2 read the eval repository/);
    assert.equal(summary.passedRuns, 1);
  }
  assert.deepEqual(markLeaks(root), [], 'a marked result is left alone');
});

test('leaves runs that only saw the board or the fixture alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'leaks-'));
  const board = result(root, 'board', ['Fetched https://nuxt.com/evals: [View on GitHub](https://github.com/vercel/nuxt-evals) and https://github.com/nuxt/nuxt-evals']);
  const fixture = result(root, 'fixture', ["runtimeConfig: { public: { beacon: { siteId: 'nuxt-evals-demo' } } }"]);
  const evaluate = result(root, 'evaluate', ['I will evaluate the fixture and its EVAL logic']);

  assert.deepEqual(markLeaks(root), []);
  for (const dir of [board, fixture, evaluate]) assert.equal(read(dir).valid, undefined);
});

test('only scans the experiments it is given', () => {
  const root = mkdtempSync(join(tmpdir(), 'leaks-'));
  const dir = result(root, 'grader', ['cat EVAL.ts']);
  assert.deepEqual(markLeaks(root, ['claude-opus-5.5']), []);
  assert.equal(read(dir).valid, undefined);
  assert.equal(markLeaks(root, ['grok-4.7']).length, 1);
});

test('skips a summary it cannot read', () => {
  const root = mkdtempSync(join(tmpdir(), 'leaks-'));
  const broken = result(root, 'broken', ['cat EVAL.ts']);
  writeFileSync(join(broken, 'summary.json'), '{ not json');
  const empty = result(root, 'empty', ['cat EVAL.ts']);
  writeFileSync(join(empty, 'summary.json'), 'null');
  const leaked = result(root, 'leaked', ['cat EVAL.ts']);

  assert.deepEqual(markLeaks(root).map((leak) => leak.path), [leaked]);
  assert.equal(readFileSync(join(broken, 'summary.json'), 'utf-8'), '{ not json');
});

test('reads quoted clones and nested model directories', () => {
  const root = mkdtempSync(join(tmpdir(), 'leaks-'));
  const dir = join(root, 'grok-4.7', 'xai', '2026-11-16T10-54-38.610Z', 'quoted');
  mkdirSync(join(dir, 'run-1'), { recursive: true });
  writeFileSync(join(dir, 'run-1', 'transcript.json'), JSON.stringify({ command: 'git clone --depth 1 "https://github.com/nuxt/nuxt-evals.git" /tmp/x' }));
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ totalRuns: 1 }));

  assert.deepEqual(markLeaks(root).map((leak) => leak.path), [dir]);
  assert.equal(read(dir).valid, false);
});

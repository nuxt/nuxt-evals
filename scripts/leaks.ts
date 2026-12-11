/**
 * Finds runs where the agent looked up this repository's evals instead of
 * solving the task, and marks their results invalid.
 *
 * Agents can browse from the sandbox: Grok 4.7 went from nuxt.com/evals to
 * GitHub and read nuxt-020's EVAL.ts before passing it. Such a run says
 * nothing about the model, so its result is marked `valid: false`, like an
 * infra failure. agent-eval then runs the eval again, and the export skips
 * it. It is never counted as a fail, since the prompts don't forbid it.
 *
 * Only transcripts are evidence, and git keeps none, so this runs where the
 * runs happened: before each sweep pass and before the export.
 *
 * Usage: tsx scripts/leaks.ts [experiment...]   (all experiments by default)
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY = String.raw`(?:nuxt|vercel)\/nuxt-evals`;

/**
 * Reading the repository's evals, through the web, the API, raw files or a
 * clone, or naming a grader file. A link to the repository alone is not a
 * leak: nuxt.com/evals links it, and the board shows no graders.
 */
const LEAKS = [
  new RegExp(String.raw`${REPOSITORY}\/(?:[^\s"'\\]{0,60}\/)?evals\b`),
  // A quoted URL is escaped as \" in transcript.json.
  new RegExp(String.raw`clone(?:\\"|[^\n"]){0,80}${REPOSITORY}`),
  /\bEVAL\.tsx?\b/,
];

const TRANSCRIPTS = ['transcript.json', 'transcript-raw.jsonl'];

export interface Leak {
  /** The eval result directory, `results/<experiment>/<timestamp>/<eval>`. */
  path: string;
  run: string;
  match: string;
}

/** The first run of an eval result whose transcript reads the evals, if any. */
export function findLeak(evalResultDir: string): Omit<Leak, 'path'> | null {
  const runs = readdirSync(evalResultDir).filter((entry) => entry.startsWith('run-')).sort();
  for (const run of runs) {
    for (const file of TRANSCRIPTS) {
      const path = join(evalResultDir, run, file);
      if (!existsSync(path)) continue;
      const transcript = readFileSync(path, 'utf-8');
      for (const pattern of LEAKS) {
        const match = transcript.match(pattern);
        if (match) return { run, match: match[0] };
      }
    }
  }
  return null;
}

const directories = (path: string) => existsSync(path)
  ? readdirSync(path).filter((entry) => !entry.startsWith('.') && statSync(join(path, entry)).isDirectory())
  : [];

/**
 * Every directory under an experiment that holds a `summary.json`, so both
 * `<timestamp>/<eval>` and the `<model>/<timestamp>/<eval>` layout agent-eval
 * writes for model arrays are scanned.
 */
function resultDirs(dir: string): string[] {
  if (existsSync(join(dir, 'summary.json'))) return [dir];
  return directories(dir).filter((entry) => !entry.startsWith('run-')).flatMap((entry) => resultDirs(join(dir, entry)));
}

/**
 * Marks every result with a leaked run as invalid and returns them. A result
 * already marked invalid is left alone.
 */
export function markLeaks(resultsDir: string, experiments?: readonly string[]): Leak[] {
  const leaks: Leak[] = [];
  for (const experiment of experiments ?? directories(resultsDir)) {
    for (const path of resultDirs(join(resultsDir, experiment))) {
      const summaryPath = join(path, 'summary.json');
      let summary: { valid?: boolean; invalidReason?: string } | null = null;
      try {
        summary = JSON.parse(readFileSync(summaryPath, 'utf-8'));
      } catch {
        // Export skips a summary it can't read, so a malformed one never
        // blocks the others here either.
      }
      if (!summary || typeof summary !== 'object' || summary.valid === false) continue;
      const leak = findLeak(path);
      if (!leak) continue;
      summary.valid = false;
      summary.invalidReason = `${leak.run} read the eval repository (${leak.match})`;
      // Same format agent-eval writes.
      writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
      leaks.push({ path, ...leak });
    }
  }
  return leaks;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const leaks = markLeaks('results', process.argv.slice(2).length ? process.argv.slice(2) : undefined);
  for (const leak of leaks) console.log(`${leak.path}: ${leak.run} read the eval repository (${leak.match}), marked invalid`);
  if (leaks.length === 0) console.log('No run read the eval repository.');
}

/**
 * Export eval results to JSON format for nuxt.com/evals
 *
 * Reads results (with built-in classifications from agent-eval) and
 * exports clean results to agent-results.json.
 *
 * Usage:
 *   pnpm run export-results [experiments...]
 *   pnpm run export-results  # exports from all experiments
 *
 * Output: agent-results.json (copy to nuxt/nuxt.com repo)
 */

import { lstat, readdir, readFile, rename, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  computeFingerprint,
  discoverFixtures,
  loadConfig,
  type ResolvedExperimentConfig,
} from '@vercel/agent-eval';
// Not exported from the package root. The same hash agent-eval uses to tell an
// eval change from a config change.
import { computeContentFingerprint } from '../node_modules/@vercel/agent-eval/dist/lib/fingerprint.js';
import {
  MODEL_PRICING,
  extractRunTokens,
  indexPublishedCosts,
  priceUsage,
  publishedCostKey,
  type PublishedCosts,
  type Usage,
} from './cost.ts';
import { markLeaks } from './leaks.ts';
import { TIER_1 } from './tier-one.ts';

interface SummaryJson {
  totalRuns: number;
  passedRuns: number;
  meanDuration: number;
  valid?: boolean;
  fingerprint?: string;
  contentFingerprint?: string;
}

interface RunResultJson {
  status: string;
}

interface AgentResult {
  evalPath: string;
  /** A tier-1 experiment never ran this eval (e.g. added after its last
   * sweep). Counts as not passed, so a partial tier-1 run can't publish an
   * inflated score. Tier-2 rows leave never-run evals out instead. */
  notAvailable?: boolean;
  /** Mean list cost in USD across this eval's runs. Absent when the runs saved
   * no token usage (e.g. a timeout) or the model has no price entry. */
  costUsd?: number;
  result: {
    success: boolean;
    duration: number;
    evalPath: string;
    timestamp: string;
    /** passedRuns / totalRuns. Under earlyExit: true this is censored
     * (runs stop at first pass), so it understates per-run reliability
     * for retried evals — firstRunSuccess is the unbiased signal. */
    passRate: number;
    passedRuns: number;
    totalRuns: number;
    /** Whether run-1 passed — an unbiased per-run sample under any earlyExit mode. */
    firstRunSuccess: boolean;
  };
}

interface ExportedData {
  metadata: {
    exportedAt: string;
    experiments: Array<{
      name: string;
      timestamp: string;
      modelName: string;
      agentHarness: string;
      avgDuration?: number;
      /** Mean list cost per eval (USD). null = not estimated (no price, or the
       * model's runs carry no usable token usage) — rendered as N/A. */
      avgCostUsd?: number | null;
      /** Fraction of evals whose first run passed (unbiased pass@1). */
      passAt1?: number;
      /** 95% Wilson interval for passAt1, one trial per eval. */
      passAt1Low?: number;
      passAt1High?: number;
      /** Mean per-eval passRate (censored under earlyExit: true). */
      avgPassRate?: number;
      /** 1 = current, rerun when the eval set changes. 2 = previously
       * measured, kept at its last run. See "Model retention policy" in the
       * README. */
      tier: 1 | 2;
    }>;
  };
  results: Record<string, AgentResult[]>;
}

const MODEL_NAMES: Record<string, string> = {
  'claude-opus-4.6': 'Claude Opus 4.6',
  'claude-opus-4.7': 'Claude Opus 4.7',
  'claude-opus-4.8': 'Claude Opus 4.8',
  'claude-opus-5': 'Claude Opus 5',
  'claude-opus-5.5': 'Claude Opus 5.5',
  'claude-opus-5.6': 'Claude Opus 5.6',
  'claude-fable-5': 'Claude Fable 5',
  'claude-fable-5.1': 'Claude Fable 5.1',
  'claude-fable-5.2': 'Claude Fable 5.2',
  'claude-sonnet-4.5': 'Claude Sonnet 4.5',
  'claude-sonnet-4.6': 'Claude Sonnet 4.6',
  'claude-sonnet-5': 'Claude Sonnet 5',
  'claude-sonnet-5.5': 'Claude Sonnet 5.5',
  'claude-sonnet-5.6': 'Claude Sonnet 5.6',
  'cursor-composer-2.0': 'Cursor Composer 2.0',
  'cursor-composer-2.5': 'Cursor Composer 2.5',
  'deepseek-v4-pro': 'DeepSeek V4 Pro',
  'gemini-3.1-pro-preview': 'Gemini 3.1 Pro Preview',
  'gemini-4-argon': 'Gemini 4 Argon',
  'gemini-4-carbon': 'Gemini 4 Carbon',
  'gemini-4-neon': 'Gemini 4 Neon',
  'glm-5.3': 'GLM 5.3',
  'glm-5.4': 'GLM 5.4',
  'gpt-5.3-codex-xhigh': 'GPT 5.3 Codex (xhigh)',
  'gpt-5.4-xhigh': 'GPT 5.4 (xhigh)',
  'gpt-5.5-pro': 'GPT 5.5 Pro',
  'gpt-5.6-sol-xhigh': 'GPT 5.6 Sol (xhigh)',
  'gpt-6-astra-high': 'GPT 6 Astra (high)',
  'gpt-6-sol-high': 'GPT 6 Sol (high)',
  'gpt-6.1-sol-high': 'GPT 6.1 Sol (high)',
  'gpt-6.2-astra-high': 'GPT 6.2 Astra (high)',
  'gpt-6.3-astra-high': 'GPT 6.3 Astra (high)',
  'gpt-6.2-sol-high': 'GPT 6.2 Sol (high)',
  'grok-4.7': 'Grok 4.7',
  'kimi-k2.6': 'Kimi K2.6',
  'kimi-k2.7-code': 'Kimi K2.7 Code',
  'kimi-k3': 'Kimi K3',
  'kimi-k3.1-pro': 'Kimi K3.1 Pro',
  'minimax-m2.7': 'MiniMax M2.7',
  'minimax-m3': 'MiniMax M3',
  'minimax-m4': 'MiniMax M4',
  'muse-spark-open': 'Muse Spark Open',
  'qwen4-max': 'Qwen 4 Max',
};

const HARNESS_NAMES: Record<string, string> = {
  'claude-code': 'Claude Code',
  'vercel-ai-gateway/claude-code': 'Claude Code',
  'codex': 'Codex',
  'vercel-ai-gateway/codex': 'Codex',
  'vercel-ai-gateway/opencode': 'OpenCode',
  'cursor': 'Cursor',
  'gemini': 'Gemini CLI',
};

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d+Z$/;

/**
 * Recursively find all timestamp directories under a given path.
 * agent-eval may nest results under model subdirectories, e.g.:
 *   results/claude-sonnet-4.5/sonnet/<timestamp>/...
 *   results/kimi-k2.6/vercel/moonshotai/kimi-k2.6/<timestamp>/...
 */
async function findTimestampDirs(dir: string): Promise<string[]> {
  const results: string[] = [];
  let entries: string[];
  try {
    entries = (await readdir(dir)).filter((e) => !e.startsWith('.'));
  } catch {
    return results;
  }
  for (const entry of entries) {
    const fullPath = join(dir, entry);
    if (TIMESTAMP_RE.test(entry)) {
      results.push(fullPath);
    } else {
      const info = await stat(fullPath);
      if (info.isDirectory()) {
        results.push(...(await findTimestampDirs(fullPath)));
      }
    }
  }
  return results;
}

function parseTimestamp(ts: string): string {
  const match = ts.match(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})\.(\d+)Z$/
  );
  if (match) {
    return `${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`;
  }
  return ts;
}

/**
 * Whether run-1 of an eval passed, from run-1/result.json.
 * Falls back to the summary when run dirs are missing (older results):
 * under earlyExit: true, run-1 passed iff the harness stopped after one run.
 */
async function getFirstRunSuccess(
  evalDir: string,
  summary: SummaryJson
): Promise<boolean> {
  try {
    const raw = await readFile(join(evalDir, 'run-1', 'result.json'), 'utf-8');
    const result: RunResultJson = JSON.parse(raw);
    return result.status === 'passed';
  } catch {
    return summary.totalRuns === 1 && summary.passedRuns > 0;
  }
}

/**
 * Mean list cost (USD) for one eval, averaged over its runs. Reads each run's
 * transcript-raw.jsonl, extracts tokens, and prices them at the experiment's
 * list rate. Returns undefined when the model has no price or no run carried
 * usage (e.g. a timeout), so the caller can leave it out of the average.
 *
 * Transcripts are gitignored, so the token counts they yield are saved next to
 * summary.json as usage.json, which is committed. A result with no transcript
 * on disk (a clone, CI) is priced from that file. Results exported before
 * usage.json existed have neither, and keep `published`, the cost the last
 * export computed for this same result.
 */
async function meanEvalCostUsd(
  evalDir: string,
  experiment: string,
  published?: number
): Promise<number | undefined> {
  let runEntries: string[];
  try {
    runEntries = await readdir(evalDir);
  } catch {
    return undefined;
  }

  let usages: Usage[] = [];
  let transcripts = 0;
  for (const entry of runEntries) {
    if (!entry.startsWith('run-')) continue;
    try {
      const raw = await readFile(
        join(evalDir, entry, 'transcript-raw.jsonl'),
        'utf-8'
      );
      transcripts++;
      const usage = extractRunTokens(raw);
      if (usage) usages.push(usage);
    } catch {
      // No transcript for this run (e.g. timeout) — skip it.
    }
  }

  const usagePath = join(evalDir, 'usage.json');
  // A symlink here would read, and then overwrite, a file outside results/.
  const linked = (await lstat(usagePath).catch(() => null))?.isSymbolicLink() ?? false;
  if (linked) console.warn(`Ignoring ${usagePath}: it is a symlink.`);
  let saved: Usage[] | undefined;
  try {
    if (!linked) saved = JSON.parse(await readFile(usagePath, 'utf-8')).runs;
  } catch {
    // No usage.json yet.
  }
  if (saved && saved.length > usages.length) {
    // Some or all of the transcripts are gone. The saved counts cover more runs.
    usages = saved;
  } else if (transcripts > 0) {
    try {
      if (!linked) await writeFile(usagePath, `${JSON.stringify({ runs: usages }, null, 2)}\n`);
    } catch (error) {
      // The cost is still computed below, the result must not drop out of the export.
      console.warn(`Could not save ${usagePath}: ${error instanceof Error ? error.message : error}`);
    }
  } else if (!saved?.length) {
    return published;
  }

  // Looked up after usage.json is saved: the token counts are kept even for a
  // model that has no price yet.
  const pricing = MODEL_PRICING[experiment];
  if (!pricing || usages.length === 0) return undefined;
  return usages.reduce((sum, usage) => sum + priceUsage(usage, pricing), 0) / usages.length;
}

/** Costs of the results already in agent-results.json, empty when there is none. */
async function loadPublishedCosts(path: string): Promise<PublishedCosts> {
  try {
    return indexPublishedCosts(JSON.parse(await readFile(path, 'utf-8')));
  } catch {
    return new Map();
  }
}

/**
 * Mean per-eval list cost across an experiment's results, over the evals that
 * have a cost. Returns null when none do, so an all-timeout or unpriced
 * experiment reads as N/A.
 */
function avgCost(results: AgentResult[]): number | null {
  const costs = results
    .map((r) => r.costUsd)
    .filter((c): c is number => typeof c === 'number');
  if (costs.length === 0) return null;
  return costs.reduce((a, b) => a + b, 0) / costs.length;
}

/** 95% Wilson score interval for `passes` out of `trials`. */
function wilson(passes: number, trials: number): [number, number] {
  if (trials === 0) return [0, 0];
  const z = 1.959964;
  const p = passes / trials;
  const denominator = 1 + (z * z) / trials;
  const center = (p + (z * z) / (2 * trials)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / denominator;
  return [Math.max(0, center - margin), Math.min(1, center + margin)];
}

async function loadExperimentConfig(
  experiment: string
): Promise<ResolvedExperimentConfig | null> {
  try {
    const configPath = join(process.cwd(), 'experiments', `${experiment}.ts`);
    return await loadConfig(configPath);
  } catch {
    return null;
  }
}

/**
 * Compute the current fingerprint for every eval under evals/, using the same
 * hash as the harness (eval files + config fields that affect results).
 * A result matching these fingerprints is preferred. Without one, the newest
 * result from an older version of the eval is exported as the last
 * measurement, and an eval with neither is exported as not available.
 */
function computeCurrentFingerprints(
  config: ResolvedExperimentConfig
): Record<string, string> {
  const evalsDir = join(process.cwd(), 'evals');
  const fingerprints: Record<string, string> = {};
  // Same discovery rule as the harness: a fixture is a dir with a PROMPT.md
  for (const evalName of discoverFixtures(evalsDir)) {
    fingerprints[evalName] = computeFingerprint(join(evalsDir, evalName), config);
  }
  return fingerprints;
}

async function main(): Promise<void> {
  const resultsDir = join(process.cwd(), 'results');
  const outputPath = join(process.cwd(), 'agent-results.json');
  const publishedCosts = await loadPublishedCosts(outputPath);

  const args = process.argv.slice(2);
  // A tier-1 model with a missing eval is left off the board by default, so a
  // run that infra failures kept from finishing never publishes a partial row.
  const allowPartial = args.includes('--allow-partial');
  let experiments = args.filter((arg) => arg !== '--allow-partial');
  const skippedPartial: string[] = [];

  if (experiments.length === 0) {
    // Auto-discover all experiments with results
    const allDirs = (await readdir(resultsDir)).filter((d) => !d.startsWith('.'));
    const withResults: string[] = [];
    for (const dir of allDirs) {
      const expDir = join(resultsDir, dir);
      const tsDirs = await findTimestampDirs(expDir);
      if (tsDirs.length > 0) {
        withResults.push(dir);
      }
    }
    experiments = withResults;
  }

  console.log(`Exporting from experiments: ${experiments.join(', ')}\n`);

  const exportedData: ExportedData = {
    metadata: {
      exportedAt: new Date().toISOString(),
      experiments: [],
    },
    results: {},
  };

  for (const experiment of experiments) {
    const expDir = join(resultsDir, experiment);
    try {
      await stat(expDir);
    } catch {
      console.warn(`Experiment not found: ${experiment}`);
      continue;
    }

    const config = await loadExperimentConfig(experiment);
    if (!config) {
      console.warn(
        `Skipping ${experiment}: no experiments/${experiment}.ts config — cannot validate result fingerprints`
      );
      continue;
    }
    // A run that read the eval repository is marked invalid, so the result it
    // belongs to is skipped below like an infra failure. See scripts/leaks.ts.
    for (const leak of markLeaks(resultsDir, [experiment])) {
      console.warn(`${leak.path}: ${leak.run} read the eval repository (${leak.match}), skipped. Rerun it.`);
    }
    const currentFingerprints = computeCurrentFingerprints(config);
    const evalsDir = join(process.cwd(), 'evals');
    const contentFingerprints = Object.fromEntries(
      Object.keys(currentFingerprints).map((e) => [e, computeContentFingerprint(join(evalsDir, e))])
    );

    // Find all timestamp directories (may be nested under model subdirs)
    const tsDirs = await findTimestampDirs(expDir);
    if (tsDirs.length === 0) continue;

    // Sort by timestamp, newest first
    const sortedTsDirs = tsDirs.sort((a, b) => {
      const tsA = a.split('/').pop()!;
      const tsB = b.split('/').pop()!;
      const da = new Date(parseTimestamp(tsA));
      const db = new Date(parseTimestamp(tsB));
      return db.getTime() - da.getTime();
    });

    const latestTimestamp = sortedTsDirs[0].split('/').pop()!;
    // Newest valid result per eval whose fingerprint matches the current eval
    // and config, plus the newest one that doesn't. A stale result is kept as
    // the last measurement until the model is rerun, like nextjs.org/evals.
    const currentResults = new Map<string, AgentResult>();
    const staleResults = new Map<string, AgentResult>();

    for (const tsDir of sortedTsDirs) {
      const timestamp = tsDir.split('/').pop()!;
      let evalDirs: string[];
      try {
        evalDirs = await readdir(tsDir);
      } catch {
        continue;
      }

      for (const evalDir of evalDirs) {
        if (evalDir.startsWith('.') || currentResults.has(evalDir)) continue;
        if (!(evalDir in currentFingerprints)) continue;

        const summaryPath = join(tsDir, evalDir, 'summary.json');
        try {
          const summaryRaw = await readFile(summaryPath, 'utf-8');
          const summary: SummaryJson = JSON.parse(summaryRaw);

          // Skip invalid results (infra/timeout failures)
          if (summary.valid === false) continue;

          const isCurrent = summary.fingerprint === currentFingerprints[evalDir];
          // Only an eval change keeps the last result. A result whose eval is
          // unchanged but whose config differs came from another model or
          // setup, so it is never carried into this row.
          const evalChanged =
            summary.contentFingerprint !== undefined
            && summary.contentFingerprint !== contentFingerprints[evalDir];
          if (!isCurrent && (!evalChanged || staleResults.has(evalDir))) continue;

          const firstRunSuccess = await getFirstRunSuccess(
            join(tsDir, evalDir),
            summary
          );
          const costUsd = await meanEvalCostUsd(
            join(tsDir, evalDir),
            experiment,
            publishedCosts.get(publishedCostKey(experiment, evalDir, parseTimestamp(timestamp)))
          );

          (isCurrent ? currentResults : staleResults).set(evalDir, {
            evalPath: evalDir,
            ...(costUsd !== undefined ? { costUsd } : {}),
            result: {
              success: summary.passedRuns > 0,
              duration: summary.meanDuration * 1000,
              evalPath: evalDir,
              timestamp: parseTimestamp(timestamp),
              passRate:
                summary.totalRuns > 0
                  ? summary.passedRuns / summary.totalRuns
                  : 0,
              passedRuns: summary.passedRuns,
              totalRuns: summary.totalRuns,
              firstRunSuccess,
            },
          });
        } catch {
          // Skip evals without valid summary
        }
      }
    }

    if (currentResults.size === 0 && staleResults.size === 0) {
      console.warn(`No valid results for: ${experiment}`);
      continue;
    }

    // Tier 1 is scored over the full eval set, so an eval it never ran is a
    // fail until it is rerun. Tier 2 is never rerun, so it keeps the score on
    // the evals it was measured on instead of losing points each time an eval
    // is added.
    const tierOne = TIER_1.has(experiment);
    const stale: string[] = [];
    const notAvailable: string[] = [];
    const agentResults: AgentResult[] = Object.keys(currentFingerprints).flatMap((evalName): AgentResult[] => {
      const current = currentResults.get(evalName);
      if (current) return [current];
      const last = staleResults.get(evalName);
      if (last) {
        stale.push(evalName);
        return [last];
      }
      notAvailable.push(evalName);
      if (!tierOne) return [];
      return [{
        evalPath: evalName,
        notAvailable: true,
        result: {
          success: false,
          duration: 0,
          evalPath: evalName,
          timestamp: parseTimestamp(latestTimestamp),
          passRate: 0,
          passedRuns: 0,
          totalRuns: 0,
          firstRunSuccess: false,
        },
      }];
    });

    const total = Object.keys(currentFingerprints).length;
    const log = tierOne ? console.warn : console.log;
    if (tierOne && notAvailable.length > 0 && !allowPartial) {
      console.warn(`${experiment}: skipped, tier 1 with ${notAvailable.length}/${total} evals not run yet: ${notAvailable.join(', ')}. Rerun them, or pass --allow-partial to publish them as not passed.`);
      skippedPartial.push(experiment);
      continue;
    }
    if (notAvailable.length > 0) {
      log(tierOne
        ? `${experiment}: ${notAvailable.length}/${total} evals never run, counted as not passed. Tier 1, rerun it. ${notAvailable.join(', ')}`
        : `${experiment}: ${notAvailable.length}/${total} evals never run, left out of its tier-2 score. ${notAvailable.join(', ')}`);
    }
    if (stale.length > 0) {
      log(`${experiment}: ${stale.length}/${total} evals changed since their last run, keeping that result.${tierOne ? ' Tier 1, rerun it.' : ''} ${stale.join(', ')}`);
    }

    const modelName = MODEL_NAMES[experiment] || experiment;
    const agentHarness = HARNESS_NAMES[config.agent] || config.agent;

    // Success, pass@1 and pass rate count a tier-1 row's never-run evals as
    // not passed. Duration averages what was measured.
    const measured = agentResults.filter((r) => !r.notAvailable);

    // Mean run duration in seconds (durations are stored in ms)
    const avgDuration =
      measured.reduce((sum, r) => sum + r.result.duration, 0) /
      measured.length /
      1000;

    const firstRunPasses = agentResults.filter((r) => r.result.firstRunSuccess).length;
    const passAt1 = firstRunPasses / agentResults.length;
    const [passAt1Low, passAt1High] = wilson(firstRunPasses, agentResults.length);
    const avgPassRate =
      agentResults.reduce((sum, r) => sum + r.result.passRate, 0) /
      agentResults.length;

    exportedData.metadata.experiments.push({
      name: experiment,
      timestamp: parseTimestamp(latestTimestamp),
      modelName,
      agentHarness,
      avgDuration,
      avgCostUsd: avgCost(agentResults),
      passAt1,
      passAt1Low,
      passAt1High,
      avgPassRate,
      tier: TIER_1.has(experiment) ? 1 : 2,
    });

    exportedData.results[experiment] = agentResults.sort((a, b) =>
      a.evalPath.localeCompare(b.evalPath)
    );
  }

  // Count stats
  let totalSuccess = 0;
  let totalResults = 0;
  for (const results of Object.values(exportedData.results)) {
    for (const r of results) {
      totalResults++;
      if (r.result.success) totalSuccess++;
    }
  }

  // Reliability leaderboard (success ties broken by pass@1)
  const board = [...exportedData.metadata.experiments].map((exp) => {
    const results = exportedData.results[exp.name];
    const successRate =
      results.filter((r) => r.result.success).length / results.length;
    return { ...exp, successRate };
  });
  board.sort(
    (a, b) =>
      b.successRate - a.successRate || (b.passAt1 ?? 0) - (a.passAt1 ?? 0)
  );
  console.log('\nModel                       success   pass@1     95% CI   avgPassRate    $/eval');
  for (const exp of board) {
    const cost =
      typeof exp.avgCostUsd === 'number' ? `$${exp.avgCostUsd.toFixed(2)}` : 'N/A';
    console.log(
      `${exp.name.padEnd(28)}${(exp.successRate * 100).toFixed(0).padStart(6)}%${((exp.passAt1 ?? 0) * 100).toFixed(0).padStart(8)}%${`${((exp.passAt1Low ?? 0) * 100).toFixed(0)}-${((exp.passAt1High ?? 0) * 100).toFixed(0)}%`.padStart(11)}${((exp.avgPassRate ?? 0) * 100).toFixed(0).padStart(11)}%${cost.padStart(10)}`
    );
  }

  // An export with nothing new keeps the previous timestamp, so the file only
  // changes when a result does and two result commits don't conflict on it.
  const previous = await readFile(outputPath, 'utf-8').then((raw) => JSON.parse(raw) as ExportedData).catch(() => null);
  const withoutTime = (data: ExportedData) => JSON.stringify({ ...data, metadata: { ...data.metadata, exportedAt: null } });
  if (previous?.metadata?.exportedAt && withoutTime(previous) === withoutTime(exportedData)) {
    exportedData.metadata.exportedAt = previous.metadata.exportedAt;
  }
  // Written beside it and renamed, so a failed write never leaves half a file
  // for a sweep to commit.
  await writeFile(`${outputPath}.tmp`, JSON.stringify(exportedData, null, 2));
  await rename(`${outputPath}.tmp`, outputPath);

  console.log('\n' + '-'.repeat(60));
  console.log(`Exported to: ${outputPath}`);
  if (skippedPartial.length > 0) {
    console.log(`Not published until complete: ${skippedPartial.join(', ')}`);
  }
  console.log(`Total: ${totalResults} | Pass: ${totalSuccess} | Fail: ${totalResults - totalSuccess}`);
  console.log('-'.repeat(60));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

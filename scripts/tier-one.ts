/**
 * Tier-1 experiments per the README's "Model retention policy": the latest
 * model of each product line, and nothing it supersedes. Membership is a
 * commitment to rerun on every eval-set change. Everything else exports as
 * tier 2: previously measured, dated, not rerun.
 */
export const TIER_ONE_EXPERIMENTS = [
  'claude-fable-5.2',
  'claude-opus-5.5',
  'claude-sonnet-5.5',
  'deepseek-v4-pro',
  'gemini-4-carbon',
  'gemini-4-neon',
  'glm-5.3',
  'gpt-6.2-astra-high', // Until gpt-6.3-astra-high has a complete run.
  'gpt-6.3-astra-high',
  'gpt-6.2-sol-high',
  'grok-4.7',
  'kimi-k3.1-pro',
  'minimax-m3',
  'muse-spark-open',
] as const;


export const TIER_1 = new Set<string>(TIER_ONE_EXPERIMENTS);

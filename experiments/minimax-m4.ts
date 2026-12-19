import type { ExperimentConfig } from '@vercel/agent-eval';

const config: ExperimentConfig = {
  agent: 'vercel-ai-gateway/opencode',
  model: 'vercel/minimax/minimax-m4',
  scripts: ['build'],
  runs: 4,
  earlyExit: true,
  // timeout copied from the predecessor minimax-m3 (no upstream next-evals-oss experiment found)
  timeout: 2400,
  sandbox: 'vercel',
};

export default config;

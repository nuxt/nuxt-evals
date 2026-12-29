import type { ExperimentConfig } from '@vercel/agent-eval';

const config: ExperimentConfig = {
  agent: 'vercel-ai-gateway/opencode',
  model: 'vercel/amazon/ergo-1.0',
  scripts: ['build'],
  runs: 4,
  earlyExit: true,
  // timeout is the repository default: ergo-1.0 has no predecessor and no upstream next-evals-oss experiment
  timeout: 720,
  sandbox: 'vercel',
};

export default config;

import type { ExperimentConfig } from '@vercel/agent-eval';

const config: ExperimentConfig = {
  agent: 'vercel-ai-gateway/opencode',
  model: 'vercel/reflection/beam',
  scripts: ['build'],
  runs: 4,
  earlyExit: true,
  // Repo default; next-evals-oss has no beam experiment and the line has no predecessor.
  timeout: 720,
  sandbox: 'vercel',
};

export default config;

import type { ExperimentConfig } from '@vercel/agent-eval';

const config: ExperimentConfig = {
  agent: 'vercel-ai-gateway/opencode',
  model: 'vercel/alibaba/qwen4-max',
  scripts: ['build'],
  runs: 4,
  earlyExit: true,
  // default timeout: no predecessor in this line and no upstream next-evals-oss experiment found
  timeout: 720,
  sandbox: 'vercel',
};

export default config;

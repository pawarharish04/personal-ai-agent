// Single source of truth for model + agent limits. Override via .env.
const path = require('path');
const os = require('os');

function intFromEnv(name, fallback) {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const config = {
  model: process.env.AGENT_MODEL || 'openai/gpt-oss-120b',
  maxSteps: intFromEnv('AGENT_MAX_STEPS', 12),
  maxTokens: intFromEnv('AGENT_MAX_TOKENS', 2048),
  recentMessages: intFromEnv('AGENT_RECENT_MESSAGES', 24),
  toolResultChars: intFromEnv('AGENT_TOOL_RESULT_CHARS', 6000),
  toolTimeoutMs: intFromEnv('AGENT_TOOL_TIMEOUT_MS', 60000),
  approvalTimeoutMs: intFromEnv('AGENT_APPROVAL_TIMEOUT_MS', 120000),
  // Jailed workspace for file/terminal/git tools. Defaults to ~/PersonalAgentWorkspace.
  workspaceDir: process.env.AGENT_WORKSPACE_DIR
    ? path.resolve(process.env.AGENT_WORKSPACE_DIR)
    : path.join(os.homedir(), 'PersonalAgentWorkspace'),
};

module.exports = { config };

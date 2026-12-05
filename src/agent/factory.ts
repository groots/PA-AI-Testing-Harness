import { AnthropicAgentProvider } from './anthropic-provider.js';
import { GeminiAgentProvider } from './gemini-provider.js';
import { OpenAIAgentProvider } from './openai-provider.js';
import { AgentProvider, ProviderName } from './provider.js';

export const VALID_PROVIDERS: readonly ProviderName[] = ['gemini', 'anthropic', 'openai'];

export function isProviderName(value: string): value is ProviderName {
  return (VALID_PROVIDERS as readonly string[]).includes(value);
}

export interface ResolveProviderOptions {
  explicitProvider?: ProviderName;
  manifestProvider?: ProviderName;
  env?: NodeJS.ProcessEnv;
}

export function resolveProviderName(options: ResolveProviderOptions = {}): ProviderName {
  const env = options.env ?? process.env;

  if (options.explicitProvider) {
    return options.explicitProvider;
  }
  if (options.manifestProvider) {
    return options.manifestProvider;
  }

  const envProvider = env.HARNESS_PROVIDER?.trim().toLowerCase();
  if (envProvider) {
    if (!isProviderName(envProvider)) {
      throw new Error(
        `Invalid HARNESS_PROVIDER="${env.HARNESS_PROVIDER}". Expected one of: ${VALID_PROVIDERS.join(', ')}.`,
      );
    }
    return envProvider;
  }

  // Single-key auto-detection: if exactly one provider's credentials are configured, select it automatically.
  const detected: ProviderName[] = [];
  if (env.GEMINI_API_KEY?.trim()) detected.push('gemini');
  if (env.ANTHROPIC_API_KEY?.trim()) detected.push('anthropic');
  if (env.OPENAI_API_KEY?.trim() || env.OPENAI_BASE_URL?.trim()) detected.push('openai');

  if (detected.length === 1) {
    return detected[0];
  }

  // Default to gemini for backward compatibility when multiple or no keys are set.
  return 'gemini';
}

export interface CreateAgentProviderOptions {
  explicitProvider?: ProviderName;
  manifestProvider?: ProviderName;
  model?: string;
  baseUrl?: string;
  env?: NodeJS.ProcessEnv;
}

export function createAgentProvider(options: CreateAgentProviderOptions = {}): AgentProvider {
  const env = options.env ?? process.env;
  const providerName = resolveProviderName({
    explicitProvider: options.explicitProvider,
    manifestProvider: options.manifestProvider,
    env,
  });

  // Friendly message if user hasn't configured ANY provider credentials yet
  const hasAnyKey = Boolean(
    env.GEMINI_API_KEY?.trim() ||
      env.ANTHROPIC_API_KEY?.trim() ||
      env.OPENAI_API_KEY?.trim() ||
      env.OPENAI_BASE_URL?.trim() ||
      options.baseUrl?.trim(),
  );
  if (!hasAnyKey && !options.explicitProvider && !options.manifestProvider && !env.HARNESS_PROVIDER) {
    throw new Error(
      'No LLM provider credentials configured. Set one of GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, or OPENAI_BASE_URL (for local Ollama) in your environment or .env file.',
    );
  }

  switch (providerName) {
    case 'gemini':
      return new GeminiAgentProvider({
        apiKey: env.GEMINI_API_KEY,
        model: options.model ?? env.GEMINI_MODEL,
      });
    case 'anthropic':
      return new AnthropicAgentProvider({
        apiKey: env.ANTHROPIC_API_KEY,
        model: options.model ?? env.ANTHROPIC_MODEL,
        baseUrl: options.baseUrl ?? env.ANTHROPIC_BASE_URL,
      });
    case 'openai':
      return new OpenAIAgentProvider({
        apiKey: env.OPENAI_API_KEY,
        model: options.model ?? env.OPENAI_MODEL,
        baseUrl: options.baseUrl ?? env.OPENAI_BASE_URL,
      });
  }
}

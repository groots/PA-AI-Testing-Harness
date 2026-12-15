import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AnthropicAgentProvider,
  AnthropicMessagesClient,
} from '../agent/anthropic-provider.js';
import {
  createAgentProvider,
  createFallbackAgentProvider,
  resolveProviderName,
} from '../agent/factory.js';
import {
  OpenAIAgentProvider,
  OpenAIChatClient,
} from '../agent/openai-provider.js';
import { AgentRunInput } from '../agent/provider.js';
import { ServiceLifecycleManager } from '../runner/lifecycle.js';
import { ToolRegistry } from '../tools/registry.js';
import { GitContext } from '../types.js';

const tempDirs: string[] = [];

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-provider-test-'));
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, 'app.ts'), 'export const ok = true;\n');
  return dir;
}

const dummyGit: GitContext = {
  isGitRepo: true,
  branch: 'feat/test',
  headSha: 'abc1234567890',
  shortSha: 'abc1234',
  baseRef: 'main...HEAD',
  dirty: false,
  changedFiles: ['app.ts'],
  diff: '+export const ok = true;',
  diffTruncated: false,
  warnings: [],
};

function makeRunInput(projectRoot: string, overrides: Partial<AgentRunInput> = {}): AgentRunInput {
  const tools = new ToolRegistry({
    projectRoot,
    allowedOrigins: ['http://localhost:3000'],
    screenshotsDir: path.join(projectRoot, 'shots'),
    lifecycle: new ServiceLifecycleManager(),
  });
  return {
    projectName: 'demo',
    projectRoot,
    gitContext: dummyGit,
    journeys: ['Home page loads cleanly'],
    serviceUrls: { web: 'http://localhost:3000' },
    maxSteps: 3,
    tools,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('provider factory & resolution', () => {
  it('follows precedence: CLI > manifest > HARNESS_PROVIDER > single-key auto-detect > gemini default', () => {
    expect(
      resolveProviderName({
        explicitProvider: 'openai',
        manifestProvider: 'anthropic',
        env: { HARNESS_PROVIDER: 'gemini', GEMINI_API_KEY: 'g' },
      }),
    ).toBe('openai');

    expect(
      resolveProviderName({
        manifestProvider: 'anthropic',
        env: { HARNESS_PROVIDER: 'gemini', GEMINI_API_KEY: 'g' },
      }),
    ).toBe('anthropic');

    expect(
      resolveProviderName({
        env: { HARNESS_PROVIDER: 'openai', GEMINI_API_KEY: 'g' },
      }),
    ).toBe('openai');

    // Single-key auto-detection
    expect(resolveProviderName({ env: { ANTHROPIC_API_KEY: 'sk-ant-1' } })).toBe('anthropic');
    expect(resolveProviderName({ env: { OPENAI_API_KEY: 'sk-openai-1' } })).toBe('openai');
    expect(resolveProviderName({ env: { OPENAI_BASE_URL: 'http://localhost:11434/v1' } })).toBe('openai');

    // Multiple keys fall back to gemini
    expect(
      resolveProviderName({ env: { GEMINI_API_KEY: 'g', ANTHROPIC_API_KEY: 'a' } }),
    ).toBe('gemini');
  });

  it('creates the matching provider and supports local Ollama without an API key', () => {
    const ant = createAgentProvider({ env: { ANTHROPIC_API_KEY: 'sk-ant-test' } });
    expect(ant.name).toBe('anthropic');

    const ollama = createAgentProvider({
      env: { OPENAI_BASE_URL: 'http://localhost:11434/v1', OPENAI_MODEL: 'qwen2.5-coder' },
    });
    expect(ollama.name).toBe('openai');

    expect(() => createAgentProvider({ env: {} })).toThrow(/No LLM provider credentials configured/);
    expect(() => resolveProviderName({ env: { HARNESS_PROVIDER: 'bogus' } })).toThrow(
      /Invalid HARNESS_PROVIDER/,
    );
  });

  it('resolves fallback provider/model and returns null when unconfigured or identical', () => {
    expect(
      createFallbackAgentProvider({
        primaryProviderName: 'gemini',
        primaryModel: 'gemini-3.5-flash-lite',
        env: { GEMINI_API_KEY: 'g' },
      }),
    ).toBeNull();

    // Same provider + same model -> null (avoid pointless retry loop)
    expect(
      createFallbackAgentProvider({
        primaryProviderName: 'gemini',
        primaryModel: 'gemini-3.5-flash-lite',
        explicitFallbackModel: 'gemini-3.5-flash-lite',
        env: { GEMINI_API_KEY: 'g' },
      }),
    ).toBeNull();

    // Gemini fallback model via GEMINI_FALLBACK_MODEL
    const modelFallback = createFallbackAgentProvider({
      primaryProviderName: 'gemini',
      primaryModel: 'gemini-3.5-flash-lite',
      env: { GEMINI_API_KEY: 'g', GEMINI_FALLBACK_MODEL: 'gemini-2.5-flash' },
    });
    expect(modelFallback?.providerName).toBe('gemini');
    expect(modelFallback?.model).toBe('gemini-2.5-flash');

    // Cross-provider fallback via HARNESS_FALLBACK_PROVIDER
    const providerFallback = createFallbackAgentProvider({
      primaryProviderName: 'gemini',
      env: {
        GEMINI_API_KEY: 'g',
        ANTHROPIC_API_KEY: 'a',
        HARNESS_FALLBACK_PROVIDER: 'anthropic',
        HARNESS_FALLBACK_MODEL: 'claude-sonnet-4-5',
      },
    });
    expect(providerFallback?.providerName).toBe('anthropic');
    expect(providerFallback?.model).toBe('claude-sonnet-4-5');
  });
});

describe('AnthropicAgentProvider', () => {
  it('runs tool loop, retries 529 overloaded_error, forces submit_verdict on final step, and attaches vision PNGs', async () => {
    const root = makeTempProject();
    const input = makeRunInput(root, { maxSteps: 2 });

    // Stub a tool call that returns an inline PNG attachment
    const originalExecute = input.tools.execute.bind(input.tools);
    input.tools.execute = async (step, name, args) => {
      if (name === 'browser_screenshot') {
        return {
          ok: true,
          result: { name: 'home', filePath: '/tmp/home.png', url: 'http://localhost:3000' },
          attachments: [
            { mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=', label: 'Home screenshot' },
          ],
        };
      }
      return originalExecute(step, name, args);
    };

    const recordedParams: Anthropic.MessageCreateParamsNonStreaming[] = [];
    let apiCalls = 0;

    const fakeClient: AnthropicMessagesClient = {
      messages: {
        create: async (params) => {
          apiCalls += 1;
          // Simulate transient Anthropic 529 overloaded error on first call
          if (apiCalls === 1) {
            throw Object.assign(new Error('Overloaded'), {
              status: 529,
              error: { type: 'overloaded_error' },
            });
          }

          recordedParams.push(params);

          if (recordedParams.length === 1) {
            return {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              model: params.model,
              stop_reason: 'tool_use',
              stop_sequence: null,
              usage: { input_tokens: 120, output_tokens: 30 },
              content: [
                {
                  type: 'tool_use',
                  id: 'toolu_1',
                  name: 'browser_screenshot',
                  input: { name: 'home' },
                },
              ],
            } as unknown as Anthropic.Message;
          }

          // Final step: submit_verdict must be forced via tool_choice
          return {
            id: 'msg_2',
            type: 'message',
            role: 'assistant',
            model: params.model,
            stop_reason: 'tool_use',
            stop_sequence: null,
            usage: { input_tokens: 200, output_tokens: 55 },
            content: [
              {
                type: 'tool_use',
                id: 'toolu_2',
                name: 'submit_verdict',
                input: {
                  status: 'pass',
                  summary: 'Anthropic verified home page cleanly.',
                  testedScenarios: [{ name: 'Home page', outcome: 'pass', notes: 'OK' }],
                  findings: [],
                  recommendedRegressionTests: [],
                },
              },
            ],
          } as unknown as Anthropic.Message;
        },
      },
    };

    const provider = new AnthropicAgentProvider({
      client: fakeClient,
      model: 'claude-sonnet-4-5',
      retryOptions: { baseDelayMs: 1, maxDelayMs: 10, sleep: async () => undefined },
    });

    const verdict = await provider.run(input);
    expect(verdict.status).toBe('pass');
    expect(verdict.metrics.provider).toBe('anthropic');
    expect(verdict.metrics.model).toBe('claude-sonnet-4-5');
    expect(verdict.metrics.stepsUsed).toBe(2);
    expect(verdict.metrics.inputTokens).toBe(320);
    expect(verdict.metrics.outputTokens).toBe(85);
    expect(apiCalls).toBe(3); // 1 failed 529 + 2 successful turns

    // Verify step 2 forced submit_verdict and included the base64 PNG image block in tool_result
    const secondCall = recordedParams[1];
    expect(secondCall.tool_choice).toEqual({ type: 'tool', name: 'submit_verdict' });
    const toolResultMsg = secondCall.messages.find(
      (m) => m.role === 'user' && Array.isArray(m.content),
    );
    expect(JSON.stringify(toolResultMsg)).toContain('"type":"image"');
    expect(JSON.stringify(toolResultMsg)).toContain('iVBORw0KGgo=');
  });
});

describe('OpenAIAgentProvider', () => {
  it('handles malformed JSON tool args, retries 429, respects vision=false, and forces submit_verdict', async () => {
    const root = makeTempProject();
    const input = makeRunInput(root, { maxSteps: 3, vision: false });

    const originalExecute = input.tools.execute.bind(input.tools);
    input.tools.execute = async (step, name, args) => {
      if (name === 'browser_screenshot') {
        return {
          ok: true,
          result: { name: 'home', filePath: '/tmp/home.png', url: 'http://localhost:3000' },
          attachments: [
            { mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=', label: 'Home screenshot' },
          ],
        };
      }
      return originalExecute(step, name, args);
    };

    const recordedParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming[] = [];
    let apiCalls = 0;

    const fakeClient: OpenAIChatClient = {
      chat: {
        completions: {
          create: async (params) => {
            apiCalls += 1;
            if (apiCalls === 1) {
              throw Object.assign(new Error('429 Rate limit reached'), { status: 429 });
            }

            recordedParams.push(params);

            if (recordedParams.length === 1) {
              // Emit malformed JSON arguments to test graceful recovery
              return {
                id: 'chatcmpl_1',
                object: 'chat.completion',
                created: 0,
                model: params.model,
                usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
                choices: [
                  {
                    index: 0,
                    finish_reason: 'tool_calls',
                    logprobs: null,
                    message: {
                      role: 'assistant',
                      content: null,
                      refusal: null,
                      tool_calls: [
                        {
                          id: 'call_bad',
                          type: 'function',
                          function: { name: 'list_project_files', arguments: '{not-json' },
                        },
                      ],
                    },
                  },
                ],
              } as OpenAI.Chat.Completions.ChatCompletion;
            }

            if (recordedParams.length === 2) {
              return {
                id: 'chatcmpl_2',
                object: 'chat.completion',
                created: 0,
                model: params.model,
                usage: { prompt_tokens: 150, completion_tokens: 25, total_tokens: 175 },
                choices: [
                  {
                    index: 0,
                    finish_reason: 'tool_calls',
                    logprobs: null,
                    message: {
                      role: 'assistant',
                      content: null,
                      refusal: null,
                      tool_calls: [
                        {
                          id: 'call_shot',
                          type: 'function',
                          function: {
                            name: 'browser_screenshot',
                            arguments: JSON.stringify({ name: 'home' }),
                          },
                        },
                      ],
                    },
                  },
                ],
              } as OpenAI.Chat.Completions.ChatCompletion;
            }

            return {
              id: 'chatcmpl_3',
              object: 'chat.completion',
              created: 0,
              model: params.model,
              usage: { prompt_tokens: 180, completion_tokens: 45, total_tokens: 225 },
              choices: [
                {
                  index: 0,
                  finish_reason: 'tool_calls',
                  logprobs: null,
                  message: {
                    role: 'assistant',
                    content: null,
                    refusal: null,
                    tool_calls: [
                      {
                        id: 'call_verdict',
                        type: 'function',
                        function: {
                          name: 'submit_verdict',
                          arguments: JSON.stringify({
                            status: 'pass',
                            summary: 'OpenAI verified everything cleanly.',
                            testedScenarios: [{ name: 'Home page', outcome: 'pass', notes: 'OK' }],
                            findings: [],
                            recommendedRegressionTests: [],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            } as OpenAI.Chat.Completions.ChatCompletion;
          },
        },
      },
    };

    const provider = new OpenAIAgentProvider({
      client: fakeClient,
      model: 'gpt-4o-mini',
      retryOptions: { baseDelayMs: 1, maxDelayMs: 10, sleep: async () => undefined },
    });

    const verdict = await provider.run(input);
    expect(verdict.status).toBe('pass');
    expect(verdict.metrics.provider).toBe('openai');
    expect(verdict.metrics.model).toBe('gpt-4o-mini');
    expect(verdict.metrics.stepsUsed).toBe(3);
    expect(verdict.metrics.inputTokens).toBe(430);
    expect(verdict.metrics.outputTokens).toBe(90);

    // Verify malformed JSON error was fed back to the model
    const secondCallStr = JSON.stringify(recordedParams[1].messages);
    expect(secondCallStr).toContain('Malformed JSON arguments for list_project_files');

    // Verify final step forced submit_verdict and vision=false omitted image_url parts
    const thirdCall = recordedParams[2];
    expect(thirdCall.tool_choice).toEqual({
      type: 'function',
      function: { name: 'submit_verdict' },
    });
    expect(JSON.stringify(thirdCall.messages)).not.toContain('image_url');
  });
});

import OpenAI from 'openai';
import { ExploratoryVerdict } from '../types.js';
import { buildSystemPrompt, buildTaskPrompt } from './prompts.js';
import { AgentProvider, AgentRunInput } from './provider.js';
import { callWithRetry, RetryOptions } from './retry.js';

export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

export interface OpenAIChatClient {
  chat: {
    completions: {
      create(
        params: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
      ): Promise<OpenAI.Chat.Completions.ChatCompletion>;
    };
  };
}

export interface OpenAIProviderOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  client?: OpenAIChatClient;
  retryOptions?: RetryOptions;
}

function isLocalBaseUrl(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  try {
    const parsed = new URL(baseUrl);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  } catch {
    return false;
  }
}

export class OpenAIAgentProvider implements AgentProvider {
  readonly name = 'openai';
  private readonly client: OpenAIChatClient;
  private readonly defaultModel: string;
  private readonly retryOptions?: RetryOptions;

  constructor(options: OpenAIProviderOptions = {}) {
    const baseUrl = options.baseUrl ?? process.env.OPENAI_BASE_URL;
    if (options.client) {
      this.client = options.client;
    } else {
      const envKey = options.apiKey ?? process.env.OPENAI_API_KEY;
      const apiKey = envKey || (isLocalBaseUrl(baseUrl) ? 'local' : undefined);
      if (!apiKey) {
        throw new Error(
          'OPENAI_API_KEY is not set. Set OPENAI_API_KEY (or point OPENAI_BASE_URL / --base-url to a local Ollama endpoint) to run the OpenAI-compatible exploratory agent.',
        );
      }
      this.client = new OpenAI({
        apiKey,
        ...(baseUrl ? { baseURL: baseUrl } : {}),
      });
    }
    this.defaultModel = options.model ?? process.env.OPENAI_MODEL ?? DEFAULT_OPENAI_MODEL;
    this.retryOptions = options.retryOptions;
  }

  async run(input: AgentRunInput): Promise<ExploratoryVerdict> {
    const startedAt = Date.now();
    const model = input.model ?? this.defaultModel;
    const visionEnabled = input.vision !== false;

    const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = input.tools
      .getDeclarations()
      .map((decl) => ({
        type: 'function',
        function: {
          name: decl.name,
          description: decl.description,
          parameters: decl.parametersJsonSchema,
        },
      }));

    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      {
        role: 'system',
        content: buildSystemPrompt(),
      },
      {
        role: 'user',
        content: buildTaskPrompt(input),
      },
    ];

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let stepsUsed = 0;

    for (let step = 1; step <= input.maxSteps; step += 1) {
      stepsUsed = step;
      const isFinalStep = step === input.maxSteps;

      if (isFinalStep) {
        messages.push({
          role: 'user',
          content:
            'You have reached the final step budget. Call submit_verdict now with all findings and evidence collected so far.',
        });
      }

      const response = await callWithRetry(
        () =>
          this.client.chat.completions.create({
            model,
            temperature: 0.2,
            tools,
            tool_choice: isFinalStep
              ? { type: 'function', function: { name: 'submit_verdict' } }
              : 'auto',
            messages,
          }),
        {
          onRetry: (attempt, delayMs) => {
            console.error(
              `[harness] OpenAI-compatible provider rate-limited/unavailable (retry ${attempt}/4 in ${(delayMs / 1000).toFixed(1)}s)...`,
            );
          },
          ...this.retryOptions,
        },
      );

      totalInputTokens += response.usage?.prompt_tokens ?? 0;
      totalOutputTokens += response.usage?.completion_tokens ?? 0;

      const assistantMsg = response.choices?.[0]?.message;
      if (assistantMsg) {
        messages.push({
          role: 'assistant',
          content: assistantMsg.content ?? null,
          ...(assistantMsg.tool_calls && assistantMsg.tool_calls.length > 0
            ? { tool_calls: assistantMsg.tool_calls }
            : {}),
        });
      }

      const toolCalls = assistantMsg?.tool_calls ?? [];
      if (toolCalls.length === 0) {
        messages.push({
          role: 'user',
          content:
            'Please continue using tools to verify the application, or call submit_verdict to finish.',
        });
        continue;
      }

      const pendingImages: Array<{ label?: string; mimeType: string; dataBase64: string }> = [];

      for (const call of toolCalls) {
        if (call.type !== 'function') continue;

        const toolName = call.function.name;
        let parsedArgs: Record<string, unknown>;
        try {
          const parsed = call.function.arguments ? JSON.parse(call.function.arguments) : {};
          parsedArgs =
            parsed && typeof parsed === 'object' && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : {};
        } catch (parseErr) {
          const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({
              error: `Malformed JSON arguments for ${toolName}: ${msg}. Please retry with valid JSON.`,
            }),
          });
          continue;
        }

        const execOut = await input.tools.execute(step, toolName, parsedArgs);

        if (execOut.verdict) {
          return {
            ...execOut.verdict,
            metrics: {
              provider: this.name,
              model,
              stepsUsed,
              durationMs: Date.now() - startedAt,
              inputTokens: totalInputTokens || undefined,
              outputTokens: totalOutputTokens || undefined,
            },
          };
        }

        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(execOut.result),
        });

        if (visionEnabled && execOut.attachments) {
          for (const attachment of execOut.attachments) {
            pendingImages.push(attachment);
          }
        }
      }

      if (pendingImages.length > 0) {
        const imageParts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
          {
            type: 'text',
            text: 'Captured browser screenshot(s) from the preceding tool call(s) for visual inspection:',
          },
        ];
        for (const img of pendingImages) {
          if (img.label) {
            imageParts.push({ type: 'text', text: img.label });
          }
          imageParts.push({
            type: 'image_url',
            image_url: {
              url: `data:${img.mimeType};base64,${img.dataBase64}`,
            },
          });
        }
        messages.push({
          role: 'user',
          content: imageParts,
        });
      }
    }

    throw new Error(
      `OpenAI agent exceeded ${input.maxSteps} steps without submitting a valid verdict.`,
    );
  }
}

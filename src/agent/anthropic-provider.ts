import Anthropic from '@anthropic-ai/sdk';
import { ExploratoryVerdict } from '../types.js';
import { buildSystemPrompt, buildTaskPrompt } from './prompts.js';
import { AgentProvider, AgentRunInput } from './provider.js';
import { callWithRetry, RetryOptions } from './retry.js';

export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-4-5';

export interface AnthropicMessagesClient {
  messages: {
    create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
  };
}

export interface AnthropicProviderOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  client?: AnthropicMessagesClient;
  retryOptions?: RetryOptions;
}

export class AnthropicAgentProvider implements AgentProvider {
  readonly name = 'anthropic';
  private readonly client: AnthropicMessagesClient;
  private readonly defaultModel: string;
  private readonly retryOptions?: RetryOptions;

  constructor(options: AnthropicProviderOptions = {}) {
    if (options.client) {
      this.client = options.client;
    } else {
      const apiKey = options.apiKey ?? process.env.ANTHROPIC_API_KEY;
      if (!apiKey) {
        throw new Error(
          'ANTHROPIC_API_KEY is not set. Set it in your environment or .env file to run the Anthropic exploratory agent.',
        );
      }
      this.client = new Anthropic({
        apiKey,
        ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
      });
    }
    this.defaultModel = options.model ?? process.env.ANTHROPIC_MODEL ?? DEFAULT_ANTHROPIC_MODEL;
    this.retryOptions = options.retryOptions;
  }

  async run(input: AgentRunInput): Promise<ExploratoryVerdict> {
    const startedAt = Date.now();
    const model = input.model ?? this.defaultModel;
    const visionEnabled = input.vision !== false;

    const tools: Anthropic.Tool[] = input.tools.getDeclarations().map((decl) => ({
      name: decl.name,
      description: decl.description,
      input_schema: decl.parametersJsonSchema as Anthropic.Tool.InputSchema,
    }));

    const system = buildSystemPrompt();
    const messages: Anthropic.MessageParam[] = [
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
          this.client.messages.create({
            model,
            max_tokens: 4096,
            temperature: 0.2,
            system,
            tools,
            tool_choice: isFinalStep
              ? { type: 'tool', name: 'submit_verdict' }
              : { type: 'auto' },
            messages,
          }),
        {
          onRetry: (attempt, delayMs) => {
            console.error(
              `[harness] Anthropic rate-limited/overloaded (retry ${attempt}/4 in ${(delayMs / 1000).toFixed(1)}s)...`,
            );
          },
          ...this.retryOptions,
        },
      );

      totalInputTokens += response.usage?.input_tokens ?? 0;
      totalOutputTokens += response.usage?.output_tokens ?? 0;

      messages.push({
        role: 'assistant',
        content: response.content,
      });

      const toolUses = response.content.filter(
        (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
      );

      if (toolUses.length === 0) {
        messages.push({
          role: 'user',
          content:
            'Please continue using tools to verify the application, or call submit_verdict to finish.',
        });
        continue;
      }

      const toolResultBlocks: Anthropic.ToolResultBlockParam[] = [];

      for (const call of toolUses) {
        const args = (call.input && typeof call.input === 'object'
          ? call.input
          : {}) as Record<string, unknown>;
        const execOut = await input.tools.execute(step, call.name, args);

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

        const contentParts: Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam> = [
          {
            type: 'text',
            text: JSON.stringify(execOut.result),
          },
        ];

        if (visionEnabled && execOut.attachments) {
          for (const attachment of execOut.attachments) {
            if (attachment.label) {
              contentParts.push({ type: 'text', text: attachment.label });
            }
            if (attachment.mimeType === 'image/png') {
              contentParts.push({
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: 'image/png',
                  data: attachment.dataBase64,
                },
              });
            }
          }
        }

        toolResultBlocks.push({
          type: 'tool_result',
          tool_use_id: call.id,
          is_error: !execOut.ok,
          content: contentParts,
        });
      }

      messages.push({
        role: 'user',
        content: toolResultBlocks,
      });
    }

    throw new Error(
      `Anthropic agent exceeded ${input.maxSteps} steps without submitting a valid verdict.`,
    );
  }
}

import {
  Content,
  FunctionCallingConfigMode,
  FunctionDeclaration,
  GoogleGenAI,
  Part,
} from '@google/genai';
import { ExploratoryVerdict } from '../types.js';
import { buildSystemPrompt, buildTaskPrompt } from './prompts.js';
import { AgentProvider, AgentRunInput } from './provider.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (attempt: number, delayMs: number, reason: string) => void;
}

export function isRetryableGeminiError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { status?: number; code?: number; message?: string };
  if (record.status === 429 || record.status === 503 || record.code === 429 || record.code === 503) {
    return true;
  }
  const msg = String(record.message ?? err).toUpperCase();
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('RATE LIMIT') ||
    msg.includes('TOO MANY REQUESTS') ||
    msg.includes('OVERLOADED')
  );
}

export function parseRetryDelayMs(err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  // Matches hints like "retry in 12.5s", "retryDelay": "15s", or "Retry-After: 20"
  const secMatch =
    msg.match(/retry(?:\s+in|Delay["']?\s*[:=]\s*["']?)\s*(\d+(?:\.\d+)?)\s*s/i) ??
    msg.match(/retry-after["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/i);
  if (secMatch) {
    const secs = Number(secMatch[1]);
    if (!Number.isNaN(secs) && secs > 0) {
      return Math.ceil(secs * 1000);
    }
  }
  return null;
}

export async function callWithRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 4;
  const baseDelayMs = options.baseDelayMs ?? 3_000;
  const maxDelayMs = options.maxDelayMs ?? 60_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !isRetryableGeminiError(err)) {
        throw err;
      }
      attempt += 1;
      const hintedMs = parseRetryDelayMs(err);
      const expBackoffMs = baseDelayMs * Math.pow(2, attempt - 1);
      const jitterMs = Math.floor(Math.random() * 500);
      const delayMs = Math.min(maxDelayMs, Math.max(hintedMs ?? 0, expBackoffMs) + jitterMs);
      const reason = err instanceof Error ? err.message.slice(0, 120) : String(err);
      options.onRetry?.(attempt, delayMs, reason);
      await sleep(delayMs);
    }
  }
}

export class GeminiAgentProvider implements AgentProvider {
  readonly name = 'gemini';
  private readonly apiKey: string;
  private readonly defaultModel: string;

  constructor(options: { apiKey?: string; model?: string } = {}) {
    const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error(
        'GEMINI_API_KEY is not set. Set it in your environment or .env file to run the Gemini exploratory agent.',
      );
    }
    this.apiKey = apiKey;
    this.defaultModel = options.model ?? process.env.GEMINI_MODEL ?? DEFAULT_GEMINI_MODEL;
  }

  async run(input: AgentRunInput): Promise<ExploratoryVerdict> {
    const startedAt = Date.now();
    const model = input.model ?? this.defaultModel;
    const ai = new GoogleGenAI({ apiKey: this.apiKey });

    const functionDeclarations: FunctionDeclaration[] = input.tools
      .getDeclarations()
      .map((decl) => ({
        name: decl.name,
        description: decl.description,
        parametersJsonSchema: decl.parametersJsonSchema,
      }));

    const systemInstruction = buildSystemPrompt();
    const contents: Content[] = [
      {
        role: 'user',
        parts: [{ text: buildTaskPrompt(input) }],
      },
    ];

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let stepsUsed = 0;

    for (let step = 1; step <= input.maxSteps; step += 1) {
      stepsUsed = step;
      const isFinalStep = step === input.maxSteps;

      if (isFinalStep) {
        contents.push({
          role: 'user',
          parts: [
            {
              text: 'You have reached the final step budget. Call submit_verdict now with all findings and evidence collected so far.',
            },
          ],
        });
      }

      const response = await callWithRetry(
        () =>
          ai.models.generateContent({
            model,
            contents,
            config: {
              systemInstruction,
              temperature: 0.2,
              tools: [{ functionDeclarations }],
              toolConfig: isFinalStep
                ? {
                    functionCallingConfig: {
                      mode: FunctionCallingConfigMode.ANY,
                      allowedFunctionNames: ['submit_verdict'],
                    },
                  }
                : {
                    functionCallingConfig: {
                      mode: FunctionCallingConfigMode.AUTO,
                    },
                  },
            },
          }),
        {
          onRetry: (attempt, delayMs) => {
            console.error(
              `[harness] Gemini rate-limited/unavailable (retry ${attempt}/4 in ${(delayMs / 1000).toFixed(1)}s)...`,
            );
          },
        },
      );

      totalInputTokens += response.usageMetadata?.promptTokenCount ?? 0;
      totalOutputTokens += response.usageMetadata?.candidatesTokenCount ?? 0;

      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) {
        contents.push(modelContent);
      }

      const calls = response.functionCalls ?? [];
      if (calls.length === 0) {
        // Model replied with plain text without calling a tool — prompt it to submit_verdict.
        contents.push({
          role: 'user',
          parts: [
            {
              text: 'Please continue using tools to verify the application, or call submit_verdict to finish.',
            },
          ],
        });
        continue;
      }

      const responseParts: Part[] = [];
      const attachmentParts: Part[] = [];

      for (const call of calls) {
        const toolName = call.name ?? 'unknown';
        const args = (call.args ?? {}) as Record<string, unknown>;
        const execOut = await input.tools.execute(step, toolName, args);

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

        responseParts.push({
          functionResponse: {
            name: toolName,
            id: call.id,
            response: execOut.result,
          },
        });

        if (execOut.attachments) {
          for (const attachment of execOut.attachments) {
            if (attachment.label) {
              attachmentParts.push({ text: attachment.label });
            }
            attachmentParts.push({
              inlineData: {
                mimeType: attachment.mimeType,
                data: attachment.dataBase64,
              },
            });
          }
        }
      }

      contents.push({
        role: 'user',
        parts: [...responseParts, ...attachmentParts],
      });
    }

    throw new Error(
      `Gemini agent exceeded ${input.maxSteps} steps without submitting a valid verdict.`,
    );
  }
}

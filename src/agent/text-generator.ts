import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import OpenAI from 'openai';
import { DEFAULT_ANTHROPIC_MODEL } from './anthropic-provider.js';
import { resolveProviderName } from './factory.js';
import { DEFAULT_GEMINI_MODEL } from './gemini-provider.js';
import { DEFAULT_OPENAI_MODEL } from './openai-provider.js';
import { ProviderName } from './provider.js';
import { callWithRetry } from './retry.js';

export interface TextGenerationOptions {
  provider?: ProviderName;
  model?: string;
  baseUrl?: string;
  env?: NodeJS.ProcessEnv;
}

export interface TextGenerationResult {
  provider: ProviderName;
  model: string;
  text: string;
}

export async function generateTextCompletion(
  systemInstruction: string,
  userPrompt: string,
  options: TextGenerationOptions = {},
): Promise<TextGenerationResult> {
  const env = options.env ?? process.env;
  const provider = resolveProviderName({
    explicitProvider: options.provider,
    env,
  });

  switch (provider) {
    case 'gemini': {
      const apiKey = env.GEMINI_API_KEY;
      if (!apiKey) {
        throw new Error('GEMINI_API_KEY is not set. Pass --template-only or configure a provider key.');
      }
      const model = options.model ?? env.GEMINI_MODEL ?? DEFAULT_GEMINI_MODEL;
      const ai = new GoogleGenAI({ apiKey });
      const res = await callWithRetry(() =>
        ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          config: { systemInstruction, temperature: 0.2 },
        }),
      );
      return { provider, model, text: res.text ?? '' };
    }
    case 'anthropic': {
      const apiKey = env.ANTHROPIC_API_KEY;
      if (!apiKey) {
        throw new Error('ANTHROPIC_API_KEY is not set. Pass --template-only or configure a provider key.');
      }
      const model = options.model ?? env.ANTHROPIC_MODEL ?? DEFAULT_ANTHROPIC_MODEL;
      const baseURL = options.baseUrl ?? env.ANTHROPIC_BASE_URL;
      const client = new Anthropic({ apiKey, ...(baseURL ? { baseURL } : {}) });
      const res = await callWithRetry(() =>
        client.messages.create({
          model,
          max_tokens: 4096,
          system: systemInstruction,
          messages: [{ role: 'user', content: userPrompt }],
        }),
      );
      const text = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      return { provider, model, text };
    }
    case 'openai': {
      const baseURL = options.baseUrl ?? env.OPENAI_BASE_URL;
      const isLocal = Boolean(
        baseURL && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?/i.test(baseURL),
      );
      const apiKey = env.OPENAI_API_KEY || (isLocal ? 'local' : undefined);
      if (!apiKey) {
        throw new Error('OPENAI_API_KEY is not set. Pass --template-only or configure a provider key.');
      }
      const model = options.model ?? env.OPENAI_MODEL ?? DEFAULT_OPENAI_MODEL;
      const client = new OpenAI({ apiKey, ...(baseURL ? { baseURL } : {}) });
      const res = await callWithRetry(() =>
        client.chat.completions.create({
          model,
          temperature: 0.2,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: userPrompt },
          ],
        }),
      );
      const text = res.choices?.[0]?.message?.content ?? '';
      return { provider, model, text };
    }
  }
}

import { describe, expect, it } from 'vitest';
import {
  callWithRetry,
  DEFAULT_GEMINI_MODEL,
  isRetryableGeminiError,
  parseRetryDelayMs,
} from '../agent/gemini-provider.js';

describe('Gemini retry & backoff logic', () => {
  it('defaults to gemini-3.5-flash-lite', () => {
    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
  });

  it('classifies 429/503/RESOURCE_EXHAUSTED as retryable and 404/401 as non-retryable', () => {
    expect(isRetryableGeminiError({ status: 429, message: 'Too Many Requests' })).toBe(true);
    expect(isRetryableGeminiError({ status: 503, message: 'Service Unavailable' })).toBe(true);
    expect(isRetryableGeminiError(new Error('RESOURCE_EXHAUSTED: quota exceeded'))).toBe(true);

    expect(isRetryableGeminiError({ status: 404, message: 'Model not found' })).toBe(false);
    expect(isRetryableGeminiError({ status: 401, message: 'Invalid API key' })).toBe(false);
  });

  it('parses retry delay hints in seconds', () => {
    expect(parseRetryDelayMs(new Error('Please retry in 12.5s'))).toBe(12_500);
    expect(parseRetryDelayMs(new Error('{"retryDelay":"15s"}'))).toBe(15_000);
    expect(parseRetryDelayMs(new Error('Generic error'))).toBeNull();
  });

  it('retries transient 429 errors and returns on subsequent success', async () => {
    let calls = 0;
    const delays: number[] = [];

    const result = await callWithRetry(
      async () => {
        calls += 1;
        if (calls < 3) {
          throw Object.assign(new Error('429 RESOURCE_EXHAUSTED: retry in 2s'), { status: 429 });
        }
        return 'ok';
      },
      {
        maxRetries: 4,
        baseDelayMs: 100,
        maxDelayMs: 5_000,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(result).toBe('ok');
    expect(calls).toBe(3);
    expect(delays).toHaveLength(2);
    expect(delays[0]).toBeGreaterThanOrEqual(2_000);
  });

  it('does not retry non-retryable errors', async () => {
    let calls = 0;
    await expect(
      callWithRetry(
        async () => {
          calls += 1;
          throw Object.assign(new Error('404 Not Found'), { status: 404 });
        },
        {
          maxRetries: 3,
          sleep: async () => undefined,
        },
      ),
    ).rejects.toThrow(/404/);
    expect(calls).toBe(1);
  });
});

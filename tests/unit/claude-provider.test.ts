import { generateText, Output } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { claude, claudeModelIds, TESTED_CLAUDE_MODELS } from '@/lib/rag/claude';
import { answerCandidates, resetProviders, rewriteCandidates } from '@/lib/rag/provider';

const KEYS = [
  'XAI_API_KEY',
  'CLAUDE_CLI_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'CEREBRAS_API_KEY',
  'OPENROUTER_API_KEY',
] as const;

beforeEach(() => {
  for (const key of KEYS) vi.stubEnv(key, '');
  resetProviders();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetProviders();
});

describe('claudeModelIds', () => {
  it('means the tested model until the list is known', () => {
    expect(claudeModelIds('haiku', [])).toEqual([TESTED_CLAUDE_MODELS.haiku]);
  });

  it('prefers a newer model of the tier and keeps the tested one behind it', () => {
    const ids = ['claude-haiku-9', 'claude-haiku-9-1', 'claude-sonnet-10', 'claude-haiku-10-20990101'];
    expect(claudeModelIds('haiku', ids)).toEqual(['claude-haiku-9-1', TESTED_CLAUDE_MODELS.haiku]);
  });

  it('ignores a list that only holds older models', () => {
    expect(claudeModelIds('haiku', ['claude-haiku-4-5'])).toEqual([TESTED_CLAUDE_MODELS.haiku]);
  });

  it('uses a full id as given', () => {
    expect(claudeModelIds('claude-haiku-4-5', ['claude-haiku-9'])).toEqual(['claude-haiku-4-5']);
  });
});

describe('Claude in the chain', () => {
  it('is left out without its own key, even with an Anthropic one set', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'someone-elses');
    expect(claude()).toBeNull();
    expect(() => rewriteCandidates()).toThrow(/CLAUDE_CLI_API_KEY/);
  });

  it('is enough on its own, for rewrites and answers', () => {
    vi.stubEnv('CLAUDE_CLI_API_KEY', 'test-key');
    vi.stubGlobal('fetch', async () => Response.json({ data: [] }));
    expect(rewriteCandidates().map((c) => c.name)).toEqual([`claude/${TESTED_CLAUDE_MODELS.haiku}`]);
    expect(answerCandidates().map((c) => c.name)).toEqual([`claude/${TESTED_CLAUDE_MODELS.sonnet}`]);
  });

  it('picks up the published list, reading it once', async () => {
    vi.stubEnv('CLAUDE_CLI_API_KEY', 'test-key');
    const fetched = vi.fn(async () => Response.json({ data: [{ id: 'claude-haiku-9' }] }));
    vi.stubGlobal('fetch', fetched);
    rewriteCandidates();
    await vi.waitFor(() =>
      expect(rewriteCandidates().map((c) => c.name)).toEqual(['claude/claude-haiku-9', `claude/${TESTED_CLAUDE_MODELS.haiku}`]),
    );
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('still answers with the tested model when the list cannot be read', async () => {
    vi.stubEnv('CLAUDE_CLI_API_KEY', 'test-key');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetched = vi.fn(async () => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', fetched);
    rewriteCandidates();
    await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
    expect(rewriteCandidates().map((c) => c.name)).toEqual([`claude/${TESTED_CLAUDE_MODELS.haiku}`]);
  });

  it('sends the schema natively and no temperature, which current models refuse', async () => {
    vi.stubEnv('CLAUDE_CLI_API_KEY', 'test-key');
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('/models?')) return Response.json({ data: [] });
      expect(String(url)).toBe('https://claude-api.checkleaked.com/v1/messages');
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'offline' } }, { status: 400 });
    });
    await generateText({
      model: rewriteCandidates()[0]!.model,
      prompt: 'x',
      temperature: 0,
      maxRetries: 0,
      output: Output.object({ schema: z.object({ queries: z.array(z.string()) }) }),
    }).catch(() => {});
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty('temperature');
    expect(bodies[0]).not.toHaveProperty('tool_choice');
    expect(JSON.stringify(bodies[0])).toContain('json_schema');
  });
});

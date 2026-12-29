import { createAnthropic, type AnthropicProvider } from '@ai-sdk/anthropic';
import { wrapLanguageModel, type LanguageModelMiddleware } from 'ai';
import { logWarn } from '@/lib/log';

/**
 * Claude, through the operator's subscription gateway rather than Anthropic's
 * own endpoint: it speaks the same Messages API and takes a key of this
 * project's own. Only `CLAUDE_CLI_API_KEY` switches it on; the SDK's
 * `ANTHROPIC_*` variables are never read, so a key set for another tool is not
 * spent here.
 *
 * Callers name a tier, not a version. The gateway refuses the bare alias
 * (`model: haiku` is a 404), so the newest model of the tier is picked from
 * the list it publishes. The list is read in the background, at most every six
 * hours, and nobody waits for it: until it arrives, and whenever it cannot be
 * read, the tier means the model this code was tested with.
 */

export type ClaudeTier = 'sonnet' | 'haiku';

/** The newest model of each tier this code has been run against. */
export const TESTED_CLAUDE_MODELS: Readonly<Record<ClaudeTier, string>> = {
  sonnet: 'claude-sonnet-5-6',
  haiku: 'claude-haiku-5-5',
};

const BASE_URL = 'https://claude-api.checkleaked.com/v1';
const LIST_TTL_MS = 6 * 60 * 60 * 1000;
const LIST_RETRY_MS = 10 * 60 * 1000;
const LIST_TIMEOUT_MS = 5_000;

let cached: AnthropicProvider | null = null;
let listed: readonly string[] = [];
let readAgainAt = 0;

/** A tier's version as one number; undated ids only, so snapshots are never picked. */
function versionOf(id: string, tier: ClaudeTier): number | null {
  const match = /^claude-(sonnet|haiku)-(\d{1,2})(?:-(\d{1,2}))?$/.exec(id);
  return match && match[1] === tier ? Number(match[2]) * 100 + Number(match[3] ?? 0) : null;
}

/**
 * The model ids to try for `model`, best first. A full id is used as given. A
 * tier is its newest listed model, with the tested one behind it when they
 * differ: a new model can refuse what the last one accepted.
 */
export function claudeModelIds(model: string, ids: readonly string[] = listed): string[] {
  if (!Object.hasOwn(TESTED_CLAUDE_MODELS, model)) return [model];
  const tier = model as ClaudeTier;
  const tested = TESTED_CLAUDE_MODELS[tier];
  let newest = tested;
  for (const id of ids) {
    if ((versionOf(id, tier) ?? 0) > (versionOf(newest, tier) ?? 0)) newest = id;
  }
  return newest === tested ? [tested] : [newest, tested];
}

async function readModels(apiKey: string): Promise<void> {
  try {
    const response = await fetch(`${BASE_URL}/models?limit=100`, {
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as { data?: { id?: unknown }[] };
    listed = (body.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string');
  } catch (error) {
    readAgainAt = Date.now() + LIST_RETRY_MS;
    logWarn('claude', 'could not list the models; using the tested ones', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** The provider, or null with no key configured. */
export function claude(): AnthropicProvider | null {
  const apiKey = process.env.CLAUDE_CLI_API_KEY;
  if (!apiKey) return null;
  if (Date.now() >= readAgainAt) {
    readAgainAt = Date.now() + LIST_TTL_MS;
    void readModels(apiKey);
  }
  cached ??= createAnthropic({ apiKey, baseURL: BASE_URL });
  return cached;
}

/**
 * What the current models need and this version of the SDK, older than them,
 * does not know. They refuse a `temperature` with a 400, so it is dropped; and
 * they take a JSON schema natively, where the SDK would force a tool call on a
 * model it has never heard of.
 */
const currentModels: LanguageModelMiddleware = {
  transformParams: async ({ params }) => ({
    ...params,
    temperature: undefined,
    providerOptions: {
      ...params.providerOptions,
      anthropic: { structuredOutputMode: 'outputFormat', ...params.providerOptions?.anthropic },
    },
  }),
};

export function forClaude(model: ReturnType<AnthropicProvider>): ReturnType<typeof wrapLanguageModel> {
  return wrapLanguageModel({ model, middleware: currentModels });
}

/** Test-only: forget the memoised provider and the model list. */
export function resetClaudeProvider(): void {
  cached = null;
  listed = [];
  readAgainAt = 0;
}

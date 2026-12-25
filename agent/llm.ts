import { ChatOpenAI } from '@langchain/openai';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import type { EngagementConfig } from './types.ts';

/** One ChatOpenAI instance per engagement, built from the request's config. Nothing hardcoded. */
export function makeModel(config: EngagementConfig): ChatOpenAI {
  if (!config.baseUrl || !config.model) {
    throw new Error('model config requires baseUrl and model');
  }
  return new ChatOpenAI({
    model: config.model,
    temperature: config.temperature,
    apiKey: config.apiKey || 'not-required',
    maxRetries: 1,
    timeout: 120_000,
    configuration: { baseURL: config.baseUrl },
  });
}

/** Pull the first JSON object out of a model response, tolerating fences and prose. */
export function extractJson<T>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('model response contained no JSON object');
  return JSON.parse(body.slice(start, end + 1)) as T;
}

/** Ask for JSON, validate with a predicate, retry once with the parse error attached. */
export async function askJson<T>(
  model: ChatOpenAI,
  system: string,
  user: string,
  validate: (value: unknown) => T,
  attempts = 3,
): Promise<T> {
  let lastError = '';
  let prompt = user;
  for (let i = 0; i < attempts; i++) {
    const res = await model.invoke([new SystemMessage(system), new HumanMessage(prompt)]);
    const text = typeof res.content === 'string' ? res.content : JSON.stringify(res.content);
    try {
      return validate(extractJson<unknown>(text));
    } catch (err) {
      lastError = (err as Error).message;
      prompt = `${user}\n\nYour previous reply was rejected: ${lastError}\nReply with one JSON object only, no prose.`;
    }
  }
  throw new Error(`model did not return usable JSON after ${attempts} attempts: ${lastError}`);
}

/** Real call used by "Test connection". Throws the real provider error. */
export async function testConnection(config: EngagementConfig): Promise<{ ok: true; text: string; ms: number }> {
  const model = makeModel({ ...config, temperature: 0 });
  const started = Date.now();
  const res = await model.invoke([new HumanMessage('Reply with the single word: connected')]);
  const text = typeof res.content === 'string' ? res.content : JSON.stringify(res.content);
  return { ok: true, text: text.trim().slice(0, 200), ms: Date.now() - started };
}

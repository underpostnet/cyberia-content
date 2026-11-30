/**
 * The client of the Anthropic Messages API: one JSON answer per request, on a fixed model, with the
 * token usage the API reports, its estimated cost, and the model and stop reason of the answer. The key
 * comes from `ANTHROPIC_API_KEY` and goes only into the `x-api-key` header; `ANTHROPIC_BASE_URL` names
 * another endpoint, such as a proxy. No log line names the provider or the model.
 *
 * @module src/generator/anthropic-client.js
 */

const API_VERSION = '2026-10-21';

/** The provider and the model of every generation. A request never chooses them. */
const PROVIDER = 'anthropic';
const MODEL = 'claude-haiku-5-5';

/** How much the model thinks: the level for strict schema and rule following. A request never chooses it. */
const EFFORT = 'high';

/**
 * The list prices of the model, in USD per million tokens: a prompt over `longPrompt` tokens takes the
 * `long` card. The estimate of a call cost names `version`.
 */
export const PRICING = Object.freeze({
  version: '2026-11-19',
  longPrompt: 100000,
  standard: Object.freeze({ input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }),
  long: Object.freeze({ input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }),
});

/**
 * The token usage of answers, summed: the fields the API reports, zero when it reports none.
 * @param {Array<Object>} usages - `usage` of each message.
 * @returns {{inputTokens:number, outputTokens:number, cacheReadTokens:number, cacheWriteTokens:number}}
 */
export const usageOf = (usages) => {
  const sum = (field) => usages.reduce((total, usage) => total + (usage?.[field] ?? 0), 0);
  return {
    inputTokens: sum('input_tokens'),
    outputTokens: sum('output_tokens'),
    cacheReadTokens: sum('cache_read_input_tokens'),
    cacheWriteTokens: sum('cache_creation_input_tokens'),
  };
};

/**
 * The estimated cost of answers at {@link PRICING}, each on the card of its prompt length: an
 * estimate, never a bill.
 * @param {Array<Object>} usages - `usage` of each message.
 * @returns {{usd:number, pricing:string}}
 */
export const costOf = (usages) => {
  const micros = usages.reduce((total, usage) => {
    const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = usageOf([usage]);
    const card =
      inputTokens + cacheReadTokens + cacheWriteTokens > PRICING.longPrompt ? PRICING.long : PRICING.standard;
    return (
      total +
      inputTokens * card.input +
      outputTokens * card.output +
      cacheReadTokens * card.cacheRead +
      cacheWriteTokens * card.cacheWrite
    );
  }, 0);
  return { usd: Math.round(micros) / 1e6, pricing: PRICING.version };
};

/** The output limit of one answer, thinking included. */
const MAX_TOKENS = 64000;

/** The longest one request runs, in ms. */
export const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

/** The retries of a transient failure; each waits twice as long as the one before, from this wait. */
const RETRIES = 2;
const BACKOFF_MS = 2000;

/** The longest wait a `retry-after` header can ask for. */
const RETRY_AFTER_LIMIT_MS = 60000;

/**
 * A failed request. `permanent`: the same request fails the same way again. `transient`: this client
 * tries it again. Neither: the caller decides, such as after a timeout.
 */
const failure = (message, { permanent = false, transient = false, retryAfterMs } = {}) =>
  Object.assign(new Error(message), { permanent, transient, retryAfterMs });

/**
 * The wait a `retry-after` header asks for, in ms, or undefined.
 * @param {Headers} headers
 * @returns {number|undefined}
 */
export function retryAfterOf(headers) {
  const seconds = Number.parseFloat(headers.get('retry-after') ?? '');
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.min(RETRY_AFTER_LIMIT_MS, Math.ceil(seconds * 1000))
    : undefined;
}

/**
 * One JSON object from the text of an answer; a markdown fence around it is allowed.
 * @param {string} text
 * @returns {Object}
 */
export function parseJson(text) {
  const fence = String(text).match(/```(?:json)?\s*([\s\S]*?)```/i);
  try {
    return JSON.parse((fence ? fence[1] : String(text)).trim());
  } catch {
    throw failure('The LLM answer is not one JSON object', { transient: true });
  }
}

/** The JSON object of a complete answer. */
function answerOf({ stop_reason: stop, stop_details: details, content = [] }) {
  if (stop === 'refusal')
    throw failure(`The LLM declined the request${details?.category ? ` (${details.category})` : ''}`);
  if (stop === 'max_tokens') throw failure('The LLM answer reached its output limit');
  return parseJson(
    content
      .filter(({ type }) => type === 'text')
      .map(({ text }) => text)
      .join(''),
  );
}

export class AnthropicClient {
  /**
   * @param {Object} [options]
   * @param {string} [options.apiKey] - `ANTHROPIC_API_KEY` by default.
   * @param {string} [options.baseUrl] - `ANTHROPIC_BASE_URL`, else the Anthropic API.
   * @param {number} [options.timeout] - The timeout of one request, in ms.
   * @param {(line:string)=>void} [options.log]
   * @param {typeof fetch} [options.fetch]
   * @throws {Error} `permanent` without a key.
   */
  constructor({
    apiKey = process.env.ANTHROPIC_API_KEY,
    baseUrl = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
    timeout = REQUEST_TIMEOUT_MS,
    log = console.log,
    fetch: send = fetch,
  } = {}) {
    if (!apiKey)
      throw failure(
        'ANTHROPIC_API_KEY is not set: give it to the environment of this process, or to the --env-file file',
        {
          permanent: true,
        },
      );
    Object.assign(this, { apiKey, url: `${baseUrl.replace(/\/+$/, '')}/v1/messages`, timeout, log, send });
  }

  /** One request: the message, or a failure that says whether a retry can help. */
  async request(body) {
    let response;
    try {
      response = await this.send(this.url, {
        method: 'POST',
        headers: { 'x-api-key': this.apiKey, 'anthropic-version': API_VERSION, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeout),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError') throw failure(`The LLM request timed out after ${this.timeout / 1000} s`);
      throw failure(`The LLM request did not reach the API: ${error?.cause?.code ?? error?.message ?? error}`, {
        transient: true,
      });
    }
    if (!response.ok) {
      const { type = '', message = '' } = (await response.json().catch(() => null))?.error ?? {};
      const { status } = response;
      const transient = [408, 409, 429].includes(status) || status >= 500;
      throw failure(`The LLM answered ${status}${type ? ` ${type}` : ''}${message ? `: ${message}` : ''}`, {
        permanent: !transient,
        transient,
        retryAfterMs: retryAfterOf(response.headers),
      });
    }
    const message = await response.json();
    const { input_tokens: input, output_tokens: output } = message.usage ?? {};
    this.log(`LLM usage → input=${input ?? 0} output=${output ?? 0}`);
    return message;
  }

  /**
   * One answer as JSON, with the usage of every answer it took, its estimated cost and the attempts. A
   * transient failure (429, 5xx, a lost connection, an answer that is not JSON) runs again after the
   * wait a `retry-after` header asks for, else a doubling backoff; any other failure throws at once,
   * and the error carries the same `usage`, `cost` and `attempts`.
   * @param {Object} params
   * @param {string} params.system - The rules and the output contract.
   * @param {string} params.user - The theme and the context of the call.
   * @param {Object} [params.schema] - The JSON schema the answer follows, as structured output.
   * @returns {Promise<{answer:Object, usage:Object, cost:Object, attempts:number, provider:string, model:string,
   *   stopReason:string}>} `model` and `stopReason` are what the API answered.
   */
  async chatJson({ system, user, schema }) {
    const body = {
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort: EFFORT, ...(schema && { format: { type: 'json_schema', schema } }) },
    };
    const usages = [];
    const spent = (attempt) => ({ usage: usageOf(usages), cost: costOf(usages), attempts: attempt + 1 });
    for (let attempt = 0; ; attempt++) {
      try {
        const message = await this.request(body);
        usages.push(message.usage);
        return {
          answer: answerOf(message),
          ...spent(attempt),
          provider: PROVIDER,
          model: message.model ?? MODEL,
          stopReason: message.stop_reason ?? '',
        };
      } catch (error) {
        if (!error.transient || attempt >= RETRIES) throw Object.assign(error, spent(attempt));
        const wait = error.retryAfterMs ?? BACKOFF_MS * 2 ** attempt;
        this.log(`LLM attempt ${attempt + 1}/${RETRIES + 1} failed (${error.message}); retry in ${wait} ms`);
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  }
}

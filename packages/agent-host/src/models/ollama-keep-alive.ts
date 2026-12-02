/**
 * Keeping a local Ollama model loaded between turns.
 *
 * Ollama unloads a model five minutes after its last request unless told
 * otherwise, and its OpenAI-compatible endpoint takes no `keep_alive`: every
 * `/v1/chat/completions` call resets the model's expiry to the server's
 * default (`OLLAMA_KEEP_ALIVE`). On a small device the next utterance then
 * waits seconds for the model to load again. So once each completion's stream
 * has ended, this transport asks Ollama's native API to keep the model for
 * `keepAlive` instead: `POST /api/generate` with the model and no prompt, which
 * Ollama documents as loading the model and setting how long it stays. The
 * request generates nothing; at most one is in flight per model (a completion
 * that ends meanwhile gets one more after it), and its failure is ignored, because the completion it follows already succeeded.
 */

/** Ollama's `keep_alive`: `-1` (forever), `0`, or a whole number of seconds, minutes or hours. */
export const OLLAMA_KEEP_ALIVE_PATTERN = /^(?:-1|0|[1-9]\d{0,5}[smh]?)$/;

/** Whether `baseUrl` is an Ollama server: its default port, which every Ollama preset and install uses. */
export function isOllamaBaseUrl(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).port === "11434";
  } catch {
    return false;
  }
}

/** The completion request's model, read from its JSON body; undefined for anything else. */
function modelOf(url: string, body: unknown): string | undefined {
  if (!url.endsWith("/chat/completions") || typeof body !== "string") return undefined;
  try {
    const model = (JSON.parse(body) as { readonly model?: unknown }).model;
    return typeof model === "string" && model !== "" ? model : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `inner`, with Ollama's keep-alive re-applied after each completion stream on `baseUrl`. `keepAlive` must match
 * `OLLAMA_KEEP_ALIVE_PATTERN`; the caller validates it where the operator sets it.
 */
export function withOllamaKeepAlive(
  inner: typeof globalThis.fetch,
  options: { readonly baseUrl: string; readonly keepAlive: string },
): typeof globalThis.fetch {
  const origin = new URL(options.baseUrl).origin;
  const keepAlive = /^-?\d+$/.test(options.keepAlive) ? Number(options.keepAlive) : options.keepAlive;
  const inFlight = new Set<string>();
  /** Models whose completion ended while their pin was in flight: that pin may predate it, so one more follows. */
  const again = new Set<string>();
  const pin = (model: string): void => {
    if (inFlight.has(model)) {
      again.add(model);
      return;
    }
    inFlight.add(model);
    void inner(`${origin}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, keep_alive: keepAlive }),
    })
      .then((response) => response.body?.cancel())
      .catch(() => undefined)
      .finally(() => {
        inFlight.delete(model);
        if (again.delete(model)) pin(model);
      });
  };
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const model = modelOf(url, init?.body);
    const response = await inner(input, init);
    if (model === undefined || !response.ok) return response;
    if (response.body === null) {
      pin(model);
      return response;
    }
    // After the stream ends, so the pin never waits behind (or delays) the answer itself.
    const tracked = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        flush() {
          pin(model);
        },
      }),
    );
    return new Response(tracked, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}

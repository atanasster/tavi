import type { ToolProfile } from "./workspace-settings.js";

/**
 * What a chat's first request takes of a model's context, by `tools.profile`: Tavi's instructions and tools, before
 * the person has said much. `apps/cli/test/models/turn-size.test.ts` sends one under each profile and holds these to it.
 *
 * A model's own template and tokenizer decide how many tokens the same request is, so there is no one figure:
 * gpt-oss writes tools out briefly and reads the full one as about 19,000 tokens and the compact one as 2,800, where
 * Qwen 3.5, sent them as JSON, needs about 5,600 for the compact one.
 */
export interface TurnSize {
  /** The tool definitions, in characters of the JSON sent. */
  readonly toolChars: number;
  /** The messages, in characters. */
  readonly textChars: number;
  /** A context of this many tokens or fewer holds the request for no model measured. */
  readonly tooSmall: number;
  /** A context of this many tokens or more holds it, with room for a reply, for each of them. */
  readonly enough: number;
}

export const TURN_SIZES: Readonly<Record<ToolProfile, TurnSize>> = {
  full: { toolChars: 142_000, textChars: 12_000, tooSmall: 16_384, enough: 65_536 },
  compact: { toolChars: 10_500, textChars: 6_000, tooSmall: 2_048, enough: 16_384 },
  voice: { toolChars: 3_000, textChars: 4_300, tooSmall: 1_024, enough: 8_192 },
};

/** Room for a reply beside the request, its thinking among it, in tokens. */
export const TURN_REPLY_TOKENS = 2_000;

/** The code of a model test that failed because its server gives the model too little context for a turn. */
export const CONTEXT_TOO_SMALL = "context_too_small";

/** Where each local server's context length is set, to follow "raise it": English, as every model error is. */
export const RAISE_CONTEXT_HOW =
  "on Ollama in its Settings (Context length) or with OLLAMA_CONTEXT_LENGTH, " +
  "on llama.cpp with -c / --ctx-size, on LM Studio in the model's load settings (Context Length)";

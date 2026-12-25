import type { ModelOutcome, ModelPort } from "@tavi/contracts";
import { createFixtureModel } from "@tavi/test-support/fakes";

/**
 * A model that answers what it sees once a picture is in its request, and otherwise calls `camera.look`: the
 * requests it was sent.
 */
export function lookingModel(said: string): { readonly model: ModelPort; readonly requests: string[] } {
  const requests: string[] = [];
  const fixture = createFixtureModel({ turns: [{ text: said }] });
  return {
    requests,
    model: {
      ...fixture,
      stream: async (request, options): Promise<ModelOutcome> => {
        requests.push(JSON.stringify(request));
        if (!request.messages.some((message) => message.role === "tool"))
          return {
            status: "completed",
            attemptId: request.attemptId,
            text: "",
            toolCalls: [{ id: "call-look", name: "camera.look", input: {} }],
            finishReason: "tool-calls",
            usage: {},
          };
        options.onEvent({ type: "text.delta", attemptId: request.attemptId, blockId: "block-1", text: said });
        return { status: "completed", attemptId: request.attemptId, text: said, toolCalls: [], usage: {} };
      },
    },
  };
}

/** A local `llama-server` running a model that reads images: what Home's model must be for a look ahead of it. */
export const localVision = {
  providers: [{ connectionId: "fixture", kind: "openai-compatible" as const, baseUrl: "http://127.0.0.1:1/v1", credentialRef: "fixture" }],
  defaultModel: "qwen3.5-2b",
};

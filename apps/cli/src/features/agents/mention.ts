import type { PersistencePort } from "@tavi/contracts";

/** A message that opens with `@name` (or `@id`) of an enabled agent: that agent, and the message without the mention. */
export interface AgentMention {
  readonly agentId: string;
  readonly content: string;
}

/**
 * The agent a message's leading `@name` names, by its id or (any case) its name; undefined when it names none that
 * is on, or the definitions cannot be read. A bare `@agent` keeps the message as it is.
 */
export async function resolveAgentMention(
  agents: Pick<PersistencePort["repositories"]["agents"], "get" | "list">,
  workspaceId: string,
  content: string,
): Promise<AgentMention | undefined> {
  // The trailing class is the boundary an operator actually writes after a
  // name (`@sdaddy, run all projects`). A bare `\s|$` treated the comma as
  // part of nothing and silently dropped the mention.
  const match = /^@([A-Za-z0-9._-]{1,64})(?:[\s,;:.!?]|$)/.exec(content);
  if (match === null) return undefined;
  const token = match[1] ?? "";
  try {
    // `get` validates the row on the way out and *throws* on an unreadable
    // one, and a caller may hand it text a stranger typed: a
    // hand-edited definition must cost the persona, never the message.
    const byId = await agents.get(workspaceId, token);
    const resolved =
      byId !== undefined && byId.enabled
        ? byId
        : (await agents.list(workspaceId)).agents.find(
            (definition) => definition.enabled && definition.name.toLowerCase() === token.toLowerCase(),
          );
    if (resolved === undefined) return undefined;
    const prompt = content.slice(match[0].length).trim();
    return {
      agentId: resolved.agentId,
      // A bare `@agent` with nothing after it is not an instruction: the
      // original content is kept rather than admitting an empty prompt.
      content: prompt === "" ? content : prompt,
    };
  } catch {
    return undefined;
  }
}

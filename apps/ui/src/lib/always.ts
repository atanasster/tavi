/** What "Always allow" of these tools gives is a permit, not a rule: the words that say so, and where it is taken back. */
const PERMITS = {
  "devices.call": "chat.approval.always.device",
  "devices.set": "chat.approval.always.deviceSet",
  "chats.send": "chat.approval.always.chat",
  "chats.ask": "chat.approval.always.chat",
} as const;

type Permits = (typeof PERMITS)[keyof typeof PERMITS];
const permitOf = (toolId: string): Permits | undefined => (PERMITS as Readonly<Record<string, Permits | undefined>>)[toolId];

/** Whether "Always allow" of the tool writes a rule. */
export const makesRule = (toolId: string): boolean => permitOf(toolId) === undefined;
/** The words for those of these tools that it gives a permit for, each once. */
export const permitWords = (toolIds: readonly string[]): readonly Permits[] => [...new Set(toolIds.flatMap((one) => permitOf(one) ?? []))];

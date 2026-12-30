import { z } from "zod";

import { TASK_TITLE_MAX } from "./task-summaries.js";

/**
 * The picture a person gave a chat, in place of the one its kind has: one of a fixed set, on one of a few colours, so
 * that every front end can draw it and none is told apart by colour alone.
 */
export const CHAT_ICON_NAMES = [
  "travel",
  "home",
  "food",
  "shopping",
  "money",
  "work",
  "school",
  "book",
  "writing",
  "code",
  "mail",
  "calendar",
  "list",
  "idea",
  "health",
  "sport",
  "music",
  "film",
  "camera",
  "game",
  "car",
  "garden",
  "pet",
  "gift",
] as const;
export type ChatIconName = (typeof CHAT_ICON_NAMES)[number];

export const CHAT_ICON_COLORS = ["green", "blue", "violet", "pink", "red", "orange", "yellow", "grey"] as const;
export type ChatIconColor = (typeof CHAT_ICON_COLORS)[number];

export const ChatIconSchema = z.strictObject({ name: z.enum(CHAT_ICON_NAMES), color: z.enum(CHAT_ICON_COLORS) });
export type ChatIcon = z.infer<typeof ChatIconSchema>;

/** What a person calls a new chat before its first message, and the picture they give it. */
export const ChatNamingSchema = z.strictObject({
  title: z.string().trim().min(1).max(TASK_TITLE_MAX).optional(),
  icon: ChatIconSchema.optional(),
});
export type ChatNaming = z.infer<typeof ChatNamingSchema>;

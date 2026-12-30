import { CHAT_INSTRUCTIONS_MAX, type ChatIcon } from "@tavi/contracts";

import type { SubmitExtra } from "./store/types.js";

/** What a new chat is given before its first message, which carries it. */
export interface NewChat {
  readonly title: string;
  readonly icon?: ChatIcon | undefined;
  readonly purpose: string;
}

export const BLANK_CHAT: NewChat = { title: "", purpose: "" };

/** Whether anything was given to it. */
export const isSetUp = ({ title, icon, purpose }: NewChat): boolean => title.trim() !== "" || icon !== undefined || purpose.trim() !== "";

/** Whether its purpose is longer than the owner takes, which would refuse the whole first message. */
export const isTooLong = ({ purpose }: NewChat): boolean => purpose.length > CHAT_INSTRUCTIONS_MAX;

/** It, as its first message carries it. */
export function sentWith({ title, icon, purpose }: NewChat): Pick<SubmitExtra, "chatInstructions" | "chatName"> {
  const name = title.trim();
  return {
    ...(purpose.trim() === "" ? {} : { chatInstructions: purpose }),
    ...(name === "" && icon === undefined
      ? {}
      : { chatName: { ...(name === "" ? {} : { title: name }), ...(icon === undefined ? {} : { icon }) } }),
  };
}

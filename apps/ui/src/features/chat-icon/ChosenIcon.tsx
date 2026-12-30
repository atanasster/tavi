import type { ChatIcon, ChatIconColor, ChatIconName } from "@tavi/contracts";
import type { ReactNode } from "react";

import { Icon, type IconName } from "../../ui/Icon.js";
import type { UiKey } from "../../locales/en.js";

/** The picture each name stands for. */
export const CHAT_ICON_PICTURES: Readonly<Record<ChatIconName, IconName>> = {
  travel: "plane",
  home: "house",
  food: "utensils",
  shopping: "shopping-bag",
  money: "wallet",
  work: "briefcase",
  school: "graduation-cap",
  book: "book-open",
  writing: "square-pen",
  code: "code",
  mail: "mail",
  calendar: "calendar",
  list: "list-checks",
  idea: "lightbulb",
  health: "heart-pulse",
  sport: "dumbbell",
  music: "music",
  film: "film",
  camera: "camera",
  game: "gamepad-2",
  car: "car",
  garden: "leaf",
  pet: "paw-print",
  gift: "gift",
};

export const CHAT_ICON_NAME_KEYS: Readonly<Record<ChatIconName, UiKey>> = {
  travel: "chatPanel.icon.travel",
  home: "chatPanel.icon.home",
  food: "chatPanel.icon.food",
  shopping: "chatPanel.icon.shopping",
  money: "chatPanel.icon.money",
  work: "chatPanel.icon.work",
  school: "chatPanel.icon.school",
  book: "chatPanel.icon.book",
  writing: "chatPanel.icon.writing",
  code: "chatPanel.icon.code",
  mail: "chatPanel.icon.mail",
  calendar: "chatPanel.icon.calendar",
  list: "chatPanel.icon.list",
  idea: "chatPanel.icon.idea",
  health: "chatPanel.icon.health",
  sport: "chatPanel.icon.sport",
  music: "chatPanel.icon.music",
  film: "chatPanel.icon.film",
  camera: "chatPanel.icon.camera",
  game: "chatPanel.icon.game",
  car: "chatPanel.icon.car",
  garden: "chatPanel.icon.garden",
  pet: "chatPanel.icon.pet",
  gift: "chatPanel.icon.gift",
};

export const CHAT_ICON_COLOR_KEYS: Readonly<Record<ChatIconColor, UiKey>> = {
  green: "chatPanel.icon.color.green",
  blue: "chatPanel.icon.color.blue",
  violet: "chatPanel.icon.color.violet",
  pink: "chatPanel.icon.color.pink",
  red: "chatPanel.icon.color.red",
  orange: "chatPanel.icon.color.orange",
  yellow: "chatPanel.icon.color.yellow",
  grey: "chatPanel.icon.color.grey",
};

/** The icon a person gave a chat: a picture on a tint of its colour. Its chat's name is beside it, so it says nothing itself. */
export const ChosenIcon = ({ icon, round = false, children }: ChosenIconProps) => (
  <span className={`session-icon${round ? " session-icon-people" : ""} chosen-icon chosen-icon-${icon.color}`}>
    <Icon name={CHAT_ICON_PICTURES[icon.name]} size="sm" />
    {children}
  </span>
);

interface ChosenIconProps {
  readonly icon: ChatIcon;
  /** The chat is with people: a circle, as theirs are. */
  readonly round?: boolean;
  /** What its kind says of the chat in words. */
  readonly children?: ReactNode;
}

import type { CatalogFor } from "@tavi/contracts/i18n";

import type { things as en } from "../en/things.js";

export const things = {
  "settings.things.title": "Лампи и контакти",
  /* What else people call them, for a search in Settings. */
  "settings.find.lights": "лампа крушка контакт ключ умен дом осветление matter hue",
  "settings.things.open": "Отвори",
  "settings.things.add": "Добави",
  "settings.things.done": "Готово",
  "settings.things.replace": "Замени…",
  "settings.things.remove": "Извади го от дома си",
  "settings.things.removeTitle": "Да извадя ли {name} от дома ти?",
  "settings.things.notSaid": "Още не е казано",
  "settings.things.yours": "Лампите и контактите у дома, които можеш да включваш: в общите стаи и в твоята.",
  "settings.things.noneYours": "Още няма лампа или контакт в твоя или обща стая. Добавя ги администратор.",
  "settings.things.adminsAlone": "Само администратор го превключва",
  "settings.things.aboutYours": "Лампите и контактите у дома",
  "settings.things.whose": "Чии са стаите?",
  "settings.things.whoseAbout": "В стая на един човек само той и администраторите включват лампите и контактите и виждат кои са включени.",
  "settings.things.roomOf": "Стаята е на {name}. Други, освен администраторите, не включват нищо в нея.",
  "settings.things.roomMine": "Стаята е твоя. Други, освен администраторите, не включват нищо в нея.",
} as const satisfies CatalogFor<typeof en>;

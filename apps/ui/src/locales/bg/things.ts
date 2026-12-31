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
} as const satisfies CatalogFor<typeof en>;

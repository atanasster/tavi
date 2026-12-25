import type { CatalogFor } from "@tavi/contracts/i18n";

import type { share as en } from "../en/share.js";

/** The words of a chat shared with others at home, in Bulgarian. */
export const share = {
  "share.you": "теб",
  "share.someone": "Някой",
  "share.names": "{rest} и {last}",
  "share.everyone": "Всички вкъщи",
  "share.onlyYou": "Само ти",
  "share.line.people": "Споделен с {people}. Започнат от {by}.",
  "share.line.everyone": "Споделен с всички вкъщи. Започнат от {by}.",

  "share.button": "Сподели",
  "share.buttonShared": "Хората в този чат",
  "share.title": "Сподели този чат",
  "share.titleShared": "Споделен чат",
  "share.intro": "Хората, които добавиш, четат всичко в него и говорят с Tavi тук.",
  "share.introShared": "Всички тук четат всичко в него и говорят с Tavi тук.",
  "share.memory": "В споделен чат Tavi не ползва личната памет на никого. Знае само казаното тук.",
  "share.add.people": "Всичко досега в този чат ще се вижда и от {people}.",
  "share.add.everyone": "Всичко досега в този чат ще се вижда от всички вкъщи, сега и занапред.",
  "share.add.confirm": "Сподели го",
  "share.remove.people": "Този чат вече няма да се вижда от {people}.",
  "share.remove.everyone": "Този чат ще се вижда само от отметнатите тук.",
  "share.remove.confirm": "Запази",
  "share.cancel": "Отказ",
  "share.stop": "Спри споделянето",
  "share.leave": "Напусни този чат",
  "share.takenOut": "Този чат вече не е споделен с теб.",
  "share.owner": "Започна го",

  "share.said": "{name}: ",
  "share.needs": "чака {name}",
  "share.waits.badge": "Чака {name}",
  "share.waits.who": "Поискано е от {name}, затова решава {name}. Ти можеш да гледаш.",
  "share.waits.approval": { one: "Tavi иска да направи това:", other: "Tavi иска да направи следното:" },
  "share.waits.review": { one: "Tavi направи файл за преглед.", other: "Tavi направи {count} файла за преглед." },
  "share.waits.handoff": "Tavi има нужда от помощ в браузъра.",
  "share.waits.connect": "Tavi има нужда някой отново да влезе в приложение.",
  "share.waits.said": "Чака се {name}.",
  "share.composer": "Пишеш като {me}. Ще се вижда и от {people}.",
  "share.composer.everyone": "Пишеш като {me}. Ще го видят всички вкъщи.",
  "share.composer.behind": "Остави съобщение за след хода на {name}…",
  "share.queued": "На опашка: ще тръгне след хода на {name}.",
} as const satisfies CatalogFor<typeof en>;

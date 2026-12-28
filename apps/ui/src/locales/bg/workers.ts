import type { CatalogFor } from "@tavi/contracts/i18n";

import type { workers as en } from "../en/workers.js";

/** The words of features/workers, in Bulgarian. */
export const workers = {
  "workers.cards.label": "помощници, на които този ход възложи работа",
  "workers.cards.open": "Виж какво направи",
  "workers.cards.stop": "Спри",
  "workers.cards.going": { one: "{count} помощник работи", other: "{count} помощници работят" },
  "workers.cards.stopRefused": "Спирането беше отказано",
  "workers.cards.using": "Използва {tool}",
  "workers.cards.needs": "Чака {needs}",
  "workers.cards.numbered": "{label} {number}",
  "workers.cards.unread": "Помощниците на чата не можаха да се прочетат: {message}",
  "workers.cards.stopReason": "Спряно от чата",
  "workers.cards.truncated": "Показани са само първите {tasks} помощници.",

  "workers.need.approval": "одобрение",
  "workers.need.review": "преглед",
  "workers.need.question": "отговор",
  "workers.need.handoff": "действие в браузъра",
  "workers.need.connect": "вход в приложение",

  "workers.needs.worker": "помощник {id}",
  "workers.needs.label": "помощниците ти питат",
  "workers.needs.whose": "въпрос от {asker}",
  "workers.needs.several":
    "Отворени са няколко въпроса: отговори на всеки в неговата карта. Съобщение, написано отдолу, отива в чата, а не като отговор.",
  "workers.needs.asks": "{asker} пита:",

  "workers.view.treeUnavailable": "Дървото не е достъпно. Рестартирай сървъра на Tavi с тази версия.",
  "workers.view.treeMismatch": "Отговорът за дървото е за друга задача или работно пространство.",
  "workers.view.finalAnswer": "крайният отговор на {label}: ",
  "workers.view.showLess": "Покажи по-малко",
  "workers.view.showAll": "Покажи всичко",
  "workers.view.historyUnread": "Не успях да прочета историята на този помощник.",
  "workers.view.earlierUnread": "Не успях да прочета по-ранните ходове.",
  "workers.view.title": "Помощник {label} — само за преглед",
  "workers.view.close": "Затвори",
  "workers.view.notAChat": "Помощникът не е чат: не приема съобщения, а на въпросите му отговаряш в този чат.",
  "workers.view.loading": "Зареждам историята на помощника…",
  "workers.view.loadEarlier": "Зареди по-ранни ходове",
  "workers.view.askedOf": "Възложено на {label}",
  "workers.view.failed": "Неуспешно",
  "workers.view.failedWith": "Неуспешно: {message}",
  "workers.view.stopped": "Спряно.",
  "workers.view.waited": "Чакаше човек.",
  "workers.view.working": "Работи…",
  "workers.view.nothingSaved": "Още няма нищо запазено: ходът ще се появи тук, щом приключи.",
} as const satisfies CatalogFor<typeof en>;

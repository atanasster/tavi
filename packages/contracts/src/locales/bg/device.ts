import type { CatalogFor } from "../../i18n.js";

import type { device as en } from "../en/device.js";

/** The `core` words a device says aloud without the model (its fast intents), in Bulgarian. */
export const device = {
  "intent.time": "Часът е {time}.",
  "intent.clock": "{hour}:{minute}{meridiem}",
  "intent.am": "",
  "intent.pm": "",
  "intent.spokenDate": "{weekday}, {day} {month}",
  "intent.date": "Днес е {date}.",
  "intent.timerSet": "Таймерът е за {duration}.",
  "intent.timerCancelled": "Таймерът е спрян.",
  "intent.noTimer": "Няма пуснат таймер.",
  "intent.timerDone": "Таймерът изтече.",
  "intent.volumeUp": "По-силно.",
  "intent.volumeDown": "По-тихо.",
  "intent.nothingToRepeat": "Още нищо не съм казал.",
  "intent.duration.hours": { one: "{count} час", other: "{count} часа" },
  "intent.duration.minutes": { one: "{count} минута", other: "{count} минути" },
  "intent.duration.seconds": { one: "{count} секунда", other: "{count} секунди" },
  "intent.duration.and": "{first} и {second}",
  "phrase.startingUp": "Включвам се.",
  "phrase.back": "Отново съм тук.",
  "phrase.confirmOnDevice": "Натиснете бутона на устройството, за да потвърдите.",
  "phrase.muted": "Микрофонът е изключен.",
  "phrase.unmuted": "Слушам.",
  "filler.lookingItUp": "Да потърся.",
  "filler.checking": "Да проверя.",
  "filler.onIt": "Веднага.",
  "filler.oneMoment": "Един момент.",
  "filler.letMeSee": "Да видим.",
  "filler.justASecond": "Секунда.",
  "sensor.person.appeared": "(Камерата на устройството видя някой да влиза.)",
  "sensor.person.left": "(Камерата на устройството видя някой да излиза.)",
  "sensor.gesture.wave": "(Някой помаха на камерата на устройството.)",
} as const satisfies CatalogFor<typeof en>;

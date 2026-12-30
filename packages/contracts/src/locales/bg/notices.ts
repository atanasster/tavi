import type { CatalogFor } from "../../i18n.js";

import type { notices as en } from "../en/notices.js";

/** The `core` words for notices posted to a chat or Home, and for a schedule's fire outcomes, in Bulgarian. */
export const notices = {
  "notice.browser.downloading": "Изтегляне на браузъра, само този път: {percent}% от {megabytes} MB",
  "notice.summary.joined": "{summary} — {detail}",
  "notice.status.completed": "Завършено",
  "notice.status.failed": "Неуспешно",
  "notice.status.failedWithCode": "Неуспешно ({code})",
  "notice.status.cancelled": "Отменено",
  "notice.status.stopped": "Спряно",
  "notice.status.waiting": "Чака отговор от човек",
  "notice.status.ended": "Приключено ({status})",
  "notice.schedule.result.title": "Пускане по график „{name}“",
  "notice.schedule.result.summary": "{status}\n{text}",
  "notice.conversation.title.group": "{channel}, група {id}",
  "notice.conversation.title.direct": "{channel}, лични съобщения",
  "notice.conversation.title.thread": "{channel}, нишка",
  "notice.conversation.title.other": "{channel}, разговор",
  "notice.conversation.channel.fallback": "Съобщения",
  "notice.conversation.summary": {
    one: "{n} ново съобщение, последното в {time} UTC",
    other: "{n} нови съобщения, последното в {time} UTC",
  },
  "notice.conversation.summaryCapped": "{n}+ нови съобщения, последното в {time} UTC",
  "notice.sideChat.title.named": "Страничният чат „{name}“ приключи",
  "notice.sideChat.title.id": "Страничният чат {id} приключи",
  "notice.reminderTask.title": "Задачата на едно напомняне приключи",
  "notice.run.title": "Изпълнението {id} приключи",
  "notice.reminder.title": "Напомняне",
  "notice.reminder.summary.taskStarted": "{text} (задачата му започна)",
  "notice.earlierChats.title": "По-ранни чатове",
  "notice.epoch.title": "Започна епоха {epoch}",
  "notice.epoch.summary.lossy": {
    one: "{n} по-ранно съобщение е обобщено; не можа да се запази в архив.",
    other: "{n} по-ранни съобщения са обобщени; не можаха да се запазят в архив.",
  },
  "notice.epoch.summary.archived": {
    one: "{n} по-ранно съобщение е обобщено и архивирано като {artifact}.",
    other: "{n} по-ранни съобщения са обобщени и архивирани като {artifact}.",
  },
  "notice.question.title": "Въпрос от чата „{name}“",
  "notice.question.unnamed": "Въпрос от друг чат",
  "notice.message.unnamed": "Съобщение от друг чат",
  "notice.message.title": "Съобщение от чата „{name}“",
  "notice.folder.title": "Папката на този чат е почти пълна",
  "notice.routine.resumeHint": "Пусни я отново от {path} или помоли Tavi в чата да я пусне отново.",
  "notice.routine.expired.title": "Пускането на рутината „{name}“ изтече",
  "notice.routine.paused.title": "Рутината „{name}“ е на пауза",
  "notice.routine.expired.text":
    "Рутина „{name}“: пускането ѝ за {due} изтече, преди да завърши (сървърът на Tavi беше заспал, спрян или зает), затова няма доклад. Следващото пускане по график ще опита пак.",
  "notice.routine.credentialGrace.text":
    "Рутината „{name}“ е на пауза: ключът ѝ за модела или търсенето се отхвърля от над {hours} ч. Поправи ключа в настройките и я пусни отново. {resume}",
  "notice.routine.failures.text": {
    one: "Рутината „{name}“ е на пауза след {n} неуспешно пускане; историята на пусканията ѝ казва защо. {resume}",
    other: "Рутината „{name}“ е на пауза след {n} неуспешни пускания поред; историята на пусканията ѝ казва защо. {resume}",
  },
  "notice.routine.delivery.title": "Доставката на рутината „{name}“ е на пауза",
  "notice.routine.delivery.text":
    "Рутина „{name}“: доставката до „{label}“ е на пауза, защото {why}. Проучването продължава, а докладите остават в приложението. {fix}.",
  "notice.routine.delivery.why.credentials": "данните за достъп на канала ѝ липсват от над {hours} ч",
  "notice.routine.delivery.why.failures": { one: "{n} изпращане не успя", other: "{n} изпращания поред не успяха" },
  "notice.routine.delivery.fix.credentials": "Свържи канала отново и доставката ще продължи сама",
  "notice.routine.delivery.fix.failures":
    "Поправи канала, после пусни доставката отново от доставките на пускането в {path} или пусни рутината отново",
  "notice.device.household.title": "{name} отговаря като домакинството",
  "notice.device.household.text":
    "Не използва нищо от твоята памет, напомняния или лични акаунти, защото всеки в стаята може да му говори. Можеш да го направиш свое в {path}",
  "notice.device.household.ownTitle": "Колонката на този компютър отговаря като домакинството",
  "notice.device.household.own": "Не използва нищо от твоята памет, напомняния или лични акаунти, защото всеки в стаята може да му говори",
  "notice.device.manifest.title": "{name} каза какво е",
  "notice.device.manifest.pending":
    "Разгледай го в {path} или с `tavi device show {id}` и го одобри, ако е вярно. Дотогава нищо от описанието не се използва",
  "notice.device.manifest.changed":
    "То казва нещо различно от одобреното, което остава в сила. Виж промяната в {path} или с `tavi device show {id}`",
  "notice.scheduledBudget.title": "Работа по график",
  "notice.scheduledBudget.summary":
    "Графиците и рутините ти са използвали {usage} за {month}. Нищо не е спряно. Промени бюджета с `tavi config set scheduled.monthlyTokenBudget <tokens>` или дай на един график собствен таван с `tavi schedules update <name> --max-tokens <n>`.",
  "notice.mcp.drift.title": "{plugin}: инструментите му се промениха",
  "notice.mcp.drift.withheld": { one: "{n} променен и задържан ({names})", other: "{n} променени и задържани ({names})" },
  "notice.mcp.drift.added": { one: "{n} нов, чака преглед", other: "{n} нови, чакат преглед" },
  "notice.mcp.drift.removed": { one: "{n} премахнат", other: "{n} премахнати" },
  "notice.mcp.drift.instructions": "инструкциите му се промениха (нищо не е задържано; прочети ги при прегледа)",
  "notice.mcp.drift.list": "{first}; {rest}",
  "notice.mcp.drift.summary": "{parts}. Прегледай ги с `tavi mcp review {plugin}`.",
  "notice.mcp.drift.summaryRules": "{parts}. Правилата за разрешение още покриват {rules}. Прегледай ги с `tavi mcp review {plugin}`.",
  "notice.mcp.failed.title": "{plugin} спря след повтарящи се грешки",
  "notice.mcp.failed.summary": "Инструментите му са оттеглени. Виж `tavi mcp logs {plugin}` и го провери отново, щом бъде поправен.",
  "notice.mcp.budget.title": "Инструментите на {plugin} не се побират",
  "notice.mcp.budget.summary":
    "В едно работно пространство има повече MCP инструменти, отколкото могат да се поберат заедно с останалите. Направи сървъра достъпен само през търсене или изключи друг сървър.",
  "notice.mcp.login.title": "{plugin} иска да влезеш отново",
  "notice.mcp.login.summary": "Инструментите му не работят, докато не влезеш: `tavi mcp login {plugin}`.",
  "notice.mcp.login.summaryCause": "{cause}. Инструментите му не работят, докато не влезеш: `tavi mcp login {plugin}`.",
  "notice.mcp.scope.title": "{plugin} иска повече достъп",
  "notice.mcp.scope.summary":
    "Едно извикване имаше нужда от разрешение, което не е дадено при влизането. Нищо не е поискано: влез отново с `tavi mcp login {plugin}`, за да го дадеш.",
  "notice.conversationReset.title": "Разговорът започна отначало",
  "notice.conversationReset.summary":
    "/new в {channel} започна нов разговор. Ако пишеш тук, продължаваш този чат в Tavi; {channel} продължава в новия разговор.",
  "notice.conversationReset.summaryCancelled":
    "/new в {channel} започна нов разговор, а това, което този още вършеше, е отменено. Ако пишеш тук, продължаваш този чат в Tavi; {channel} продължава в новия разговор.",
  "notice.conversationReset.chatApp": "приложението за чат",
  "notice.schedule.alert.title": "График „{name}“",
  "notice.schedule.paused.text":
    "Графикът „{name}“ е на пауза: последните му {n} пускания не успяха, затова няма да тръгне, докато не го възобновиш. Възобнови го с „Продължи“ на страницата му, с молба в чата или с `tavi schedules enable {name}`.",
  "notice.heartbeat.digest.title": { one: "{n} нещо от пулса ти", other: "{n} неща от пулса ти" },
  "notice.heartbeat.summary.heldBack": "Задържано (лимит на час) · {rest}",
  "notice.heartbeat.summary.instruction": "{sources} · ред {line} от инструкциите",
  "notice.heartbeat.resolved.title": "Решено · {time} — {title}",
  "notice.heartbeat.paused.title": "Пулсът ти е на пауза",
  "schedule.outcome.labelled": "{label}{said}",
  "schedule.outcome.label.manual": "ръчно пускане: ",
  "schedule.outcome.label.watch": "пускане при промяна на файла: ",
  "schedule.outcome.label.webhook": "пускане от уебхук ({facts}): ",
  "schedule.outcome.label.email": "пускане от имейл ({facts}): ",
  "schedule.outcome.facts.noPayload": "без съдържание",
  "schedule.outcome.facts.payload": "съдържание {bytes} Б, sha256 {hash}",
  "schedule.outcome.facts.email": "от {sender}, {bytes} Б, sha256 {hash}",
  "schedule.outcome.notPosted.noHome":
    "завърши, но резултатът не е публикуван: няма „Начало“, в което да се публикува („Начало“ е изключено)",
  "schedule.outcome.notPosted.failed": "завърши, но резултатът не е публикуван: публикуването в „Начало“ не успя",
  "schedule.outcome.cutShort": {
    one: "завърши без нищо за докладване, но {n} от извикванията му беше отказано, така че може да е пропуснало нещо",
    other: "завърши без нищо за докладване, но {n} от извикванията му бяха отказани, така че може да е пропуснало нещо",
  },
  "schedule.outcome.webhookRefused": {
    one: "уебхукът отказа {n} извикване този час ({causes})",
    other: "уебхукът отказа {n} извиквания този час ({causes})",
  },
  "schedule.outcome.emailRefused": {
    one: "задействането с имейл отказа {n} имейл този час ({causes})",
    other: "задействането с имейл отказа {n} имейла този час ({causes})",
  },
  // A chat app's approval round withdrawn by a reset, kept as its notice's reference.
  "channel.approval.reset": "Разговорът започна отначало, затова това искане е оттеглено.",
  // The heartbeat's alerts: sent to a chat app, and posted to Home, where the canvas shows them.
  "channel.heartbeat.alert.dayClock": "{weekday} {time}",
  "channel.heartbeat.alert.budget": "Пулсът изчерпа днешния бюджет или му остава твърде малко за още една проверка и почива до {time}.",
  "channel.heartbeat.alert.providerMissing":
    "Пулсът е на пауза: доставчикът му {providerId} не е достъпен. Използвай вградения или избери друг.",
  "channel.heartbeat.alert.providerStopped": "Пулсът е на пауза: доставчикът му {providerId} спря. Използвай вградения или избери друг.",
  "channel.heartbeat.alert.failures":
    "Пулсът се провали {n} пъти поред (последно: {reason}) и е на пауза; пусни го отново, щом причината е отстранена (грешката е в лога).",
  // A schedule's alerts: sent to a chat app, and posted to Home, where the canvas shows them.
  "channel.schedule.alert.staleDispatchNext":
    "График „{name}“: пускането от {fireTime} започна, но така и не съобщи резултат, а следващото вече е насрочено.",
  "channel.schedule.alert.staleDispatch": "График „{name}“: пускането от {fireTime} започна, но така и не съобщи резултат.",
  "channel.schedule.alert.fireThrew": "Пускането на графика „{name}“ не можа да тръгне: {detail}",
  "channel.schedule.alert.carryOnFailed": "Пускането на графика „{name}“ (задача {taskId}) не можа да продължи след изчакването: {detail}",
  "channel.schedule.alert.schedulingRefused":
    "На пускането на графика „{name}“ беше отказано {tool}: пусканията по график никога не създават и не променят графици или рутини. Списъкът с инструментите му още съдържа {entry} и остава такъв; отказват се само тези извиквания. Махни {entry} от инструментите му, за да не се появява повече.",
  "channel.schedule.alert.stopped": "Пускането на графика „{name}“ беше спряно:",
  "channel.schedule.alert.stoppedTask": "Пускането на графика „{name}“ (задача {taskId}) беше спряно:",
  "channel.schedule.alert.overTokens": "{stopped} използва {tokens}, над тавана си от {ceiling}. Следващото му пускане е както обикновено.",
  "channel.schedule.alert.overTime": "{stopped} работи над лимита си от {minutes}\u00a0мин. Следващото му пускане е както обикновено.",
  "channel.schedule.alert.precheckFailed":
    "Пускането на графика „{name}“ не тръгна: предварителната му проверка ({precheck}) не можа да се направи: {reason}. Опитва се отново при всяко пускане; ще ти кажа пак само след като някоя проверка мине успешно междувременно.",
  "channel.schedule.alert.specDisabled": "Графикът „{name}“ е изключен, защото времето му ({spec}) няма следваща поява.",
  "channel.schedule.alert.diskLow":
    "Пускането на графика „{name}“ не започна: {reason}. Освободи място и ще тръгне при следващата проверка.",
  "channel.schedule.alert.diskReason": "отказано: само {mib}\u00a0МБ свободни във файловата система на папката с данни",
  "channel.schedule.alert.missed": "Пускането на графика „{name}“ не тръгна: {reason}.",
  "channel.schedule.alert.missedSkip": "пропуснато: закъсняло с {minutes}\u00a0мин (правило: пропусни)",
  "channel.schedule.alert.missedLate": "пропуснато: закъсняло с {minutes}\u00a0мин (извън 6-часовия прозорец за наваксване)",
  "channel.schedule.alert.startFailed": "Пускането на графика „{name}“ не можа да започне: {detail}",
  "channel.schedule.alert.decidedElsewhere":
    "Пускането на графика „{name}“ (задача {taskId}): искането на стъпка {steps} беше решено от друго приложение, затова този график спря да го решава",
  "channel.schedule.alert.unrecorded": "(незаписана)",
  "channel.schedule.alert.cutShort": {
    one: "Пускането на графика „{name}“ нямаше какво да докладва, но {n} от извикванията му беше отказано, така че може да е пропуснало нещо. Виж последните му пускания.",
    other:
      "Пускането на графика „{name}“ нямаше какво да докладва, но {n} от извикванията му бяха отказани, така че може да е пропуснало нещо. Виж последните му пускания.",
  },
  "channel.schedule.alert.undelivered": "Пускането на графика „{name}“ завърши, без да достави нищо: не е изпратен бюлетин",
  "channel.schedule.alert.failed": "Пускането на графика „{name}“ се провали: {text}",
  "channel.schedule.alert.waiting": "Пускането на графика „{name}“ чака: {text}",
  "channel.schedule.alert.ended": "Пускането на графика „{name}“ — {status}: {text}",
  "channel.schedule.alert.noDetail": "няма повече подробности",
  "channel.schedule.alert.failedHome": "Пускането на графика „{name}“ се провали; крайният му текст е в последните пускания на графика.",
  "channel.schedule.alert.waitingHome": "Пускането на графика „{name}“ чака; крайният му текст е в последните пускания на графика.",
  "channel.schedule.alert.endedHome": "Пускането на графика „{name}“ — {status}; крайният му текст е в последните пускания на графика.",
  "channel.schedule.alert.overlap": "Пускането на графика „{name}“ не започна: предишното още тече.",
  "channel.schedule.alert.overlapCounting":
    "Пускането на графика „{name}“ не започна: предишното още тече. Спира, щом е работило {minutes}\u00a0мин.",
  "channel.schedule.alert.overlapWaiting":
    "Пускането на графика „{name}“ не започна: предишното чака помощник или отговор; към лимита му от {minutes}\u00a0мин се брои само времето, в което работи.",
  "channel.schedule.alert.watchBackoff":
    "Графикът „{name}“ тръгна {n} пъти поред в рамките на час, всеки път при промяна на {path}: до {until} проверява само по графика си.",
  "channel.schedule.alert.itsFile": "файла си",
} as const satisfies CatalogFor<typeof en>;

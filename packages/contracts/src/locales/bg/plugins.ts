import type { CatalogFor } from "../../i18n.js";

import type { plugins as en } from "../en/plugins.js";

/** The `core` words of the built-in plugins a person reads, in Bulgarian. */
export const plugins = {
  // Описанието на всеки вграден плъгин в списъка с плъгини.
  "plugins.catalog.tavi.providerreadiness": "Пуска одобрените доставчици, преди Tavi да започне да приема работа.",
  "plugins.catalog.tavi.providers": "Доставчиците на търсене, изтегляне и модели за всеки акаунт.",
  "plugins.catalog.tavi.logger": "Структурираният дневник на всички останали плъгини.",
  "plugins.catalog.tavi.persistence": "Базата SQLite и папката с данни на Tavi.",
  "plugins.catalog.tavi.tools": "Списъкът с инструменти, които Tavi дава на моделите.",
  "plugins.catalog.tavi.access": "Правилата за достъп до работното пространство и проверката на разрешенията.",
  "plugins.catalog.tavi.clock": "Общият часовник.",
  "plugins.catalog.tavi.router":
    "Доставчикът на маршрутизация Jev (TypeSafe). Маршрутизацията е изключена, докато не я настроиш с `tavi router`.",
  "plugins.catalog.tavi.models": "Връзките с модели (включват се, когато има настроена връзка с модел).",
  "plugins.catalog.tavi.workflow": "Двигателят, който изпълнява задачите (включва се, когато има настроена връзка с модел).",
  "plugins.catalog.tavi.retention": "На всеки шест часа чисти приключилите записи за съобщения (само при tavi serve).",
  "plugins.catalog.tavi.agentwaitscheduler": "Събужда задачите, които чакат отговор от помощник.",
  "plugins.catalog.tavi.schedules": "Пуска повтарящите се графици, които вървят без теб.",
  "plugins.catalog.tavi.ideas":
    "Домакинът на идеите: веднъж на ден, в часовете на работното пространство, търси нови идеи и отговаря на /ideas (само при tavi serve). Изключен, спира ежедневното търсене; опресняването пак работи.",
  "plugins.catalog.tavi.heartbeat":
    "Домакинът на пулса: събужда всеки пулс в активните му часове, пуска евтините проверки преди всяко извикване на модел и пази дневника му (само при tavi serve). Изключен, спира всеки пулс.",
  "plugins.catalog.tavi.heartbeatagent":
    "Вграденият доставчик на пулса: при всяка проверка един кратък ход само за четене на бързия модел, с отчетен разход, който ти казва само това, което докладва (само при tavi serve). Изключен, спира пулсовете, които го ползват.",
  "plugins.catalog.tavi.ideasagent":
    "Вграденият доставчик на идеи: подрежда каталога с идеи според това какво може Tavi тук и какво спомена, а бързият ти модел преформулира подходящите в рамките на дневния бюджет за идеи. Плъгин с „provides: ideas“ може да го замени за отделно работно пространство; изключен, пропуска търсенето за пространствата, които го ползват.",
  "plugins.catalog.tavi.onboarding":
    "Вграденият процес за първи стъпки: стъпките на tavi onboard, tavi setup и посрещането в уеб интерфейса — първо модел, после ти, приложения, канали, търсене, Tavi да работи постоянно и първа идея. Плъгин с „provides: onboarding“ може да го замени; изключен, оставя списъка за настройка с командата за всяка незавършена стъпка.",
  "plugins.catalog.tavi.heartbeatsignals":
    "Вградените източници на сигнали за пулса: какво те чака, какво предстои, неуспешни графици и рутини, канали, които искат внимание, задържани съобщения, съобщения без отговор, неуспешни изпращания, наблюдавани страници и чат папки или диск, които се пълнят (само при tavi serve).",
  "plugins.catalog.tavi.memoryprovider":
    "Вграденият доставчик на памет: подрежда какво паметта припомня за ходовете, инструмента memory.search и проверките на пулса със собствения индекс на Tavi, подготвя предложенията от прегледа при бездействие и от прехвърлянето в края на периода, а седмични предложения за подреждане — когато работното пространство ги включи. Той е резервният вариант за всеки друг доставчик; ако е изключен и няма избран друг, паметта се търси със собственото търсене на Tavi и никой не подготвя предложения.",
  "plugins.catalog.tavi.memory":
    "Домакинът на паметта: командите /remember, /forget, /memory и /why в приложението, терминала и личните чатове и седмичното обобщение за преглед (само при tavi serve). Ако е изключен, ги премахва и спира обобщението, прегледа при бездействие, седмичното подреждане и попълването на векторите; припомнянето, предложенията и премахванията от доставчика продължават да работят.",
  "plugins.catalog.tavi.reminderrule":
    "Добавя веднъж във всяко работно пространство правилото, което разрешава инструментите за напомняния; отменено правило не се връща.",
  "plugins.catalog.tavi.reminders": "Пуска напомнянията навреме, с бутоните им; напомняне само с текст не иска връзка с модел.",
  "plugins.catalog.tavi.tasksummaries":
    "Пише заглавието и обобщението на всяка задача в отделен цикъл, по едно извикване, никога по пътя, който приключва задачата.",
  "plugins.catalog.tavi.localmessaging":
    "Локалната връзка, през която минават чатовете от терминала и уеб интерфейса: основен, защото без него нищо написано там не стига до задача.",
  "plugins.catalog.tavi.channelhost":
    "Отваря запазените връзки на всеки инсталиран канал, вграден или от плъгин, и прилага промените от настройките веднага; всеки канал е отделен плъгин.",
  "plugins.catalog.tavi.telegram": "Каналът Telegram: бот, на който пишеш, свързан с теб.",
  "plugins.catalog.tavi.mailgun": "Имейл каналът през Mailgun: входящи маршрути и изпращане.",
  "plugins.catalog.tavi.gmail": "Каналът Gmail: пощата ти, четена и с чернови, с твое одобрение.",
  "plugins.catalog.tavi.flights":
    "travel.flights_search: търсене на полети през публичния MCP сървър на Kiwi.com, преди браузъра, с връзки към Google Flights и Kayak.",
  "plugins.catalog.tavi.sensors": "Home Assistant и MQTT брокерът на дома ти: лампите, контактите и сензорите, които идват през тях.",
  "plugins.catalog.tavi.browser":
    "Браузърът на агента и инструментите му browser.*. Изключен, агентът няма браузър от следващото пускане; друг браузър може да се вгради само при сглобяването на Tavi, никога с плъгин.",
  "plugins.catalog.tavi.pdf":
    "Четене и попълване на PDF файлове (инструментите pdf.*), като всеки документ се чете в изолиран процес за еднократна употреба. Изключен, инструментите за PDF не се предлагат от следващото пускане.",
  "plugins.catalog.tavi.video":
    "Разбиране на видеа и гласови съобщения със собствения ти FFmpeg (video.* и audio.transcribe), всяко прочетено в изолирано пускане с ограничения. Изключен, инструментите за видео не се предлагат от следващото пускане, а гласовото съобщение се пази, но не се превръща в текст.",
  "plugins.catalog.tavi.sandbox":
    "Изолираната среда, в която вървят помощните процеси на плъгините, sandbox.run, четенето на PDF и на видео. Основен: не може да се изключи, нито да се замени с плъгин, защото изолира всеки плъгин.",
  "plugins.catalog.tavi.limits":
    "Ограниченията за процесор, памет и време на изолираните пускания. Основен: не може да се изключи, нито да се замени с плъгин.",
  "plugins.catalog.tavi.worker":
    "Процесите, в които вървят одобрените плъгини, през изолираната среда. Основен: не може да се изключи, нито да се замени с плъгин.",
  "plugins.catalog.tavi.siteskills":
    "Какво се знае за сайтове, които агентът често отваря (Google Flights, Kayak, Skyscanner, Booking.com, Google Maps), научено при първото посещение.",
  "plugins.catalog.tavi.collectors":
    "Източниците на ежедневния бюлетин (проекти, GA4, Search Console, разходи за GCP, Stripe, новини) и инструментите му за доклади (reports.generate, reports.history).",
  "plugins.catalog.tavi.desktop":
    "Експериментален, само за macOS: инструменти desktop.*, които виждат и действат в приложенията, разрешени за работното пространство (desktop.grantedApps), като за всяко действие питат, докато си на линия. Изключен, докато не го включиш; помощната му програма се сглобява веднъж на компютъра, на който върви.",
  "plugins.catalog.tavi.guard":
    "Пита преди команди в терминала, които изтриват или презаписват файлове, и казва какво ще засегнат; отказва ги, където никой не може да одобри. Изключен, докато не го включиш.",

  // Всеки вграден плъгин, както го казва страницата с плъгини: име, какво прави и какво спира без него.
  "plugins.words.tavi.router.name": "Насочване с Jev",
  "plugins.words.tavi.router.does": "Предлага инструментите и модела за задача, след като го настроиш.",
  "plugins.words.tavi.router.stops": "Jev вече не предлага инструменти и модели: ползвам каквото си избрал.",
  "plugins.words.tavi.retention.name": "Почистване",
  "plugins.words.tavi.retention.does": "На всеки шест часа чисти записите за приключили съобщения.",
  "plugins.words.tavi.retention.stops": "Записите за приключили съобщения вече не се чистят и с времето заемам повече място.",
  "plugins.words.tavi.agentwaitscheduler.name": "Отговори на помощниците",
  "plugins.words.tavi.agentwaitscheduler.does": "Събужда чат, щом помощникът, когото чака, отговори.",
  "plugins.words.tavi.agentwaitscheduler.stops": "Чат, който чака помощник, не се събужда, когато отговорът дойде.",
  "plugins.words.tavi.schedules.name": "Графици",
  "plugins.words.tavi.schedules.does": "Прави каквото си поискал в определено време.",
  "plugins.words.tavi.schedules.stops": "Нищо, което си планирал, не се изпълнява.",
  "plugins.words.tavi.ideas.name": "Идеи",
  "plugins.words.tavi.ideas.does": "Веднъж на ден търси нови идеи и отговаря на /ideas.",
  "plugins.words.tavi.ideas.stops": "Ежедневното търсене на идеи спира. Пак можеш сам да поискаш нови.",
  "plugins.words.tavi.heartbeat.name": "Пулс",
  "plugins.words.tavi.heartbeat.does": "Наглежда в часовете, които си избрал, и ти казва важното.",
  "plugins.words.tavi.heartbeat.stops": "Всеки пулс спира.",
  "plugins.words.tavi.heartbeatagent.name": "Проверки на пулса",
  "plugins.words.tavi.heartbeatagent.does": "Преглежда какво те чака с бързия модел и ти казва само важното.",
  "plugins.words.tavi.heartbeatagent.stops": "Всеки пулс, който ги ползва, е на пауза.",
  "plugins.words.tavi.ideasagent.name": "Писане на идеи",
  "plugins.words.tavi.ideasagent.does": "Избира идеите, които ти подхождат, и ги описва за теб.",
  "plugins.words.tavi.ideasagent.stops": "Не идват нови идеи там, където ги пиша аз.",
  "plugins.words.tavi.onboarding.name": "Първи стъпки",
  "plugins.words.tavi.onboarding.does": "Води те през настройването.",
  "plugins.words.tavi.onboarding.stops": "Първите стъпки стават обикновен списък с команда за всяка.",
  "plugins.words.tavi.heartbeatsignals.name": "Какво следи пулсът",
  "plugins.words.tavi.heartbeatsignals.does": "Какво те чака, какво предстои и какво не е успяло.",
  "plugins.words.tavi.heartbeatsignals.stops": "Пулсът вече не вижда нищо от това.",
  "plugins.words.tavi.memoryprovider.name": "Търсене в паметта",
  "plugins.words.tavi.memoryprovider.does": "Намира спомените, които подхождат на чата, и предлага какво да запомня.",
  "plugins.words.tavi.memoryprovider.stops": "Никой не предлага какво да запомня. Спомените пак се намират, с по-просто търсене.",
  "plugins.words.tavi.memory.name": "Команди за паметта",
  "plugins.words.tavi.memory.does": "Командите /remember, /forget, /memory и /why и седмичният преглед.",
  "plugins.words.tavi.memory.stops": "Тези команди, седмичният преглед и подреждането спират. Каквото помня, пак се ползва.",
  "plugins.words.tavi.reminderrule.name": "Ежедневни неща без питане",
  "plugins.words.tavi.reminderrule.does":
    "Позволява ми да слагам напомняния и задачи, да търся в интернет и да предлагам спомени и умения, без да те питам всеки път.",
  "plugins.words.tavi.reminderrule.stops": "В ново работно пространство питам преди всяко от тях. Разрешенията, които имаш, остават.",
  "plugins.words.tavi.reminders.name": "Напомняния",
  "plugins.words.tavi.reminders.does": "Праща всяко напомняне навреме, с бутоните му.",
  "plugins.words.tavi.reminders.stops": "Нито едно напомняне не се праща.",
  "plugins.words.tavi.tasksummaries.name": "Заглавия на чатовете",
  "plugins.words.tavi.tasksummaries.does": "Пише заглавие и обобщение за всеки чат.",
  "plugins.words.tavi.tasksummaries.stops": "Новите чатове остават без написано заглавие и обобщение.",
  "plugins.words.tavi.telegram.name": "Telegram",
  "plugins.words.tavi.telegram.does": "Бот, на който пишеш.",
  "plugins.words.tavi.telegram.stops": "Нищо не идва и не заминава през Telegram.",
  "plugins.words.tavi.mailgun.name": "Имейл през Mailgun",
  "plugins.words.tavi.mailgun.does": "Поща до и от мой собствен адрес.",
  "plugins.words.tavi.mailgun.stops": "През Mailgun не идва и не заминава поща.",
  "plugins.words.tavi.gmail.name": "Gmail",
  "plugins.words.tavi.gmail.does": "Чете пощата ти и пише чернови, както разрешиш.",
  "plugins.words.tavi.gmail.stops": "Вече не чета Gmail пощата ти и не пиша в нея.",
  "plugins.words.tavi.flights.name": "Полети",
  "plugins.words.tavi.flights.does": "Търси полети, с връзки към Google Flights и Kayak.",
  "plugins.words.tavi.flights.stops": "Търсенето на полети го няма. Пак мога да погледна в интернет.",
  "plugins.words.tavi.sensors.name": "Домашни сензори",
  "plugins.words.tavi.sensors.does": "Довежда каквото имат Home Assistant и MQTT брокерът у дома.",
  "plugins.words.tavi.sensors.stops": "Това, което идва от Home Assistant или MQTT брокер, вече не се включва и не се чете.",
  "plugins.words.tavi.browser.name": "Браузър",
  "plugins.words.tavi.browser.does": "Отваря уеб страници и работи с тях.",
  "plugins.words.tavi.browser.stops": "Нямам браузър: мога само да търся и да чета страници като текст.",
  "plugins.words.tavi.pdf.name": "PDF",
  "plugins.words.tavi.pdf.does": "Чете PDF файлове и ги попълва.",
  "plugins.words.tavi.pdf.stops": "PDF файловете не се четат и не се попълват.",
  "plugins.words.tavi.video.name": "Видео и глас",
  "plugins.words.tavi.video.does": "Разбира видеа и гласови съобщения с FFmpeg на този компютър.",
  "plugins.words.tavi.video.stops": "Видеата не се четат. Гласово съобщение се пази, но не се записва като текст.",
  "plugins.words.tavi.siteskills.name": "Познати сайтове",
  "plugins.words.tavi.siteskills.does": "Какво знам за сайтове, които често отварям, като Google Maps и Booking.com.",
  "plugins.words.tavi.siteskills.stops": "Отварям тези сайтове, без да им знам особеностите.",
  "plugins.words.tavi.collectors.name": "Ежедневен бюлетин",
  "plugins.words.tavi.collectors.does": "Събира числата и новините за ежедневния бюлетин и пише докладите му.",
  "plugins.words.tavi.collectors.stops": "Не се правят ежедневен бюлетин и доклади.",
  "plugins.words.tavi.desktop.name": "Приложенията на твоя Mac",
  "plugins.words.tavi.desktop.does": "Вижда и ползва приложенията на Mac, които разрешиш. Експериментално.",
  "plugins.words.tavi.desktop.stops": "Вече не виждам и не ползвам приложенията на твоя Mac.",
  "plugins.words.tavi.guard.name": "Пазач на файловете",
  "plugins.words.tavi.guard.does": "Пита, преди команда да изтрие или презапише файлове.",
  "plugins.words.tavi.guard.stops": "За команда, която трие или презаписва файлове, важат само разрешенията ти.",
  "plugins.words.tavi.browserview.name": "Браузърът на живо",
  "plugins.words.tavi.browserview.does": "Показва до чата страницата, която съм отворил.",
  "plugins.words.tavi.browserview.stops": "Страницата, която съм отворил, вече не се вижда до чата.",
  "plugins.words.tavi.providerreadiness.name": "Пускане на услугите",
  "plugins.words.tavi.providerreadiness.does": "Пуска услугите на одобрените плъгини, преди да приема работа.",
  "plugins.words.tavi.providers.name": "Услуги",
  "plugins.words.tavi.providers.does": "Свързва търсенето, четенето на страници и моделите за всеки акаунт.",
  "plugins.words.tavi.logger.name": "Дневник",
  "plugins.words.tavi.logger.does": "Записва какво правя, за да се намират грешки.",
  "plugins.words.tavi.persistence.name": "Съхранение",
  "plugins.words.tavi.persistence.does": "Пази всичко в моята папка на този компютър.",
  "plugins.words.tavi.tools.name": "Инструменти",
  "plugins.words.tavi.tools.does": "Списъкът с инструменти, които моделите могат да ползват.",
  "plugins.words.tavi.access.name": "Достъп",
  "plugins.words.tavi.access.does": "Проверява кой какво може да прави.",
  "plugins.words.tavi.clock.name": "Часовник",
  "plugins.words.tavi.clock.does": "Един часовник за всичко в мен.",
  "plugins.words.tavi.models.name": "Модели",
  "plugins.words.tavi.models.does": "Свързва ме с моделите ти.",
  "plugins.words.tavi.workflow.name": "Задачи",
  "plugins.words.tavi.workflow.does": "Изпълнява каквото поискаш, стъпка по стъпка.",
  "plugins.words.tavi.localmessaging.name": "Чатовете тук",
  "plugins.words.tavi.localmessaging.does": "Чатовете в приложението и в терминала.",
  "plugins.words.tavi.channelhost.name": "Канали",
  "plugins.words.tavi.channelhost.does": "Отваря каналите, които си свързал.",
  "plugins.words.tavi.sandbox.name": "Изолирана среда",
  "plugins.words.tavi.sandbox.does": "Държи плъгините и командите настрана от останалото на компютъра.",
  "plugins.words.tavi.limits.name": "Ограничения",
  "plugins.words.tavi.limits.does": "Ограничава времето и паметта, които изолирана програма може да ползва.",
  "plugins.words.tavi.worker.name": "Програмите на плъгините",
  "plugins.words.tavi.worker.does": "Пуска одобрените плъгини отделно от мен, в изолираната среда.",

  // Вграденият процес за първи стъпки.
  "plugins.onboarding.title": "Добре дошли в Tavi",
  "plugins.onboarding.model.title": "Избери модела, с който мисли Tavi",
  "plugins.onboarding.model.body":
    "На Tavi му трябва един модел, за да ти отговаря. Облачният доставчик иска ключ и таксува на употреба; OpenRouter е един ключ за много модели. Модел на този компютър (Ollama, llama.cpp, LM Studio) е безплатен и поверителен, но малките се справят по-слабо с работата на агент.\nКлючът се пази във файла с данни за достъп на Tavi на този компютър, никога в чат.",
  "plugins.onboarding.about.title": "За теб",
  "plugins.onboarding.about.body":
    "Името и часовата ти зона, за да се обръща Tavi към теб и да казва часовете по твоето време. Пазят се в настройките на работното пространство, а при включена памет — като две предпочитания, които можеш да видиш и забравиш.",
  "plugins.onboarding.apps.title": "Свържи приложение",
  "plugins.onboarding.apps.body":
    "Нека Tavi чете пощата или календара ти, за да ти помага с тях. Всяко приложение казва какво чете; всичко, което изпраща или променя нещо, първо те пита.",
  "plugins.onboarding.tasks.title": "Къде държиш задачите си?",
  "plugins.onboarding.tasks.body":
    "Tavi има свой списък със задачи, който работи навсякъде, където го намираш, без настройка. Ако вече държиш задачите си в приложение като Todoist, свържи го и Tavi ще добавя там; нищо не се копира между двата списъка.",
  "plugins.onboarding.channels.title": "Пиши на Tavi от телефона",
  "plugins.onboarding.channels.body": "Пиши на Tavi от чат приложение. Свързваш се с еднократен код; на непознати никога не се отговаря.",
  "plugins.onboarding.voice.title": "Разбирай гласови съобщения",
  "plugins.onboarding.voice.body":
    "Изпрати на Tavi гласово съобщение и то става текст на този компютър: нищо от казаното не излиза оттук. Трябват FFmpeg и whisper.cpp (на Mac Homebrew ги инсталира от твоя потребител; на Linux тази стъпка дава командите), и базовият говорен модел на Whisper (около 148 МБ, лиценз MIT) от Hugging Face, запазен само ако контролната сума съвпада.",
  "plugins.onboarding.lights.title": "Добави лампите си",
  "plugins.onboarding.lights.body":
    "Лампи и контакти с Matter от всеки производител: нови от кутията или от Apple Home, Google Home, Alexa и други, където ще продължат да работят. Трябва ти кодът върху всяко или код от приложението му. Включват се вътре в дома ти, без чужд облак.",
  "plugins.onboarding.search.title": "Търсене в мрежата",
  "plugins.onboarding.search.body":
    "Доставчикът на търсене позволява на Tavi да проверява неща. Повечето искат собствен ключ; Tavily може да започне и без, а на SearXNG му трябва само адресът.",
  "plugins.onboarding.service.title": "Tavi да работи постоянно",
  "plugins.onboarding.service.body":
    "Каналите, напомнянията и графиците работят само докато върви tavi serve. Tavi може да го пуска с компютъра, от твоя потребител, никога със sudo.",
  "plugins.onboarding.ideas.title": "Задай първия си въпрос",
  "plugins.onboarding.ideas.body": "Питай Tavi каквото искаш, със свои думи.",
  "plugins.onboarding.ideas.week.label": "Планирай седмицата ми",
  "plugins.onboarding.ideas.week.prompt": "Помогни ми да планирам седмицата си: попитай ме какво имам, после предложи прост график.",
  "plugins.onboarding.ideas.research.label": "Проучи тема",
  "plugins.onboarding.ideas.research.prompt": "Проучи тема за мен и ми дай кратко обобщение с източници. Първо ме попитай коя тема.",
  "plugins.onboarding.ideas.remind.label": "Напомни ми по-късно",
  "plugins.onboarding.ideas.remind.prompt": "Напомни ми утре в 9:00 да проверя какво те попитах днес.",
  "plugins.onboarding.done.title": "Готово, можеш да започваш",
  "plugins.onboarding.done.body": "Питай Tavi каквото искаш. Каквото още не е настроено, остава в списъка на „Начало“ и в tavi onboard.",

  // Думите за настройка на Telegram.
  "plugins.telegram.app.summary": "Пиши на Tavi от Telegram през бот, който създаваш.",
  "plugins.telegram.description": "Пиши на агента през бот в Telegram.",
  "plugins.telegram.token.label": "Токен на бота",
  "plugins.telegram.token.help": "От @BotFather: /newbot, после копирай токена, който ти дава.",
  "plugins.telegram.sender.label": "Потребителски ID в Telegram",
  "plugins.telegram.target.label": "ID на чата",
  "plugins.telegram.target.help":
    "За да пишеш на някого директно, въведи потребителския му ID в Telegram: ID на личния чат е този на потребителя. ID на група е отрицателно число. Човекът трябва първо да е писал на бота.",
  "plugins.telegram.pairing.open": "Отвори в Telegram",
  "plugins.telegram.setupHelp":
    "Създай бот с @BotFather: изпрати му /newbot, избери име и потребителско име, завършващо на bot, и постави токена, с който отговаря. После се свържи с еднократен код.",
  "plugins.telegram.setupLink": "Отвори @BotFather",

  // Думите за настройка на Gmail: акаунтът в Google в свързаните приложения.
  "plugins.gmail.description":
    "Пиши на агента през собствения си акаунт в Gmail: чете само писмата с твой етикет и отговаря от твоя адрес.",
  "plugins.gmail.label.label": "Етикет за четене",
  "plugins.gmail.label.help":
    "До агента стигат само писмата с този етикет в Gmail; слагай го с филтър (например за писма до you+tavi@gmail.com). Всяко прочетено писмо получава етикета <label>-processed.",
  "plugins.gmail.receive.label": "Пиши на Tavi по имейл",
  "plugins.gmail.receive.help":
    "Приема писмата с етикета и отговаря от твоя адрес. Ако е изключено, акаунтът дава само инструментите за пощата и календара.",
  "plugins.gmail.address": "Имейл адрес",
  "plugins.gmail.app.summary": "Акаунтът ти в Google: календарът и Gmail, всеки включен от теб, и Tavi, достъпен по имейл.",
  "plugins.gmail.scope.email": "Вижда имейл адреса на акаунта ти в Google",
  "plugins.gmail.scope.mail": "Чете пощата ти и слага етикети, пише чернови и изпраща от твое име (само докато Gmail е включен)",
  "plugins.gmail.scope.calendar": "Вижда календарите и свободното ти време и добавя или променя събития (само докато календарът е включен)",
  "plugins.gmail.setupHelp":
    "Настрой Google веднъж от Настройки → Приложения (Настрой Google): собствен проект в Google Cloud с включени Gmail и Calendar API, публикуван екран за съгласие и OAuth клиент от тип Desktop app, чийто изтеглен JSON пускаш там; или въведи тук неговия client ID и тайна. Другите ти приложения от Google ползват същия клиент. Приложение, оставено в режим Testing, остава с вход за по 7 дни. Писмата през този канал излизат от твое име, от твоя адрес, в папката ти с изпратени.",

  // Думите за настройка на Mailgun.
  "plugins.mailgun.app.name": "Имейл (Mailgun)",
  "plugins.mailgun.app.summary": "Пиши на Tavi по имейл на домейн, от който изпращаш през Mailgun.",
  "plugins.mailgun.label": "Имейл",
  "plugins.mailgun.description": "Пиши на агента по имейл през домейн и входящ маршрут в Mailgun.",
  "plugins.mailgun.domain.label": "Домейн за изпращане",
  "plugins.mailgun.from.label": "Адрес на подателя",
  "plugins.mailgun.from.help": "Адрес на домейна за изпращане; tavi@<domain>, ако е празно.",
  "plugins.mailgun.region.label": "Регион",
  "plugins.mailgun.region.help":
    "Регионът, в който е създаден домейнът, както го показва Mailgun → Domains: eu се достига на api.eu.mailgun.net.",
  "plugins.mailgun.apiKey.label": "API ключ",
  "plugins.mailgun.apiKey.help": "Mailgun → API Security → ключ за изпращане за този домейн.",
  "plugins.mailgun.signingKey.label": "Ключ за подписване на уебхукове",
  "plugins.mailgun.signingKey.help": "Mailgun → Webhooks → HTTP webhook signing key: отделна тайна от API ключа.",
  "plugins.mailgun.address": "Имейл адрес",
  "plugins.mailgun.setupHelp":
    "Добави входящ маршрут в Mailgun, който препраща към адреса за уебхукове на тази връзка (зад твоя обратен прокси с https), и разреши адреса на всеки подател в „Настройки → Хора“.",

  // Пазачът: какво казва куката му и защо пита, както го казва картата за одобрение.
  "plugins.guard.disclosure": "Пита преди команда в терминала, която изтрива или презаписва файлове, и казва какво ще засегне.",
  "plugins.guard.reason": "Тази команда {does}.",
  "plugins.guard.reasonPaths": "Тази команда {does}: {paths}.",
  "plugins.guard.notInstalled":
    "Плъгинът tavi.guard е включен, но не е инсталиран, затова не може да провери тази команда. Инсталирайте го с: tavi plugins install tavi.guard или го изключете с: tavi plugins disable tavi.guard",
  "plugins.guard.does.overwrite": "презаписва файл",
  "plugins.guard.does.dropDatabase": "изтрива обекти от база данни",
  "plugins.guard.does.removeRecursive": "изтрива файлове и папки заедно със съдържанието им",
  "plugins.guard.does.openToEveryone": "отваря всеки файл за всички",
  "plugins.guard.does.overwriteDevice": "презаписва файл или устройство",
  "plugins.guard.does.format": "форматира диск",
  "plugins.guard.does.findDelete": "изтрива файловете, които намери",
  "plugins.guard.does.truncate": "скъсява файлове",
  "plugins.guard.does.gitReset": "изхвърля незапазената в git работа",
  "plugins.guard.does.gitClean": "изтрива файловете, които git не следи",

  // Картата за одобрение на търсенето на полети.
  "plugins.flights.approval.title": "Търси полети {from} → {to}",
  "plugins.flights.approval.detail":
    "Изпраща пътуването (места, дати, пътници) на търсачката за полети на Kiwi.com и на Google Flights, ако е включен",
  "plugins.flights.approval.reason": "изпраща пътуването на търсачката за полети на Kiwi.com и на Google Flights",

  // PDF файлът на ежедневния бюлетин: рамката му.
  "plugins.collectors.brief.title": "Ежедневен бюлетин",
  "plugins.collectors.brief.heading": "Ежедневен бюлетин — всички проекти",
  "plugins.collectors.brief.meta": {
    one: "Период {start} → {end} · създаден {generatedAt} · {count} проект",
    other: "Период {start} → {end} · създаден {generatedAt} · {count} проекта",
  },
  "plugins.collectors.brief.crossProject": "Всички проекти",
  "plugins.collectors.brief.sessions": "Посещения",
  "plugins.collectors.brief.mrr": "Месечни абонаментни приходи (MRR)",
  "plugins.collectors.brief.revenue": "Платени приходи",
  "plugins.collectors.brief.metric": "Показател",
  "plugins.collectors.brief.source": "Източник",
  "plugins.collectors.brief.value": "Стойност",
  "plugins.collectors.brief.news": "Новини",
  "plugins.collectors.brief.noNews": "Няма новини, които да съвпадат с ключовите думи на проекта.",
  "plugins.collectors.brief.noMetrics": "За този проект не бяха събрани показатели.",
  "plugins.collectors.brief.dataQuality": "Качество на данните",
  "plugins.command.suspended":
    "/{name} от {pluginId} е изключена: проваляше се твърде често и остава спряна до рестарт на сървъра на Tavi.",
  "plugins.command.tooMany": "Твърде много команди наведнъж: опитай /{name} пак след малко.",
  "plugins.command.gone": "/{name}: {pluginId} вече не работи.",
  "plugins.command.failed": "/{name} от {pluginId} се провали.",
  "plugins.command.timedOut": "/{name} от {pluginId} се провали: времето ѝ изтече.",
} as const satisfies CatalogFor<typeof en>;

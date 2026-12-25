import { personNameKey } from "@tavi/contracts";

/**
 * The passwords everybody tries first.
 *
 * What people pick is mostly a word, a name or a run along the keyboard, dressed the same few ways: a capital, `0` for
 * `o`, a year or `123` or `!` at an end, the word twice. The commonest of those are kept here and the dressing is undone.
 * It is a short list and not every common password is on it; the waits between tries are what stops a longer one. The
 * whole password is compared, never a part of it: "purple monkey dishwasher" is not refused for its monkey.
 */
const WORDS = new Set(
  `password passwort passcode pass passwd secret login signin welcome letmein changeme default admin administrator
root user username guest test testing tester demo temp temporary master access server computer internet system
qwerty qwertyuiop qwertz azerty asdfgh asdfghjkl zxcvbn zxcvbnm qazwsx qazwsxedc wsxedc qweasd qweasdzxc asdf qwer zxcv
abc abcd abcde abcdef abcdefg abcdefgh
iloveyou ilovegod iloveu loveyou loveme love lovely lover forever together always friend friends family mother father
mommy daddy mama papa sister brother baby babygirl babyboy sweetheart sweety sweetie honey darling angel angels princess
prince queen king kingdom beautiful beauty pretty cutie sexy hottie girl boy
football baseball basketball softball soccer hockey tennis golf volleyball swimming running skateboard snowboard
yankees cowboys steelers lakers eagles raiders packers broncos patriots redsox giants dodgers chelsea arsenal liverpool
barcelona realmadrid juventus manchester united everton celtic rangers ferrari porsche mercedes corvette mustang camaro
chevrolet chevy toyota honda yamaha harley suzuki kawasaki jaguar cadillac lamborghini
dragon monkey tiger lion panther leopard cheetah eagle falcon phoenix wolf wolves bear panda koala rabbit bunny kitten
kitty cat dog puppy doggy horse pony dolphin shark turtle butterfly spider snake cobra viper penguin elephant buster
buddy bailey max charlie lucky lucy molly maggie rocky shadow smokey ginger pepper cookie coco oreo tigger
sunshine sunflower flower flowers rose lily daisy violet summer winter spring autumn january february march april may june
july august september october november december monday tuesday wednesday thursday friday saturday sunday rainbow sunset
moonlight moon star stars starlight sky ocean beach island river mountain forest thunder lightning storm snow snowball
snowflake fire ice water earth heaven
superman batman spiderman ironman wolverine hulk joker avengers pokemon pikachu naruto starwars startrek skywalker yoda
matrix gandalf frodo hobbit merlin wizard magic harrypotter hogwarts disney mickey minnie winnie pooh simpsons homer
minecraft fortnite roblox nintendo playstation xbox warcraft diablo counterstrike zelda mario sonic tetris
google facebook instagram twitter youtube yahoo hotmail gmail apple iphone samsung android microsoft windows linux
amazon netflix spotify whatsapp telegram linkedin myspace dropbox
chocolate cheese banana orange strawberry cherry peaches apples pizza coffee pepsi cocacola candy sugar butter cupcake
purple yellow green blue red black white silver golden gold diamond crystal platinum
freedom liberty justice victory peace hope faith grace trustno trustnoone whatever nothing something anything everything
success winner champion legend hero soldier warrior hunter ranger ninja samurai pirate killer destroyer assassin
money dollar million billion rich lottery casino business company office manager
music guitar piano drummer rockstar metallica nirvana slipknot eminem beatles blink greenday linkinpark madonna
jesus christ jesuschrist god bible church blessed blessing
michael michelle jennifer jessica ashley amanda daniel david joseph joshua matthew andrew anthony christopher christian
christina nicholas nicole natasha natalie samantha stephanie steven thomas william robert richard charles james john
jordan justin brandon benjamin alexander alexandra alexis alejandro andrea angela anna barbara carlos carolina catherine
danielle diana elizabeth emily eric fernando francisco gabriel george hannah heather isabella jackson jacob jasmine
jonathan juan karen katherine kevin kimberly laura lauren leonardo louise marcus margaret maria martin martina
melissa miguel monica olivia oliver patricia patrick peter rachel rebecca ricardo roberto samuel sandra sarah scott
sebastian sophia sophie taylor tyler vanessa victoria vincent virginia
america american canada england london paris berlin germany france italy italia russia brazil brasil mexico india china
australia ireland scotland newyork california texas florida chicago boston dallas houston sofia bulgaria europe
hello goodbye thankyou please sorry fuck fuckyou fuckoff asshole bitch shit bullshit pussy cock penis
home house myhome ourhome household hub wifi router printer camera
парола тайна админ администратор потребител привет здравей здравейте обичам обичамте любов приятел приятели семейство
майка баща сестра брат слънце слънчице принцеса ангел дракон маймуна футбол левски цска българия софия пловдив варна
бургас йцукен явертъ ябълка лято зима мария иван георги димитър николай петър александър елена ивана
parola levski cska obicham obichamte slance slanchice
ivan georgi dimitar nikolay petar aleksandar elena ivana maria stefan hristo todor plamen krasimir desislava gergana
стефан христо тодор пламен красимир десислава гергана виктория габриела
midnight garfield dragonball butterfl hellokitty godzilla helloworld babygurl blackcat bluebird bulldog bulldogs casper
chicken chocolat cowboy creative crystal1 darkness dolphins dreamer firebird fireball fishing gangster gateway goldfish
hardcore hollywood infinity jellybean kawaii ladybug lollipop marlboro marshall mastermind motorola mountains mushroom
newlife nicole1 notebook passport peaceful peanut peekaboo player playboy popcorn portugal precious princesa pumpkin
qwerty12 raiders1 remember scooter scorpion security septembe skittles slayer snickers softball spartan speedy
squirrel starfish stargate strawber sunshin superstar sweetpea teddybear thebest tinkerbell trinity trouble truelove
universe unicorn valentine vampire volcano volleyba welcome1 windsurf wrestling zombie zaq12wsx
iloveme iloveyou2 iloveyousomuch loveyou2 mylove mybaby myfamily mydog mycat ourfamily familia familie family4 bestfriend
bestfriends bigdaddy bigdog blackjack blessing carpediem cheesecake computador contraseña motdepasse hunter2 letmein2
nopassword mypassword newpassword yourpassword thepassword qwerty1234 startrek1 test1234 abc123 abcd1234 a1b2c3
aaron adrian adriana albert alberto alex alexandre alfredo alice alicia alison allison alyssa amber andre andreas
andres angelica angelina angelo anita annie antonio ariana arthur ashton austin barbie beatrice bernard bethany
beverly bianca bradley brandi brandy brenda brendan brian brianna brittany brooklyn bruno bryan caitlin cameron camila
carla carmen caroline carrie cassandra cassie cecilia cesar chantal charlene charlotte chelsey cheyenne chris
christine cindy claire claudia cody colleen connor courtney cristian cristina cynthia dakota damian danny darren
deborah denise dennis derek destiny diego dominic donald donna douglas dylan eddie eduardo edward eleanor elijah emma
enrique erica ethan eugene evelyn felipe fernanda florence frances frank fred gabriela gabriella gerald gerard gloria
grant gregory guillermo harold harry harvey hayden helena henry howard isabel isabelle jamie janice jeffrey jeremy
jerome jessie jesse joanna johnny jonathon josephine joyce judith julia julian juliana julie juliet kathleen kathryn
katie kayla keith kelly kenneth kristen kristina kyle larry lawrence leslie lillian linda lindsay lindsey lorenzo
lorena louis lucas luis madison malcolm manuel marcel marco marianne marie marilyn marina marion marissa marjorie mark
martha mathew maurice megan melanie melinda meredith michele mitchell mohamed mohammed morgan nadia nancy nathan
nathaniel norman olivier pamela paola patrice paul paula pedro philip phillip priscilla rafael ramona raymond regina
renata reginald roger roland ronald rosemary russell ruth sabrina sally santiago savannah serena sergio shannon sharon
shelby sheila shirley sierra simone spencer stacey stella stephen steve stewart susan sydney sylvia tamara tatiana
teresa theodore theresa tiffany timothy tracy travis trevor valeria valerie vanesa vernon veronica vicente vincenzo
virginie vivian walter wendy wesley whitney xavier yolanda yvonne zachary academy action adidas airplane alabama
alaska amsterdam anaconda animal antonia apollo archangel argentina arizona armani athena atlanta awesome badass
badboy badger bandit basket beaver bigboy bigtits bonnie boomer bubbles budapest budweiser bullet buttercup canon
captain cardinal cardinals caramel cartman castle celebrity champions charger chester chevelle chopper cinderella
classic clover colombia colorado compaq concrete contact cooper copper cosmos courage cowgirl cricket crusader cyclone
daytona defender deftones delta democrat denver detroit devil devils discover discovery doctor domino doraemon dragons
dreams einstein electric element elephants emerald energy engineer enigma enterprise explorer express extreme falcons
fantasy fearless fender formula fountain foxtrot friendship frog froggy galaxy galatasaray genesis genius gemini
gibson gladiator goddess goldberg goldstar goodluck gorilla graphics gunner hamburg hamilton hammer hammers happiness
happy happyday hawaii hawkeye heineken hendrix highland holiday honeybee hornet hornets houdini hurricane iceman
illinois immortal impala indian indiana indians inferno insane inside intrepid jackass jackpot jamaica jasper johncena
journey jupiter kangaroo katana keyboard kingkong kisses knight knights kobebryant laptop lasvegas lebron legolas
leather lizard longhorn loser lovebird loveless lucifer macintosh madness magnolia magnum marine marines maverick
maxwell mechanic megaman melody memories memphis mercury messenger miami minnesota mitsubishi mobile monster montana
montreal morpheus mortgage mystery napoleon nascar national nathalie navajo nebraska network nightmare nissan nokia
octopus oklahoma operator oranges orlando pacific paintball panasonic pantera panthers paradise pavilion pebbles
penelope phantom philips photo picasso pickle pictures pineapple pinky pioneer pirates pistons poland police porkchop
portland potato powder predator presario preston princeton private professor prophet punisher pyramid quality
quicksilver racing rainbows rammstein random raptor rastafari redhead redskins redwings reggae remington reptile
republic revolution rhinoceros robotics rockyou rolling romance rootbeer roses russian sailormoon sailor saints samson
sandwich santa santafe saturn scarface scarlet schalke school scorpio scrabble seattle seminole senators sentinel
serenity shalom shanghai sherlock simple singapore skeleton skipper smiles smiley smooth sniper snoopy snowflakes
socrates sparkle sparky speaker specialized spitfire sporting stanley starbucks starcraft station stingray stranger
student studio sublime subaru sunrise surfer suzanne sweden sweetness swordfish switzerland symphony teacher tequila
terminator therock thirteen thumper tigers timber titanic titans toolbox topgun toronto toshiba tottenham tractor
transformers triumph trooper trucks trumpet tsunami tupac turkey unknown valencia valentina valentino vampires vegeta
venice venus victor viking vikings vision volkswagen volvo wallpaper warlock warning washington watermelon webmaster
westham wildcat wildcats windmill wisconsin wolfgang wolfpack wonderful woodstock yamamoto yellowstone zeppelin zxcvb`.split(/\s+/u),
);

/** Tavi's own words: the first a neighbour would try. */
const OURS = ["tavi", "familyhub", "tavihub"];

/** Rows of a keyboard and the alphabet: a run along one, either way, is no password. */
const RUNS = [
  "012345678901234567890",
  "1234567891011121314",
  "147258369",
  "159357",
  "159753456",
  "741852963",
  "789456123",
  "123654789",
  "!@#$%^&*()",
  "a1b2c3d4e5f6g7h8i9j0",
  "abcdefghijklmnopqrstuvwxyz",
  "qwertyuiop",
  "asdfghjkl",
  "zxcvbnm",
  "qwertyuiopasdfghjklzxcvbnm",
  "явертъуиопшщасдфгхйклзьцжбнм",
  "йцукенгшщзхъфывапролджэячсмитьбю",
  "1qaz2wsx3edc4rfv5tgb6yhn7ujm",
  "1q2w3e4r5t6y7u8i9o0p",
  "q1w2e3r4t5y6u7i8o9p0",
  "абвгдежзийклмнопрстуфхцчшщъьюя",
].flatMap((run) => [run, [...run].reverse().join("")]);

const inRun = (text: string): boolean => RUNS.some((run) => run.includes(text));

/** The letters some digits and signs stand for; a `1` is an `i` to some and an `l` to others. */
const LETTER_OF: Readonly<Record<string, string>> = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", "@": "a", $: "s", "!": "i" };
const plain = (text: string): string => text.replaceAll(/[013457@$!]/gu, (sign) => LETTER_OF[sign] ?? sign);
const spelled = (text: string): readonly string[] => [text, plain(text), plain(text.replaceAll("1", "l"))];
const lettersAndDigits = (text: string): string => text.replaceAll(/[^\p{L}\p{M}\p{N}]/gu, "");

/** The piece a text is made of end to end: "abab" is "ab" twice, "a password" is itself. */
function repeatedPiece(text: string): string {
  for (let length = 1; length <= text.length / 2; length += 1)
    if (text.length % length === 0 && text === text.slice(0, length).repeat(text.length / length)) return text.slice(0, length);
  return text;
}

/** A day somebody was born on, whichever way round day, month and year go. */
const DATE =
  /^(?:(?:0[1-9]|[12]\d|3[01])(?:0[1-9]|1[0-2])(?:19|20)\d\d|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:19|20)\d\d|(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))$/u;
const WRITTEN_DATE = /^(?:\d{1,2}[-./]\d{1,2}[-./](?:19|20)\d\d|(?:19|20)\d\d[-./]\d{1,2}[-./]\d{1,2})$/u;

/** Whether a text is a pattern nobody has to know anything to try: a run, a few characters over and over, a day. */
function isPattern(text: string): boolean {
  if (DATE.test(text) || WRITTEN_DATE.test(text)) return true;
  const piece = repeatedPiece(text);
  if (piece !== text && piece.length < 4) return true;
  // "11223344" is "1234" with a heavy finger, and "12344321" is "1234" there and back.
  const half = text.slice(0, text.length / 2);
  const mirrored = text === half + [...half].reverse().join("");
  return inRun(piece) || inRun(text.replaceAll(/(.)\1+/gu, "$1")) || (mirrored && inRun(half));
}

/** Characters around a word that are its dressing whatever they are: a year and a sign. More of them are the password. */
const DRESSING_MAX = 5;

/** The text without the digits and signs around it, or all of it when those are what makes it hard to guess. */
function bare(text: string): string {
  const before = /^[^\p{L}]*/u.exec(text)?.[0] ?? "";
  if (before === text) return text;
  const after = /[^\p{L}]*$/u.exec(text)?.[0] ?? "";
  const hard = [before, after].filter((end) => !isPattern(end)).join("");
  return hard.length > DRESSING_MAX ? text : text.slice(before.length, text.length - after.length);
}

/** A person's name whole, each part of it, and the parts the other way round. */
function namesOf(name: string): readonly string[] {
  const parts = personNameKey(name)
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((part) => part !== "");
  return [parts.join(""), [...parts].reverse().join(""), ...parts.filter((part) => part.length >= 3)];
}

/** Whether a password is among the first anyone would try for a person called one of `names`. */
export function isCommonPassword(password: string, names: readonly string[] = []): boolean {
  const typed = password
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[\s\p{Default_Ignorable_Code_Point}]+/gu, "");
  if (typed === "") return true;
  const known = new Set([...OURS, ...names.flatMap(namesOf)]);
  const forms = [typed, bare(typed), ...spelled(typed).slice(1).map(bare)].flatMap((form) => [
    ...spelled(form),
    ...spelled(lettersAndDigits(form)),
  ]);
  return forms.some((form) => {
    if (form === "") return false;
    const piece = repeatedPiece(form);
    return isPattern(form) || WORDS.has(piece) || known.has(piece);
  });
}

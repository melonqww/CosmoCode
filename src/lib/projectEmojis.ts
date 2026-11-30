export const emojiCategories = [
  {id: "popular", label: "Популярные", english: "Popular"},
  {id: "faces", label: "Смайлики и эмоции", english: "Smileys and emotions"},
  {id: "people", label: "Жесты и люди", english: "Gestures and people"},
  {id: "nature", label: "Животные и природа", english: "Animals and nature"},
  {id: "food", label: "Еда и напитки", english: "Food and drinks"},
  {id: "travel", label: "Места и путешествия", english: "Places and travel"},
  {id: "activities", label: "Увлечения", english: "Activities"},
  {id: "objects", label: "Предметы", english: "Objects"},
  {id: "symbols", label: "Сердца и символы", english: "Hearts and symbols"},
] as const;
export type EmojiCategory = typeof emojiCategories[number]["id"];
const groups: Record<Exclude<EmojiCategory,"popular">, [string,string,string][]> = {
  faces: [
    ["😀","Широкая улыбка","Grinning face"],["😃","Радость","Happy face"],["😄","Весёлый смайлик","Smiling face"],
    ["😁","Сияющая улыбка","Beaming face"],["😆","Смех","Laughing face"],["😅","Улыбка с каплей пота","Smiling face with sweat"],
    ["🤣","Хохот","Rolling on the floor laughing"],["😂","Слёзы радости","Tears of joy"],["🙂","Лёгкая улыбка","Slight smile"],
    ["😊","Смущённая улыбка","Blushing smile"],["😉","Подмигивание","Winking face"],["😍","Влюблённый смайлик","Heart eyes"],
    ["🥰","Улыбка с сердцами","Smiling face with hearts"],["😘","Воздушный поцелуй","Blowing a kiss"],["😎","Смайлик в очках","Smiling face with sunglasses"],
    ["🤓","Умник","Nerd face"],["🤔","Размышление","Thinking face"],["🫡","Приветствие","Saluting face"],
    ["🤗","Объятие","Hugging face"],["🥳","Праздник","Partying face"],["🤩","Восторг","Star-struck face"],
    ["😴","Сон","Sleeping face"],["😌","Спокойствие","Relieved face"],["🥹","Трогательная улыбка","Holding back tears"],
  ],
  people: [
    ["👋","Привет","Waving hand"],["👌","Отлично","OK hand"],["✌️","Победа","Victory hand"],["🤞","На удачу","Crossed fingers"],
    ["👍","Большой палец вверх","Thumbs up"],["👏","Аплодисменты","Clapping hands"],["🙌","Ура","Raised hands"],["🙏","Спасибо","Folded hands"],
    ["🤝","Рукопожатие","Handshake"],["💪","Сила","Flexed biceps"],["🫶","Сердце руками","Heart hands"],["🧑‍💻","Разработчик","Technologist"],
  ],
  nature: [
    ["🐶","Собака","Dog"],["🐱","Кот","Cat"],["🦊","Лиса","Fox"],["🐻","Медведь","Bear"],
    ["🐼","Панда","Panda"],["🐸","Лягушка","Frog"],["🦋","Бабочка","Butterfly"],["🐝","Пчела","Bee"],
    ["🌱","Росток","Seedling"],["🌿","Зелень","Herb"],["🌲","Ель","Evergreen tree"],["🌸","Сакура","Cherry blossom"],
    ["🌻","Подсолнух","Sunflower"],["☀️","Солнце","Sun"],["🌙","Луна","Crescent moon"],["🌈","Радуга","Rainbow"],
  ],
  food: [
    ["☕","Кофе","Coffee"],["🍵","Чай","Tea"],["🍎","Яблоко","Apple"],["🍋","Лимон","Lemon"],
    ["🍓","Клубника","Strawberry"],["🍒","Вишня","Cherries"],["🥑","Авокадо","Avocado"],["🍕","Пицца","Pizza"],
    ["🍔","Бургер","Burger"],["🍿","Попкорн","Popcorn"],["🍩","Пончик","Doughnut"],["🎂","Торт","Birthday cake"],
  ],
  travel: [
    ["🚀","Ракета","Rocket"],["✈️","Самолёт","Airplane"],["🚗","Автомобиль","Car"],["🚲","Велосипед","Bicycle"],
    ["🏠","Дом","House"],["🏕️","Кемпинг","Camping"],["🏝️","Остров","Island"],["🏔️","Горы","Mountains"],
    ["🌍","Земля","Earth"],["🌌","Космос","Milky Way"],["🪐","Планета","Planet"],["🧭","Компас","Compass"],
  ],
  activities: [
    ["⚽","Футбол","Football"],["🏀","Баскетбол","Basketball"],["🎾","Теннис","Tennis"],["🏆","Кубок","Trophy"],
    ["🏅","Медаль","Medal"],["🎯","Цель","Target"],["🎮","Видеоигры","Video games"],["🎲","Игральный кубик","Game die"],
    ["🎨","Палитра","Artist palette"],["🎸","Гитара","Guitar"],["🎹","Пианино","Piano"],["🎵","Музыка","Music"],
  ],
  objects: [
    ["💡","Идея","Light bulb"],["🧠","Мозг","Brain"],["💻","Компьютер","Laptop"],["⌨️","Клавиатура","Keyboard"],
    ["🛠️","Инструменты","Tools"],["⚙️","Шестерёнка","Gear"],["🔧","Гаечный ключ","Wrench"],["🔬","Микроскоп","Microscope"],
    ["📚","Книги","Books"],["📝","Заметки на бумаге","Memo"],["📁","Папка","Folder"],["📦","Посылка","Package"],
    ["📌","Кнопка-булавка","Pushpin"],["🔑","Ключ","Key"],["🔒","Замок","Lock"],["💎","Алмаз","Gem"],
  ],
  symbols: [
    ["❤️","Красное сердце","Red heart"],["🧡","Оранжевое сердце","Orange heart"],["💛","Жёлтое сердце","Yellow heart"],["💚","Зелёное сердце","Green heart"],
    ["💙","Синее сердце","Blue heart"],["💜","Фиолетовое сердце","Purple heart"],["🤍","Белое сердце","White heart"],["🖤","Чёрное сердце","Black heart"],
    ["✨","Искры","Sparkles"],["⭐","Звезда","Star"],["🔥","Огонь","Fire"],["⚡","Молния","Lightning"],
    ["✅","Галочка","Check mark"],["💯","Сто баллов","Hundred points"],["♾️","Бесконечность","Infinity"],["☮️","Мир","Peace"],
  ],
};
export const projectEmojis = Object.entries(groups).flatMap(([category,entries]) =>
  entries.map(([emoji,name,english])=>({emoji,name,english,category:category as EmojiCategory})),
);
const popular = ["😀","😄","😂","😊","🥰","😎","🤔","🥳","👋","👌","👍","👏","🙏","🫶","💪","🧑‍💻","🐱","🦊","🌱","🌈","☕","🎂","🚀","🌍","🎯","🎮","🎨","💡","🧠","💻","🛠️","📚","📁","📦","❤️","💜","✨","⭐","🔥","⚡"];
export function findProjectEmojis(query: string, category: EmojiCategory) {
  const search=query.trim().toLocaleLowerCase();
  if(search)return projectEmojis.filter(item=>`${item.emoji} ${item.name} ${item.english}`.toLocaleLowerCase().includes(search));
  if(category==="popular")return popular.map(emoji=>projectEmojis.find(item=>item.emoji===emoji)!);
  return projectEmojis.filter(item=>item.category===category);
}
export function normalizeRecentEmojis(value: unknown):string[] {
  return Array.isArray(value)?[...new Set(value.filter((item):item is string=>typeof item==="string"&&projectEmojis.some(entry=>entry.emoji===item)))].slice(0,16):[];
}

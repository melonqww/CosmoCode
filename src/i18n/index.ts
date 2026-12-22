import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./en.json";
import ru from "./ru.json";
import { readPreference, writePreference } from "../lib/workspaceStorage";

export const languages = [
  { value: "en", label: "English" },
  { value: "ru", label: "Русский" },
] as const;
export type Language = (typeof languages)[number]["value"];
const storageKey = "cosmocode-language-v1";
function savedLanguage(): Language {
  try {
    const saved = readPreference<string>(storageKey, "en");
    return languages.some((item) => item.value === saved) ? (saved as Language) : "en";
  } catch {
    return "en";
  }
}
if (!i18next.isInitialized)
  void i18next.use(initReactI18next).init({
    resources: { en: { translation: en }, ru: { translation: ru } },
    lng: savedLanguage(),
    fallbackLng: "en",
    supportedLngs: languages.map((item) => item.value),
    initAsync: false,
    keySeparator: false,
    nsSeparator: false,
    interpolation: { escapeValue: false },
    returnNull: false,
    react: { bindI18n: "languageChanged loaded", bindI18nStore: "added removed" },
  });
// Refresh both dictionaries when Vite updates this module; preserve the selected language.
else {
  i18next.addResourceBundle("en", "translation", en, true, true);
  i18next.addResourceBundle("ru", "translation", ru, true, true);
  void i18next.changeLanguage(i18next.language);
}
function applyLanguage(language: string) {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = language;
  }
}
applyLanguage(i18next.resolvedLanguage ?? "en");
i18next.on("languageChanged", applyLanguage);
export async function setLanguage(language: Language) {
  await i18next.changeLanguage(language);
  await writePreference(storageKey, language);
}
export function t(key: string, options?: Record<string, unknown>): string {
  return String(i18next.t(key, options));
}
export function locale(): string {
  return i18next.resolvedLanguage ?? "en";
}
export default i18next;

// Apply dictionary updates directly instead of keeping an older bundle in a live window.
if (import.meta.hot) {
  import.meta.hot.accept(["./en.json", "./ru.json"], (modules) => {
    const [english, russian] = modules;
    if (english) i18next.addResourceBundle("en", "translation", english.default, true, true);
    if (russian) i18next.addResourceBundle("ru", "translation", russian.default, true, true);
    void i18next.changeLanguage(i18next.language);
  });
}

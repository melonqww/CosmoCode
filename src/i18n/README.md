# Interface localization

The interface uses i18next and react-i18next. English is the default; the selected language is stored separately under cosmocode-language-v1. User messages, generated answers, file contents and model names are not translated.

Catalogs use the original Russian copy as stable gettext-style message IDs. Call t(messageId, parameters) for UI copy; keep business values, tool IDs and saved settings independent of translated labels. Dynamic values use named interpolation ({{name}}); use i18next count and plural variants for count-dependent messages. Subscribe with useTranslation in standalone React roots.

To add a language, create a JSON catalog containing the same message IDs, import it in index.ts and register its native name in languages and its resource bundle. Update both existing catalogs when adding copy. Missing translations fall back to English. Do not translate text by replacing DOM content or concatenate user content into message IDs.

Run `npm run test:localization` after changing interface text. The regression suite also runs it. The check covers matching dictionaries, empty and duplicate keys, interpolation variables, literal and conditional translation calls, known dynamic label maps, and Russian text written directly in JSX. It loads the real i18next resources to check rendering and language persistence using isolated preferences. It cannot judge every translation's wording or translate user content and external provider responses.

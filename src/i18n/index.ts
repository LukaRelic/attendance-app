import { readdir, readFile } from 'node:fs/promises';

type TranslationValue = string | { [key: string]: TranslationValue };
type TranslationParams = Record<string, string | number>;

const translations = new Map<string, string>();
const translationDirectory = new URL('./de/', import.meta.url);
const translationFiles = await readdir(translationDirectory);

for (const file of translationFiles.filter((entry) => entry.endsWith('.json'))) {
  const contents = await readFile(new URL(file, translationDirectory), 'utf8');
  const section = JSON.parse(contents) as Record<string, TranslationValue>;
  const namespace = file.slice(0, -'.json'.length);

  function addTranslations(values: Record<string, TranslationValue>, prefix: string): void {
    for (const [key, value] of Object.entries(values)) {
      const fullKey = `${prefix}.${key}`;
      if (typeof value === 'string') {
        translations.set(fullKey, value);
      } else {
        addTranslations(value, fullKey);
      }
    }
  }

  addTranslations(section, namespace);
}

export function t(key: string, params: TranslationParams = {}): string {
  const message = translations.get(key);
  if (message === undefined) throw new Error(`Missing translation: ${key}`);
  return message.replace(/\{([a-zA-Z0-9_]+)\}/g, (placeholder, name: string) => {
    if (!(name in params)) return placeholder;
    return String(params[name]);
  });
}

export function getTranslationKeys(): string[] {
  return [...translations.keys()];
}

type Values = Record<string, unknown>

function lookup(value: unknown, path: string): unknown {
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key))
      return undefined
    value = Reflect.get(value, key)
  }
  return value
}

const escapes: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '/': '&#x2F;',
}

function createInstance() {
  const bundles = new Map<string, Map<string, Values>>()
  let languages: string[] = []
  return {
    async init({ lng, fallbackLng }: { lng: string; fallbackLng?: string }) {
      languages = [lng]
      if (fallbackLng) languages.push(fallbackLng)
    },
    addResourceBundle(language: string, namespace: string, values: Values) {
      const resources = bundles.get(language) ?? new Map<string, Values>()
      resources.set(namespace, { ...resources.get(namespace), ...values })
      bundles.set(language, resources)
    },
    getFixedT(language: string | null, namespace: string) {
      return (key: string, values: Values = {}) => {
        for (const locale of language
          ? [language, ...languages.slice(1)]
          : languages) {
          const base = locale.split('-')[0] ?? locale
          const translation =
            lookup(bundles.get(locale)?.get(namespace), key) ??
            lookup(bundles.get(base)?.get(namespace), key)
          if (typeof translation !== 'string') continue
          return translation.replace(
            /{{\s*([\w.-]+)\s*}}/g,
            (match, name: string) => {
              const value = lookup(values, name)
              if (value === undefined) return match
              return String(value).replace(
                /[&<>"'/]/g,
                (char) => escapes[char] ?? char,
              )
            },
          )
        }
        return key
      }
    },
  }
}

export const translations = {
  language: typeof navigator === 'undefined' ? 'en' : navigator.language,
  createInstance,
}

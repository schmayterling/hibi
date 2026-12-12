import type { HostTextRequest, HostTextResult } from '../../shared/host-network'
import { plainText } from './lookup.ts'
import {
  DictionaryError,
  type DictionaryProvider,
  type Entry,
  type Lang,
  type Related,
  type Source,
} from './providers.ts'

type GetText = (request: HostTextRequest) => Promise<HostTextResult>

/** Response text, or null when the service has no page for the request. */
async function read(getText: GetText, url: string) {
  let result: HostTextResult
  try {
    result = await getText({ url })
  } catch {
    throw new DictionaryError('unavailable')
  }
  if (result.ok) return result.value.text
  if (result.code === 'http-status' && result.status === 404) return null
  throw new DictionaryError(
    result.code === 'http-status'
      ? result.status === 429
        ? 'rate-limited'
        : 'unavailable'
      : result.code === 'permission-denied'
        ? 'denied'
        : result.code === 'timeout' || result.code === 'unavailable'
          ? 'offline'
          : 'unavailable',
  )
}

/** Closing the dialog stops follow-up requests; the host cannot cancel one in flight. */
function stopIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw new DictionaryError('unavailable')
}

/** Malformed answers count as unavailable, so they are retried instead of kept. */
function parsed<T>(parse: () => T) {
  try {
    return parse()
  } catch {
    throw new DictionaryError('unavailable')
  }
}

/**
 * Successful answers are kept for the session; failures are retried. With
 * `cachedOnly`, a key that was never requested (or whose request failed)
 * resolves to undefined without calling `load`, so nothing is sent.
 */
function remember<T>(load: (key: string) => Promise<T>) {
  const cache = new Map<string, Promise<T>>()
  return async (key: string, cachedOnly = false): Promise<T | undefined> => {
    let value = cache.get(key)
    if (!value) {
      if (cachedOnly) return undefined
      value = load(key)
      cache.set(key, value)
      value.catch(() => cache.delete(key))
    }
    return value
  }
}

const wiktionarySection: Record<Lang, readonly string[]> = {
  en: ['en'],
  zh: ['zh'],
  // English Wiktionary files Cantonese senses under Chinese.
  yue: ['yue', 'zh'],
  ja: ['ja'],
  tl: ['tl'],
  fr: ['fr'],
  de: ['de'],
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** Sections of a Wiktionary REST definition response, by language code; `{}` has none. */
function parsePage(text: string) {
  const page: unknown = JSON.parse(text)
  if (
    !isRecord(page) ||
    !Object.values(page).every(
      (usages) =>
        Array.isArray(usages) &&
        usages.every(
          (usage) =>
            isRecord(usage) &&
            Array.isArray(usage.definitions) &&
            usage.definitions.every(
              (definition) =>
                isRecord(definition) &&
                typeof definition.definition === 'string',
            ),
        ),
    )
  )
    throw new SyntaxError()
  return page
}

/** Parses the Wiktionary REST definition response for one language. */
export function parseWiktionary(
  text: string,
  term: string,
  lang: Lang,
): Entry[] {
  return wiktionaryEntries(parsePage(text), term, lang)
}

function wiktionaryEntries(
  sections: Record<string, unknown>,
  term: string,
  lang: Lang,
): Entry[] {
  const key = wiktionarySection[lang].find((code) =>
    Array.isArray(sections[code]),
  )
  const source: Source = {
    name: 'Wiktionary',
    license: 'CC BY-SA 4.0',
    url: `https://en.wiktionary.org/wiki/${encodeURIComponent(term)}`,
  }
  const entries: Entry[] = []
  for (const item of key ? (sections[key] as unknown[]) : []) {
    const usage = item as {
      partOfSpeech?: unknown
      definitions?: unknown
    } | null
    const senses = []
    for (const definition of Array.isArray(usage?.definitions)
      ? usage.definitions
      : []) {
      const gloss =
        typeof definition?.definition === 'string'
          ? plainText(definition.definition)
          : ''
      if (!gloss || senses.length >= 8) continue
      const raw = definition.parsedExamples?.[0]?.example
      const example = typeof raw === 'string' ? plainText(raw) : ''
      senses.push(example ? { gloss, example } : { gloss })
    }
    if (!senses.length) continue
    entries.push({
      term,
      lang: key === 'zh' ? 'zh' : lang,
      ...(typeof usage?.partOfSpeech === 'string'
        ? { partOfSpeech: usage.partOfSpeech.toLowerCase() }
        : {}),
      senses,
      source,
    })
    if (entries.length >= 8) break
  }
  return entries
}

/** Wikimedia asks for a descriptive User-Agent (sent by the host) and allows 200 requests a minute. */
export function wiktionaryProvider(getText: GetText): DictionaryProvider {
  const page = remember(async (term: string) => {
    const text = await read(
      getText,
      `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(term)}`,
    )
    return text === null ? null : parsed(() => parsePage(text))
  })
  return {
    id: 'wiktionary',
    label: 'Wiktionary',
    kind: 'online',
    languages: ['en', 'zh', 'yue', 'ja', 'tl', 'fr', 'de'],
    async lookup(term, lang, signal, cachedOnly) {
      // German noun capitalization can distinguish an entry from its lowercase form.
      const lower = term.toLowerCase()
      let titles = [lower, term]
      if (lower === term) titles = [term]
      else if (lang === 'de') titles = [term, lower]
      for (const title of titles) {
        stopIfAborted(signal)
        const sections = await page(title, cachedOnly)
        stopIfAborted(signal)
        const entries = sections ? wiktionaryEntries(sections, title, lang) : []
        if (entries.length) return entries
      }
      return []
    },
  }
}

/** Parses a Datamuse word list, dropping the looked-up word itself. */
export function parseWords(text: string, word: string): string[] {
  const items: unknown = JSON.parse(text)
  if (
    !Array.isArray(items) ||
    !items.every((item) => isRecord(item) && typeof item.word === 'string')
  )
    throw new SyntaxError()
  const words = new Set<string>()
  for (const item of items as { word: string }[])
    if (
      item.word.trim() &&
      item.word.length <= 80 &&
      item.word.toLowerCase() !== word.toLowerCase() &&
      words.size < 24
    )
      words.add(item.word.trim())
  return [...words]
}

// ponytail: Datamuse is keyless up to 100,000 requests a day only until early
// 2027, when it will require an API key. Add a stored key or drop this source.
export function datamuseProvider(getText: GetText): DictionaryProvider {
  const list = (relation: 'syn' | 'ant') =>
    remember(async (word: string) => {
      const text = await read(
        getText,
        `https://api.datamuse.com/words?rel_${relation}=${encodeURIComponent(word)}&max=24`,
      )
      return text === null ? [] : parsed(() => parseWords(text, word))
    })
  const lists = { syn: list('syn'), ant: list('ant') }
  const source: Source = {
    name: 'Datamuse',
    license: 'Datamuse API',
    url: 'https://www.datamuse.com/api/',
  }
  return {
    id: 'datamuse',
    label: 'Datamuse',
    kind: 'online',
    languages: ['en'],
    lookup: async () => [],
    async related(term, _lang, signal, cachedOnly): Promise<Related | null> {
      const key = term.toLowerCase()
      const words = async (relation: 'syn' | 'ant') => {
        stopIfAborted(signal)
        const found = await lists[relation](key, cachedOnly)
        stopIfAborted(signal)
        return found
      }
      const synonyms = await words('syn')
      const antonyms = synonyms && (await words('ant'))
      if (!synonyms || !antonyms) return null
      return synonyms.length || antonyms.length
        ? { synonyms, antonyms, source }
        : null
    },
  }
}

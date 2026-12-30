import { headingAnchor } from './heading-anchor.ts'
import { defaultNoteSyntax, type NoteSyntax, noteLexer } from './note-syntax.ts'

export function wikiHref(target: string) {
  const separator = target.indexOf('#')
  if (
    separator < 0 ||
    target.startsWith('#^', separator) ||
    target.includes('#', separator + 1)
  )
    return `obsidian-wiki:${encodeURIComponent(target)}`

  const file = target.slice(0, separator)
  const heading = target.slice(separator + 1)
  const href = file ? `obsidian-wiki:${encodeURIComponent(file)}` : ''
  return `${href}#${encodeURIComponent(headingAnchor(heading))}`
}

export function localTargetPath(from: string, href: string): string | null {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href)) return null
  let path: string
  try {
    path = decodeURIComponent(href.split(/[?#]/)[0] ?? '')
  } catch {
    return null
  }
  if (!path || path.includes('\\') || path.includes('\0')) return null
  const parts = path.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  return parts.join('/')
}

export function resolveLocalTarget(target: string, paths: ReadonlySet<string>) {
  if (paths.has(target)) return target
  const markdown = `${target}.md`
  return paths.has(markdown) ? markdown : null
}

export function localTarget(
  from: string,
  href: string,
  paths: ReadonlySet<string>,
) {
  const target = localTargetPath(from, href)
  return target === null ? null : resolveLocalTarget(target, paths)
}

export function wikiTargetName(target: string): string | null {
  const file = target.split('#', 1)[0]?.trim() ?? ''
  if (file.includes('\\') || file.includes('\0')) return null
  return file
}

const fold = (value: string) => value.normalize('NFC').toLowerCase()
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)

const uniqueMatch = (matches: string[]) =>
  matches.length === 1 ? (matches[0] ?? null) : null

export function indexNoteBasename(
  basenames: Map<string, string[]>,
  path: string,
) {
  const key = fold(basename(path))
  const matches = basenames.get(key)
  if (matches) matches.push(path)
  else basenames.set(key, [path])
}

export function resolveWikiTarget(
  from: string,
  file: string,
  paths: ReadonlySet<string>,
  basenames?: ReadonlyMap<string, readonly string[]>,
) {
  if (!file) return from
  const matchingPaths = (candidates: string[]) => {
    const keys = candidates.map((candidate) => fold(basename(candidate)))
    if (basenames) return keys.flatMap((key) => basenames.get(key) ?? [])
    return [...paths].filter((path) => keys.includes(fold(basename(path))))
  }
  if (/^(?:\.{1,2}\/|\/)/.test(file)) {
    const path = localTargetPath(from, file)
    if (path === null) return null
    const exact = resolveLocalTarget(path, paths)
    if (exact) return exact
    const candidates = [path, `${path}.md`]
    const locations = candidates.map(fold)
    const matches = matchingPaths(candidates).filter((candidate) =>
      locations.includes(fold(candidate)),
    )
    return uniqueMatch(matches)
  }
  if (file.split('/').includes('..')) return null
  const name = file
  const candidates = /\.md$/i.test(name) ? [name] : [name, `${name}.md`]
  const parent = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : ''
  for (const candidate of candidates) {
    if (paths.has(candidate)) return candidate
    const beside = parent ? `${parent}/${candidate}` : candidate
    if (paths.has(beside)) return beside
  }
  const possible = matchingPaths(candidates)
  for (const candidate of candidates) {
    for (const location of [
      candidate,
      parent ? `${parent}/${candidate}` : candidate,
    ]) {
      const key = fold(location)
      const matches = possible.filter((path) => fold(path) === key)
      if (matches.length) return uniqueMatch(matches)
    }
  }
  if (name.includes('/')) {
    const matches = possible.filter((path) =>
      candidates.some((candidate) =>
        fold(path).endsWith(`/${fold(candidate)}`),
      ),
    )
    return uniqueMatch(matches)
  }
  if (basenames) {
    const exact = possible.filter((path) => candidates.includes(basename(path)))
    if (exact.length) return uniqueMatch(exact)
  }
  return uniqueMatch(possible)
}

export function wikiTarget(
  from: string,
  target: string,
  paths: ReadonlySet<string>,
  basenames?: ReadonlyMap<string, readonly string[]>,
) {
  const name = wikiTargetName(target)
  return name === null ? null : resolveWikiTarget(from, name, paths, basenames)
}

export function noteBasenames(paths: ReadonlySet<string>) {
  const basenames = new Map<string, string[]>()
  for (const path of paths) indexNoteBasename(basenames, path)
  return basenames
}

export function noteReferences(
  source: string,
  syntax: NoteSyntax = defaultNoteSyntax,
  lexed?: ReturnType<typeof noteLexer>,
) {
  const links: string[] = []
  const wikilinks: string[] = []
  const { parser, tokens } = lexed ?? noteLexer(source, syntax)
  parser.walkTokens(tokens, (token) => {
    if (token.type === 'link') links.push(token.href)
    if (token.type === 'obsidianWikiLink' || token.type === 'obsidianEmbed')
      wikilinks.push(String(token.target ?? ''))
    return []
  })
  return { links, wikilinks }
}

export function noteTargets(
  source: string,
  from: string,
  paths: ReadonlySet<string>,
  references = noteReferences(source),
  basenames?: ReadonlyMap<string, readonly string[]>,
) {
  const targets = new Set<string>()
  for (const href of references.links) {
    const target = localTarget(from, href, paths)
    if (target) targets.add(target)
  }
  for (const href of references.wikilinks) {
    const target = wikiTarget(from, href, paths, basenames)
    if (target) targets.add(target)
  }
  targets.delete(from)
  return [...targets]
}

import { sanitizeCss, tokenize } from '../obsidian-themes/sanitize.ts'

export interface PluginManifest {
  id: string
  name: string
  version: string
  minAppVersion: string
  description: string
  author: string
  isDesktopOnly: boolean
  dir?: string
}

export interface InstalledPlugin {
  manifest: PluginManifest
  hash: string
  enabled: boolean
  hasStyles: boolean
  fullAccess?: boolean
  error?: string
  origin?: 'folder' | 'vault' | 'community'
  source?: CommunityPluginSource
}

export type CommunityPluginSource = {
  repo: string
  author?: string
  release: string
  hashes: { manifest: string; main: string; styles: string | null }
}

export function parseCommunityPluginSource(
  value: unknown,
): CommunityPluginSource {
  if (!value || typeof value !== 'object')
    throw new Error('Invalid community plugin source.')
  const source = value as CommunityPluginSource
  if (
    !/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/.test(source.repo) ||
    typeof source.repo !== 'string' ||
    source.repo.length > 200 ||
    ['.', '..'].includes(source.repo.split('/')[1]!) ||
    typeof source.release !== 'string' ||
    !source.release ||
    source.release.length > 200 ||
    !source.hashes ||
    !/^[a-f0-9]{64}$/.test(source.hashes.manifest) ||
    !/^[a-f0-9]{64}$/.test(source.hashes.main) ||
    (source.hashes.styles !== null &&
      !/^[a-f0-9]{64}$/.test(source.hashes.styles))
  )
    throw new Error('Invalid community plugin source.')
  return {
    repo: source.repo,
    release: source.release,
    hashes: { ...source.hashes },
    ...(typeof source.author === 'string'
      ? { author: source.author.slice(0, 500) }
      : {}),
  }
}

export const pluginLimits = {
  'manifest.json': 64 * 1024,
  'main.js': 5 * 1024 * 1024,
  'styles.css': 1024 * 1024,
  'data.json': 1024 * 1024,
} as const

export const validPluginId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)

export function parseObsidianManifest(value: unknown): PluginManifest {
  const invalid = () => {
    throw new Error('This folder has no valid Obsidian plugin manifest.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid()
  const data = value as Record<string, unknown>
  if (!validPluginId(data.id)) return invalid()
  const text = (key: string, limit: number) => {
    const value = data[key]
    if (typeof value !== 'string' || !value.trim() || value.length > limit)
      return invalid()
    return value.trim()
  }
  const manifest = {
    id: data.id,
    name: text('name', 120),
    version: text('version', 40),
    minAppVersion: text('minAppVersion', 40),
    description: text('description', 1000),
    author: text('author', 120),
    isDesktopOnly: data.isDesktopOnly as boolean,
  }
  if (
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version) ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.minAppVersion) ||
    typeof data.isDesktopOnly !== 'boolean'
  )
    return invalid()
  return manifest
}

/** CSS is data. No imports or external/relative resource requests, including escaped tokens. */
export function validatePluginCss(css: string): void {
  const tokens = tokenize(css).values()
  const nextArgument = () => {
    const token = tokens.next().value
    return token?.type === 'ws' ? tokens.next().value : token
  }
  const parts: string[] = []
  const blocked = 'Plugin CSS cannot import stylesheets or load resources.'
  for (const token of tokens) {
    if (token.type === 'comment') {
      if (!token.raw.endsWith('*/') || token.raw.length < 4)
        throw new Error('Plugin CSS contains an unterminated comment.')
      continue
    }
    if (token.type === 'bad-url' || token.type === 'bad-string')
      throw new Error(blocked)
    if (
      token.type === 'url' ||
      (token.type === 'function' && token.value === 'url')
    ) {
      let url = token.value
      let raw = token.raw
      if (token.type === 'function') {
        const argument = nextArgument()
        if (argument?.type !== 'string') throw new Error(blocked)
        if (nextArgument()?.type !== ')') throw new Error(blocked)
        url = argument.value
        raw += `${argument.raw})`
      }
      // Check just the resource. Theme selector aliases must not change plugin styles.
      if (
        !/^data:[^,]+,/i.test(url) ||
        !raw.endsWith(')') ||
        sanitizeCss(`a{background:${raw}}`).dropped.length
      )
        throw new Error(blocked)
      parts.push(' ')
      continue
    }
    if (token.type === 'at') parts.push(`@${token.value}`)
    else if (token.type === 'function') parts.push(`${token.value}(`)
    else if (token.type === 'string') parts.push(`"${token.value}"`)
    else if (token.type === 'ident') parts.push(token.value)
    else parts.push(token.raw)
  }
  if (
    /@import\b|(?:url|src|(?:-webkit-)?(?:image-set|cross-fade)|image|expression)\s*\(|(?:^|[^\w-])(?:javascript|https?|file|(?:-ms-)?behavior|(?:-moz-)?binding)\s*:/i.test(
      parts.join(''),
    )
  )
    throw new Error(blocked)
}

/** Served as a static script, preserving Hibi's no-eval CSP. The runtime consumes this once. */
export function wrapObsidianPlugin(
  source: string,
  identity: string,
  capability?: string,
): string {
  return `(() => {
const bridge = window.__hibiObsidianHost.take(${JSON.stringify(identity)});
if (!bridge) return;
${capability ? `bridge.activate(${JSON.stringify(capability)});` : ''}
const activeWindow = window;
const activeDocument = window.document;
const global = window;
const module = { exports: {} };
try {
(function (module, exports, require) {
${source.replace(/^#![^\n]*(?:\n|$)/, '')}
})(module, module.exports, bridge.require);
bridge.loaded(module.exports);
} catch (error) { bridge.failed(error); }
})();\n`
}

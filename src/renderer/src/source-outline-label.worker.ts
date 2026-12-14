import type { Token } from 'marked'
import type { MarkdownReferenceSyntax } from '../../shared/document-worker-protocol.ts'
import { markdownSourceParser } from '../../shared/markdown-source-references.ts'
import { markdownSyntax } from './markdown-syntax.ts'
import {
  readSourceOutlineLabel,
  type SourceOutlineLabelRequest,
  type SourceOutlineLabelResult,
} from './source-outline.ts'
import { createOutlineLabelRenderer } from './source-outline-label.ts'

export type OutlineLabelConfig = {
  syntax: MarkdownReferenceSyntax
  flavors: readonly string[]
  disabled: readonly string[]
}
export type OutlineLabelReply =
  | { result: SourceOutlineLabelResult }
  | { error: string }

// Let Marked parse shallow siblings in one pass. At the stack limit, resume
// the parent by replaying it with the child's cached tokens and lexer state.
function stackSafeLabels(parser: ReturnType<typeof markdownSourceParser>) {
  type State = typeof parser.Lexer.prototype.state
  type Frame = { source: string; state: State; key: string }
  const BaseLexer = parser.Lexer
  class LabelLexer<
    ParserOutput = string,
    RendererOutput = string,
  > extends BaseLexer<ParserOutput, RendererOutput> {
    readonly #cache = new Map<string, { tokens: Token[]; state: State }>()
    readonly #suspend = Symbol('nested label')
    #depth = 0
    #pending: Frame | null = null

    override inlineTokens(source: string): Token[] {
      const key = `${JSON.stringify(this.state)}:${source}`,
        frame = { source, key, state: { ...this.state } }
      if (this.#depth) {
        const cached = this.#cache.get(key)
        if (cached) {
          Object.assign(this.state, cached.state)
          return cached.tokens
        }
        if (this.#depth === 8) {
          this.#pending = frame
          throw this.#suspend
        }
      }
      this.#depth++
      const frames = [frame]
      let result: Token[] = []
      try {
        for (let current = frames.at(-1); current; current = frames.at(-1)) {
          this.state = { ...current.state }
          try {
            result = super.inlineTokens(current.source)
            this.#cache.set(current.key, {
              tokens: result,
              state: { ...this.state },
            })
            frames.pop()
          } catch (error) {
            if (error !== this.#suspend || !this.#pending) throw error
            frames.push(this.#pending)
            this.#pending = null
          }
        }
        return result
      } finally {
        this.#depth--
        this.#pending = null
        if (!this.#depth) this.#cache.clear()
      }
    }
  }
  parser.Lexer = LabelLexer
}

/** Built-in inline labels use the same token reader locally and in workers. */
export function createOutlineLabelReader(config: OutlineLabelConfig) {
  for (const [owner, id, token] of [
    ['markdown', 'strike', 'del'],
    ['text-extras', 'subscript', 'subscript'],
    ['math', 'inline', 'inlineMath'],
  ] as const) {
    if (
      !markdownSyntax
        .snapshot()
        .some((feature) => feature.id === `${owner}.${id}`)
    )
      markdownSyntax.register(owner, {
        id,
        label: id,
        group: 'Text',
        level: 'inline',
        matches: (value) => value.type === token,
      })
  }
  for (const feature of markdownSyntax.snapshot())
    markdownSyntax.setEnabled(feature.id, !config.disabled.includes(feature.id))
  const render = createOutlineLabelRenderer(config.flavors)
  if (!render) throw new Error('Unsupported source outline label syntax.')
  const parser = markdownSourceParser(config.syntax)
  stackSafeLabels(parser)
  return (request: SourceOutlineLabelRequest) =>
    readSourceOutlineLabel(request, parser, render)
}

if (typeof self !== 'undefined') {
  let read: ReturnType<typeof createOutlineLabelReader> | undefined
  self.onmessage = (
    event: MessageEvent<
      OutlineLabelConfig & { request: SourceOutlineLabelRequest }
    >,
  ) => {
    try {
      read ??= createOutlineLabelReader(event.data)
      self.postMessage({
        result: read(event.data.request),
      } satisfies OutlineLabelReply)
    } catch (error) {
      self.postMessage({
        error:
          error instanceof Error
            ? (error.stack ?? error.message)
            : String(error),
      } satisfies OutlineLabelReply)
    }
  }
}

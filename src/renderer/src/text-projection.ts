import type { Token, Tokens } from 'marked'
import type { TextProjection } from '../../shared/document-projection.ts'
import { readFrontmatter } from '../../shared/frontmatter.ts'
import { cellContent, parseRow } from '../../shared/markdown-table-source.ts'
import { lexMarkdown } from '../../shared/marked-blocks.ts'
import { sourceText } from './source-text.ts'

/** Conservative literal spans: code, images, HTML, escapes, and generated text are omitted. */
export function textProjection(
  source: string,
  markdown: boolean,
  offset = 0,
): Pick<TextProjection, 'text' | 'spans'> {
  if (!markdown)
    return {
      text: source,
      spans: [
        {
          from: 0,
          to: source.length,
          sourceFrom: offset,
          sourceTo: offset + source.length,
        },
      ],
    }
  const metadata = readFrontmatter(source)
  if (metadata)
    return textProjection(
      metadata.content,
      true,
      offset + metadata.prefix.length,
    )
  const spans: TextProjection['spans'][number][] = []
  const original = sourceText(source)
  source = original.text
  const pieces: string[] = []
  let length = 0
  const appendLine = (text: string, sourceFrom: number) => {
    if (!text) return
    if (pieces.length) {
      pieces.push('\n')
      length++
    }
    spans.push({
      from: length,
      to: length + text.length,
      sourceFrom,
      sourceTo: sourceFrom + text.length,
    })
    pieces.push(text)
    length += text.length
  }
  const append = (text: string, position: number) => {
    let from = position - offset
    for (const line of text.split('\n')) {
      appendLine(line, offset + original.toSource(from))
      from += line.length + 1
    }
  }
  const visitCell = (cell: Tokens.TableCell, raw: string, start: number) => {
    if (raw === cell.text) {
      visit(cell.tokens, raw, start)
      return
    }
    const trimmed = raw.trimStart()
    const base = start + raw.length - trimmed.length
    const content = cellContent(trimmed.trimEnd())
    if (content.text !== cell.text) return
    // Marked strips the backslash before a pipe. Only literal runs map one to one.
    visit(cell.tokens, content.text, 0, (text, at) => {
      for (const part of text.split('|')) {
        const position = content.source[at]
        if (part && position !== undefined) append(part, base + position)
        at += part.length + 1
      }
    })
  }
  const visit = (
    tokens: readonly Token[],
    raw: string,
    base: number,
    emit = append,
  ) => {
    let cursor = 0
    for (const token of tokens) {
      const at = raw.indexOf(token.raw, cursor)
      if (at < 0) continue
      cursor = at + token.raw.length
      const start = base + at
      if (['code', 'codespan', 'image', 'html', 'def'].includes(token.type))
        continue
      if (token.type === 'list') visit(token.items, token.raw, start, emit)
      else if (token.type === 'table') {
        // Marked omits the delimiter row and cells beyond the header width.
        let lineStart = 0
        for (const [index, line] of token.raw.split('\n').entries()) {
          const from = lineStart
          lineStart += line.length + 1
          if (index === 1) continue
          const row = index === 0 ? token.header : token.rows[index - 2]
          if (!row) break
          const content = line.trimStart()
          const { cells } = parseRow(
            content,
            from + line.length - content.length,
          )
          for (const [column, cell] of row.entries()) {
            const range = cells[column]
            if (!range) break
            visitCell(
              cell,
              token.raw.slice(range.from, range.to),
              start + range.from,
            )
          }
        }
      } else if (
        'tokens' in token &&
        token.tokens?.length &&
        'text' in token &&
        typeof token.text === 'string'
      ) {
        const prefix =
          token.type === 'heading'
            ? (/^(?: {0,3})#{1,6}[ \t]+/.exec(token.raw)?.[0].length ?? 0)
            : token.type === 'strong' || token.type === 'del'
              ? 2
              : token.type === 'em'
                ? 1
                : token.type === 'link' && token.raw.startsWith('[')
                  ? 1
                  : token.type === 'list_item'
                    ? (/^(?: {0,3})(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/.exec(
                        token.raw,
                      )?.[0].length ?? 0)
                    : 0
        if (token.raw.slice(prefix, prefix + token.text.length) === token.text)
          visit(token.tokens, token.text, start + prefix, emit)
      } else if (
        token.type === 'text' &&
        token.raw === token.text &&
        !/[\\&]/.test(token.raw)
      )
        emit(token.text, start)
    }
  }
  visit(lexMarkdown(source), source, offset)
  return { text: pieces.join(''), spans }
}

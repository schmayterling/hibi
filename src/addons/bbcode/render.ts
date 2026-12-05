import html from '@bbob/html'
import preset from '@bbob/preset-html5'
import DOMPurify from 'dompurify'

type Tags = Parameters<Parameters<typeof preset.extend>[0]>[0]
type Node = Parameters<Tags[string]>[0]

/** The value of `[tag=value]`, which BBob keeps as an attribute named by its value. */
function argument(node: Node) {
  for (const [name, value] of Object.entries(node.attrs ?? {}))
    if (name === value) return value
  return null
}
const element = (
  tag: string,
  attrs: Record<string, string>,
  content: Node['content'],
): Node => ({ tag, attrs, content: content ?? [] })
const aligned = (align: string) => (node: Node) =>
  element('div', { style: `text-align:${align}` }, node.content)
const disclosure = (name: string, content: Node['content']) =>
  element('details', {}, [
    element('summary', {}, [name]),
    ...(Array.isArray(content) ? content : [content ?? null]),
  ])

// osu! reads a size as a percentage from 30 to 200, or as one of these
// words. BBob reads other numbers as tenths of the normal size.
const sizeWords = new Map([
  ['tiny', 50],
  ['small', 85],
  ['normal', 100],
  ['large', 150],
])
function fontSize(value: unknown) {
  const size = sizeWords.get(String(value)) ?? Number(value)
  if (size >= 30 && size <= 200) return `${size / 100}em`
  return `${size / 10}em`
}

const tags = preset.extend((defaults) => {
  const list = defaults.list
  if (!list) throw new Error('BBCode lists are not available in this build.')
  // [ul] and [ol] take [li] items as they are, and [*] items as [list] does.
  // BBob's [list] would fold everything after an [li] into it.
  const listOf = (
    tag: string,
    node: Node,
    ...rest: Parameters<typeof list> extends [Node, ...infer Rest]
      ? Rest
      : never
  ) => {
    const content = Array.isArray(node.content) ? node.content : []
    // BBob's [list] starts an item at [*], or at text that starts with *.
    const starred = content.some((item) => {
      if (typeof item === 'string') return item.startsWith('*')
      return typeof item === 'object' && item?.tag === '*'
    })
    if (!starred) return element(tag, {}, node.content)
    return { ...list({ ...node, attrs: {} }, ...rest), tag }
  }
  return {
    ...defaults,
    b: (node) => element('strong', {}, node.content),
    i: (node) => element('em', {}, node.content),
    u: (node) => element('u', {}, node.content),
    s: (node) => element('s', {}, node.content),
    strike: (node) => element('s', {}, node.content),
    c: (node) => element('code', {}, node.content),
    size: (node) =>
      element(
        'span',
        { style: `font-size:${fontSize(argument(node))}` },
        node.content,
      ),
    center: aligned('center'),
    centre: aligned('center'),
    left: aligned('left'),
    right: aligned('right'),
    notice: (node) => element('div', { class: 'bbcode-notice' }, node.content),
    heading: (node) => element('h2', {}, node.content),
    spoiler: (node) =>
      element('span', { class: 'bbcode-spoiler' }, node.content),
    // osu! calls an unnamed box a spoiler box, and names a spoilerbox Spoiler.
    box: (node) =>
      disclosure(String(argument(node) ?? 'Spoiler'), node.content),
    spoilerbox: (node) => disclosure('Spoiler', node.content),
    quote: (node) => {
      const name = argument(node)
      const quoted = element('p', {}, node.content)
      if (name === null) return element('blockquote', {}, [quoted])
      return element('blockquote', {}, [
        element('cite', {}, [String(name)]),
        quoted,
      ])
    },
    email: (node, { render }) => {
      const address = argument(node) ?? render(node.content ?? [])
      return element('a', { href: `mailto:${address}` }, node.content)
    },
    ul: (node, data, options) => listOf('ul', node, data, options),
    ol: (node, data, options) => listOf('ol', node, data, options),
    li: (node) => element('li', {}, node.content),
    pre: (node) => element('pre', {}, node.content),
    table: (node) => element('table', {}, node.content),
    tr: (node) => element('tr', {}, node.content),
    th: (node) => element('th', {}, node.content),
    td: (node) => element('td', {}, node.content),
  }
})
/** Undoes the source's escaping below, which BBob escapes again in attributes. */
const unescapeSource = (value: string) =>
  value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
const classes = new Set(['bbcode-notice', 'bbcode-spoiler'])
const alignments = new Set(['left', 'center', 'right'])

export function renderBBCode(source: string) {
  if (source.length > 2 * 1024 * 1024)
    throw new Error('This document exceeds the 2 MiB preview limit.')
  const escaped = source
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  const clean = DOMPurify.sanitize(
    html(escaped, [tags()], {
      onlyAllowTags: [
        'b',
        'i',
        'u',
        's',
        'strike',
        'c',
        'url',
        'email',
        'img',
        'quote',
        'code',
        'pre',
        'list',
        'ul',
        'ol',
        'li',
        '*',
        'color',
        'size',
        'center',
        'centre',
        'left',
        'right',
        'notice',
        'heading',
        'spoiler',
        'box',
        'spoilerbox',
        'table',
        'tr',
        'th',
        'td',
      ],
      contextFreeTags: ['code'],
    }),
    {
      ALLOWED_TAGS: [
        'strong',
        'em',
        'u',
        's',
        'code',
        'a',
        'img',
        'blockquote',
        'cite',
        'p',
        'pre',
        'ul',
        'ol',
        'li',
        'span',
        'div',
        'h2',
        'details',
        'summary',
        'table',
        'tbody',
        'tr',
        'th',
        'td',
        'br',
      ],
      ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'style', 'type', 'class'],
    },
  )
  const document = new DOMParser().parseFromString(clean, 'text/html')
  for (const link of document.querySelectorAll('a[href]')) {
    let href = unescapeSource(link.getAttribute('href') ?? '')
    try {
      href = decodeURIComponent(href)
    } catch {
      /* Keep malformed escapes inert. */
    }
    if (/^(?:https?:\/\/|mailto:|#)/i.test(href))
      link.setAttribute('href', href)
    else link.removeAttribute('href')
  }
  for (const element of document.querySelectorAll('[class]'))
    if (!classes.has(element.className)) element.removeAttribute('class')
  for (const element of document.querySelectorAll<HTMLElement>('[style]')) {
    const color = element.style.color,
      size = element.style.fontSize,
      align = element.style.textAlign
    element.removeAttribute('style')
    if (/^(?:#[\da-f]{3,8}|[a-z]+|rgba?\([\d.,% ]+\))$/i.test(color))
      element.style.color = color
    if (
      /^[\d.]+em$/.test(size) &&
      parseFloat(size) >= 0.3 &&
      parseFloat(size) <= 4
    )
      element.style.fontSize = size
    if (alignments.has(align)) element.style.textAlign = align
  }
  for (const image of document.querySelectorAll('img[src]')) {
    const source = unescapeSource(image.getAttribute('src') ?? '')
    if (
      /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(source) &&
      !/^https:\/\//i.test(source)
    )
      image.removeAttribute('src')
    else image.setAttribute('src', source)
  }
  return `<div class="bbcode-content">${document.body.innerHTML}</div>`
}

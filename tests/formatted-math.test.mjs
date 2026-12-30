import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { bundledColorschemes } from '../src/shared/color-palettes.ts'
import { COLOR_TOKENS } from '../src/shared/colorschemes.ts'
import {
  after,
  before,
  electron,
  openInDocumentEditor,
  waitForAsync,
  waitForDocumentEditor,
} from './electron.mjs'
import {
  frozenSnapshot,
  overlayScrollbars,
  recordedSpacing,
} from './frozen-oracle.mjs'
import { clickMenu, pressShortcut } from './keyboard.mjs'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
// What the formatted view drew while it matched the removed rich view.
const check = frozenSnapshot('formatted-math')

const parityNote = `# Math parity

Inline $x^2 + y^2 = z^2$ in a paragraph, and $\\frac{a}{b}$ too.

$$
\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}
$$

After the block, $5 and $$10 stay text.

$$\\int_0^1 x\\,dx$$

> A quote with $q$ and
> $$
> \\sqrt{2}
> $$

- item with $m$
- another $\\beta$

## Heading $h_1$

Broken $\\frac{1$ formula.
`

const editNote = 'Text $a+b$ end.\n\n$$\nc^2\n$$\n\nlast line\n'

let app, folder, page

const palette = (id) => {
  const scheme = bundledColorschemes.find((entry) => entry.id === id)
  return {
    id,
    appearance: scheme.appearance,
    css: `:root { color-scheme: ${scheme.appearance}; ${COLOR_TOKENS.map((key) => `--${key}: ${scheme.colors[key]};`).join(' ')} }`,
  }
}
const applyPalette = (scheme) =>
  page.evaluate(({ id, appearance, css }) => {
    let style = document.querySelector('style[data-test-palette]')
    if (!style) {
      style = document.createElement('style')
      style.dataset.testPalette = ''
      document.head.append(style)
    }
    style.textContent = css
    document.documentElement.dataset.colorscheme = id
    document.documentElement.dataset.appearance = appearance
    // Colors are read once transitions to the new palette end.
    return Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((animation) => animation.finished.catch(() => {})),
    )
  }, palette(scheme))

/** Open a note with the File menu's shortcut. */
async function open(name) {
  await app.evaluate(
    ({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      })
    },
    join(folder, 'notes', name),
  )
  const revision = (await page.evaluate(() => window.hibi.getDocument()))
    .revision
  await openInDocumentEditor(app, page, async () => {
    await pressShortcut(app, `${mod}+o`)
    await waitForAsync(
      page,
      async ({ name, revision }) => {
        const current = await window.hibi.getDocument()
        return current.name === name && current.revision > revision
      },
      { name, revision },
    )
  })
}

/** Reload the window with the marker setting. */
async function markers(shown) {
  await page.evaluate(
    (shown) => localStorage.setItem('markdown-markers', String(shown)),
    shown,
  )
  await page.reload()
  await waitForDocumentEditor(app, page)
}

const documentText = () =>
  page.evaluate(async () => (await window.hibi.getDocument()).markdown)

before(
  async () => {
    folder = await mkdtemp(join(tmpdir(), 'hibi-formatted-math-'))
    await mkdir(join(folder, 'notes'))
    await mkdir(join(folder, 'profile'))
    await writeFile(
      join(folder, 'profile', 'addons.json'),
      JSON.stringify({ math: true }),
    )
    await writeFile(join(folder, 'notes', 'parity.md'), parityNote)
    let many = '# Formulas\n\n'
    for (let index = 0; index < 400; index++) {
      for (let line = 0; line < 4; line++)
        many += `Line ${index}.${line} has $\\frac{a+${index}}{c+d}+\\sqrt{x^2+y^2}$ inline.\n\n`
      many += `$$\n\\sum_{i=1}^{${index}} \\frac{i^2}{\\sqrt{i+1}}\n$$\n\n`
    }
    await writeFile(join(folder, 'notes', 'many.md'), many)
    app = await electron.launch({
      args: [
        resolve('.'),
        '--force-device-scale-factor=1',
        `--user-data-dir=${join(folder, 'profile')}`,
      ],
    })
    // Closing with edited notes answers the unsaved-changes prompt.
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 })
    })
    page = await app.firstWindow()
    page.setDefaultTimeout(30000)
    await waitForDocumentEditor(app, page)
  },
  { timeout: 90000 },
)

after(
  async () => {
    await app?.close()
    if (folder) await rm(folder, { recursive: true, force: true })
  },
  { timeout: 30000 },
)

/**
 * Formula boxes, and what the pane draws in place of its pixels: each line's
 * and inline element's tag, classes and computed paint, and its box in the
 * pane, with each formula one element.
 */
async function capture() {
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  return page.evaluate(() => {
    const pane = document.querySelector('.rich-pane')
    const origin = pane.getBoundingClientRect()
    const round = (value) => Math.round(value * 10) / 10
    const keys = [
      'color',
      'backgroundColor',
      'fontSize',
      'fontWeight',
      'fontStyle',
      'verticalAlign',
      'textDecorationLine',
      'opacity',
    ]
    const drawn = [
      ...pane.querySelectorAll('.cm-content > *, .cm-content > * *'),
    ].filter((element) => !element.parentElement.closest('.katex'))
    return {
      boxes: [...pane.querySelectorAll('.katex')].map((katex) => {
        const box = katex.getBoundingClientRect()
        return {
          left: Math.round(box.left - origin.left),
          top: Math.round(box.top - origin.top),
          width: Math.round(box.width),
          height: Math.round(box.height),
        }
      }),
      drawn: drawn.map((element) => {
        const style = getComputedStyle(element)
        return {
          element: [
            element.tagName.toLowerCase(),
            ...[...element.classList]
              .filter((name) => !/^cm-(active|focused)/.test(name))
              .sort(),
          ].join('.'),
          ...Object.fromEntries(keys.map((key) => [key, style[key]])),
        }
      }),
      lines: drawn.map((element) => {
        const box = element.getBoundingClientRect()
        return {
          left: round(box.left - origin.left),
          top: round(box.top - origin.top),
          width: round(box.width),
          height: round(box.height),
        }
      }),
    }
  })
}

test('formulas keep the rich view’s recorded boxes and drawing, in light and dark', {
  timeout: 120000,
}, async (t) => {
  await overlayScrollbars(t, page)
  await recordedSpacing(t, page)
  await open('parity.md')
  await page
    .locator('.rich-pane .hibi-lp-h1', { hasText: 'Math parity' })
    .waitFor()
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.rich-pane .hibi-formatted .katex').length ===
      9,
  )
  await page.locator('.hibi-formatted .katex-error').waitFor({
    state: 'attached',
  })
  // The markup the math addon's styles and error display target.
  assert.deepEqual(
    await page.evaluate(() => ({
      inline: document.querySelectorAll(
        '.hibi-formatted span.hibi-lp-math[data-type="inline-math"][data-latex] > .katex',
      ).length,
      block: document.querySelectorAll(
        '.hibi-formatted div.hibi-lp-math[data-type="block-math"][data-latex] > .block-math-inner > .katex-display > .katex',
      ).length,
      error: document.querySelector('.hibi-formatted .katex-error')
        ?.textContent,
      literal: [...document.querySelectorAll('.hibi-formatted .cm-line')].some(
        (line) => line.textContent.includes('$5 and $$10 stay text'),
      ),
    })),
    { inline: 6, block: 3, error: '\\frac{1', literal: true },
  )
  for (const scheme of ['hibi-light', 'hibi-dark']) {
    await applyPalette(scheme)
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => done())),
    )
    const formatted = await capture()
    check(`parity ${scheme} formulas`, formatted.boxes, {
      tolerance: 1,
    })
    check(`parity ${scheme} drawn`, formatted.drawn)
    check(`parity ${scheme} boxes`, formatted.lines, {
      tolerance: 1,
    })
  }
})

test('the caret reveals formula source, typing edits it and undo restores it', {
  timeout: 90000,
}, async () => {
  await writeFile(join(folder, 'notes', 'edit.md'), editNote)
  await open('edit.md')
  await page.locator('.rich-pane .cm-line', { hasText: 'last line' }).waitFor()
  // Hidden windows have no focus; markers under the caret need a focused editor.
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.locator('.rich-pane [data-type="inline-math"] .katex').waitFor()
  // Clicking a formula places the caret beside its source, which shows.
  await page.locator('.rich-pane [data-type="inline-math"]').click()
  await page
    .locator('.rich-pane .hibi-lp-math-source', { hasText: 'a+b' })
    .waitFor()
  assert.equal(
    await page.locator('.rich-pane [data-type="inline-math"]').count(),
    0,
  )
  assert.deepEqual(
    await page.evaluate(() =>
      [...document.querySelectorAll('.rich-pane .hibi-lp-marker')].map(
        (marker) => marker.textContent,
      ),
    ),
    ['$', '$'],
  )
  // Typing inside the revealed source edits the formula's text.
  await page.locator('.rich-pane .hibi-lp-math-source').click()
  await page.keyboard.press('End')
  await page.locator('.rich-pane .cm-line', { hasText: 'Text' }).click()
  await page.keyboard.press('Home')
  for (let step = 0; step < 6; step++) await page.keyboard.press('ArrowRight')
  await page.keyboard.type('x')
  await waitForAsync(page, async () =>
    (await window.hibi.getDocument()).markdown.startsWith('Text $xa+b$ end.'),
  )
  await pressShortcut(app, `${mod}+z`)
  await waitForAsync(page, async () =>
    (await window.hibi.getDocument()).markdown.startsWith('Text $a+b$ end.'),
  )
  // Leaving renders the formula again.
  await page.locator('.rich-pane .cm-line', { hasText: 'last line' }).click()
  await page.locator('.rich-pane [data-type="inline-math"] .katex').waitFor()
  // A press on a display block selects it whole, as the rich editor's node
  // selection, without showing its source (open-001, triple-001).
  await page.locator('.rich-pane [data-type="block-math"]').click()
  assert.equal(await page.locator('.rich-pane .hibi-lp-math-source').count(), 0)
  // A caret in it shows its lines with the formula still rendered below them.
  await page.evaluate(() => {
    const view = document.querySelector('.rich-pane .cm-content').cmTile.root
      .view
    view.dispatch({
      selection: { anchor: view.state.doc.toString().indexOf('c^2') },
    })
    view.focus()
  })
  await page
    .locator('.rich-pane .hibi-lp-math-source', { hasText: 'c^2' })
    .waitFor()
  assert.equal(
    await page.locator('.rich-pane [data-type="block-math"] .katex').count(),
    1,
  )
  assert.ok((await documentText()).includes('$$\nc^2\n$$'))
})

test('insert math writes one source edit in the formatted view', {
  timeout: 90000,
}, async () => {
  await page.locator('.rich-pane .cm-line', { hasText: 'last line' }).click()
  await page.keyboard.press('End')
  await clickMenu(app, 'Command palette')
  const commands = page.getByRole('dialog', { name: 'Command palette' })
  await commands
    .getByRole('combobox', { name: /search commands/i })
    .fill('Insert inline math')
  await commands
    .getByRole('option', { name: /Insert inline math/i })
    .press('Enter')
  const prompt = page.getByRole('dialog', { name: 'Math' })
  await prompt.getByRole('textbox', { name: 'LaTeX' }).fill('e=mc^2')
  await prompt.getByRole('button', { name: 'Apply' }).click()
  await waitForAsync(page, async () =>
    (await window.hibi.getDocument()).markdown.includes('last line$e=mc^2$'),
  )
  // The caret after it keeps its source showing.
  await page
    .locator('.rich-pane .hibi-lp-math-source', { hasText: 'e=mc^2' })
    .waitFor()
  // One undo step removes the insertion.
  await pressShortcut(app, `${mod}+z`)
  await waitForAsync(
    page,
    async (note) => (await window.hibi.getDocument()).markdown === note,
    editNote,
  )
})

test('inserted display math stays in the quote or list item around the caret', {
  timeout: 120000,
}, async () => {
  // The second note's caret line is a lazy continuation: no marker, still in the quote.
  for (const [name, note, caret, expected, line] of [
    [
      'quote.md',
      '> before after\n\nlast\n',
      '> before',
      '> before\n>\n> $$\n> x^2\n> $$\n>\n>  after\n\nlast\n',
      '.hibi-lp-quote',
    ],
    [
      'lazy.md',
      '> intro\nbefore after\n\nlast\n',
      '> intro\nbefore',
      '> intro\nbefore\n>\n> $$\n> x^2\n> $$\n>\n>  after\n\nlast\n',
      '.hibi-lp-quote',
    ],
    [
      'lazy-list.md',
      '- intro\nbefore after\n\nlast\n',
      '- intro\nbefore',
      '- intro\nbefore\n\n  $$\n  x^2\n  $$\n\n   after\n\nlast\n',
      '.hibi-lp-nested',
    ],
  ]) {
    await writeFile(join(folder, 'notes', name), note)
    await open(name)
    await page.locator('.rich-pane .cm-line', { hasText: 'last' }).click()
    await page.evaluate((anchor) => {
      const view = document.querySelector('.rich-pane .cm-content').cmTile.root
        .view
      view.dispatch({ selection: { anchor } })
    }, caret.length)
    await clickMenu(app, 'Command palette')
    const commands = page.getByRole('dialog', { name: 'Command palette' })
    await commands
      .getByRole('combobox', { name: /search commands/i })
      .fill('Insert block math')
    await commands
      .getByRole('option', { name: /Insert block math/i })
      .press('Enter')
    const prompt = page.getByRole('dialog', { name: 'Math' })
    await prompt.getByRole('textbox', { name: 'LaTeX' }).fill('x^2')
    await prompt.getByRole('button', { name: 'Apply' }).click()
    // The formula and the rest of the line keep their container.
    await waitForAsync(
      page,
      async (expected) =>
        (await window.hibi.getDocument()).markdown === expected,
      expected,
    )
    await page
      .locator(`.rich-pane .cm-line${line} [data-type="block-math"] .katex`)
      .waitFor()
    await pressShortcut(app, `${mod}+z`)
    await waitForAsync(
      page,
      async (expected) =>
        (await window.hibi.getDocument()).markdown === expected,
      note,
    )
  }
})

test('a one-line display formula or image in a quote keeps one quote indent and bar', {
  timeout: 90000,
}, async () => {
  // A drawing that replaces 20 or more characters splits the view's visible
  // ranges inside its line, which still sits in one quote, not two. The
  // formula is display math inside the quote's paragraph, as Obsidian reads
  // it, so the quote draws as one line.
  await writeFile(
    join(folder, 'notes', 'quoted.md'),
    '> Under Shape 1, so\n> $$\\hat\\alpha = \\frac{2y_1+y_2}{2n}$$\n> ![a long alt text for this image](u.png) tail\n\nlast\n',
  )
  await open('quoted.md')
  await page.locator('.rich-pane .cm-line', { hasText: 'last' }).click()
  await page.locator('.rich-pane [data-type="block-math"] .katex').waitFor()
  await page.locator('.rich-pane .cm-line', { hasText: 'tail' }).waitFor()
  assert.deepEqual(
    await page.evaluate(() =>
      [...document.querySelectorAll('.rich-pane .cm-line.hibi-lp-quote')].map(
        (line) => [
          line.style.getPropertyValue('--hibi-indent'),
          line.style.getPropertyValue('--hibi-paint').split('linear-gradient')
            .length - 1,
        ],
      ),
    ),
    [['calc(21px)', 1]],
  )
  // The tops of the numerator's glyphs reach past the formula's box, inside
  // the clip that lets a wide formula scroll sideways.
  const formula = page.locator('.rich-pane [data-type="block-math"]')
  await formula.locator('.katex').waitFor()
  for (const { id } of bundledColorschemes) {
    await applyPalette(id)
    const clipped = await formula.screenshot()
    const unclip = await page.addStyleTag({
      content: '.katex-display { overflow: visible !important }',
    })
    const whole = await formula.screenshot()
    await unclip.evaluate((style) => style.remove())
    // Glyph pixels, not the quote paint's dithering.
    const cut = await app.evaluate(
      ({ nativeImage }, images) => {
        const [a, b] = images.map((image) =>
          nativeImage.createFromBuffer(Buffer.from(image, 'base64')).toBitmap(),
        )
        let changed = 0
        for (let i = 0; i < a.length; i += 4)
          if ([0, 1, 2].some((c) => Math.abs(a[i + c] - b[i + c]) > 32))
            changed++
        return a.length === b.length ? changed : -1
      },
      [clipped, whole].map((image) => image.toString('base64')),
    )
    assert.equal(cut, 0, `${id}: no glyph ink is clipped`)
  }
  await applyPalette('hibi-light')
})

test('display math inside a heading line draws as display math, in the note and its outline', {
  timeout: 90000,
}, async () => {
  // Obsidian draws `$$…$$` inside a line as display math there; the rich
  // editor keeps it as text (math-001).
  const latex = 'f(x,y)\\in C^{k+1}'
  await writeFile(
    join(folder, 'notes', 'heading-display.md'),
    `# If $$ ${latex} $$ at each point\n\nlast\n`,
  )
  await open('heading-display.md')
  await page.locator('.rich-pane .cm-line', { hasText: 'last' }).click()
  const formula = page.locator(
    '.rich-pane .hibi-lp-h1 [data-type="block-math"] .katex-display',
  )
  await formula.waitFor()
  assert.equal(
    await formula.evaluate((element) =>
      element.closest('[data-latex]').getAttribute('data-latex'),
    ),
    latex,
  )
  await page.getByRole('button', { name: /^toggle right sidebar$/i }).click()
  await page.getByRole('button', { name: /^right sidebar views$/i }).click()
  await page
    .getByRole('menuitem', { name: 'On this page', exact: true })
    .click()
  const row = page.locator(
    '.outline-sidebar[data-side="right"][data-open="true"] [role="treeitem"]',
  )
  await row.locator('.outline-math .katex').waitFor()
  assert.equal(
    await row.getAttribute('data-tooltip'),
    `If ${latex} at each point`,
  )
  await page.getByRole('button', { name: /^toggle right sidebar$/i }).click()
})

test('display math across lines, blank or holding dollars draws as display math, as in Obsidian', {
  timeout: 90000,
}, async () => {
  // Obsidian 1.13.7 closes `$$` inside a paragraph at the next `$$` outside
  // a backslash pair, also on a later line, and draws what is between, blank
  // or with dollar signs, as display math.
  const note =
    'Across $$x\n+y$$ lines\n\nBlank $$ $$ body\n\nDollar $$x\\text{ and $y$}$$ inside\n\n> Quoted $$a\n> +b$$ formula\n\nlast\n'
  await writeFile(join(folder, 'notes', 'display-gaps.md'), note)
  await open('display-gaps.md')
  await page.locator('.rich-pane .cm-line', { hasText: 'last' }).click()
  const formulas = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.rich-pane [data-type="block-math"]')].map(
        (formula) => ({
          latex: formula.dataset.latex.replace(/\s+/g, ' '),
          drawn: !!formula.querySelector('.katex'),
        }),
      ),
    )
  await page
    .waitForFunction(
      () =>
        document.querySelectorAll('.rich-pane [data-type="block-math"] .katex')
          .length === 4,
    )
    .catch(async (cause) => {
      throw new Error(JSON.stringify(await formulas()), { cause })
    })
  // The quote's marker on the later line is no part of its formula.
  assert.deepEqual(
    (await formulas()).map(({ latex }) => latex),
    ['x +y', '', 'x\\text{ and $y$}', 'a +b'],
  )
  // Each formula takes the text of its lines, delimiters included.
  assert.deepEqual(
    await page.evaluate(() =>
      [...document.querySelectorAll('.rich-pane .cm-line')]
        .map((line) => line.textContent)
        .filter((text) => text.includes('$$')),
    ),
    [],
  )
  // A caret in the formula across lines shows its source on both of them.
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.evaluate(() => {
    const view = document.querySelector('.rich-pane .cm-content').cmTile.root
      .view
    view.dispatch({
      selection: { anchor: view.state.doc.toString().indexOf('+y') },
    })
    view.focus()
  })
  await page
    .locator('.rich-pane .hibi-lp-math-source', { hasText: '+y' })
    .waitFor()
  assert.equal(
    await page.locator('.rich-pane [data-type="block-math"]').count(),
    3,
  )
  assert.equal(await documentText(), note)
})

test('display blocks read to their closing line and end with their list item, as in Obsidian', {
  timeout: 90000,
}, async () => {
  // Obsidian 1.13.7 reads block math like a fence: an unclosed block is still
  // a formula, and a list item keeps an under-indented line, so the closing
  // line there opens nothing and the next item stays a list item.
  await writeFile(
    join(folder, 'notes', 'fence-blocks.md'),
    '1. Compute:\n   $$\n   a^2\n$$\n2. Next step\n\n- Unclosed:\n  $$\n  b^2\n\nAfter the list\n\n$$\nc^2 +\ne^2$$\n\nlast\n',
  )
  await open('fence-blocks.md')
  await page.locator('.rich-pane .cm-line', { hasText: 'last' }).click()
  const formulas = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.rich-pane [data-type="block-math"]')].map(
        (formula) => formula.dataset.latex.replace(/\s+/g, ' '),
      ),
    )
  await page
    .waitForFunction(
      () =>
        document.querySelectorAll('.rich-pane [data-type="block-math"] .katex')
          .length === 3,
    )
    .catch(async (cause) => {
      throw new Error(JSON.stringify(await formulas()), { cause })
    })
  assert.deepEqual(await formulas(), ['a^2', 'b^2', 'c^2 + e^2'])
  assert.deepEqual(
    await page.evaluate(() =>
      [...document.querySelectorAll('.rich-pane .cm-line')]
        .filter((line) => !line.querySelector('[data-type="block-math"]'))
        .map((line) => line.textContent.trim())
        .filter(Boolean),
    ),
    ['Compute:', 'Next step', 'Unclosed:', 'After the list', 'last'],
  )
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.evaluate(() => {
    const view = document.querySelector('.rich-pane .cm-content').cmTile.root
      .view
    view.dispatch({
      selection: { anchor: view.state.doc.toString().indexOf('b^2') },
    })
    view.focus()
  })
  await page
    .locator('.rich-pane .hibi-lp-math-source', { hasText: 'b^2' })
    .waitFor()
  assert.equal(
    await page
      .locator('.rich-pane [data-type="block-math"][data-latex="b^2"]')
      .count(),
    0,
    'an unclosed formula shows its source while edited, without rendering it per key',
  )
  await markers(false)
  const source = 'Intro\n\n$$\nfirst words\n\n# second\n\nlast🙂\n'
  await writeFile(join(folder, 'notes', 'unclosed-edit.md'), source)
  await open('unclosed-edit.md')
  await page.waitForFunction(
    (source) =>
      document
        .querySelector('.rich-pane .cm-content')
        ?.cmTile?.root?.view?.state.doc.toString() === source,
    source,
  )
  await page.locator('.rich-pane [data-type="block-math"]').waitFor()
  await waitForDocumentEditor(app, page)
  const start = source.indexOf('$$'),
    end = source.length - 1
  for (const [key, from, to, expected] of [
    ['Backspace', end, end, source.slice(0, end - 2) + source.slice(end)],
    ['Delete', start, start, source.slice(0, start) + source.slice(start + 1)],
    [
      'Backspace',
      start - 2,
      start + 3,
      source.slice(0, start - 2) + source.slice(start + 3),
    ],
    ['Cut', end, end, source.slice(0, source.lastIndexOf('\n', end - 1) + 1)],
  ]) {
    // Hidden source has no text caret target: place exact source positions,
    // then exercise the real key or native clipboard command.
    await page.evaluate(
      ({ from, to }) => {
        const view = document.querySelector('.rich-pane .cm-content').cmTile
          .root.view
        view.dispatch({ selection: { anchor: from, head: to } })
        view.focus()
      },
      { from, to },
    )
    if (key === 'Cut')
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.cut(),
      )
    else await page.keyboard.press(key)
    await waitForAsync(
      page,
      async (before) => (await window.hibi.getDocument()).markdown !== before,
      source,
    )
    assert.equal(await documentText(), expected, key)
    await pressShortcut(app, `${mod}+z`)
    await waitForAsync(
      page,
      async (before) => (await window.hibi.getDocument()).markdown === before,
      source,
    )
  }
  await markers(true)
})

test('with markers hidden, clicking a formula opens its prompt and replaces the formula', {
  timeout: 90000,
}, async () => {
  await markers(false)
  await open('edit.md')
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  // The reload shows the previous test's note, and its formulas, until this one opens.
  await page
    .locator('.rich-pane [data-type="block-math"][data-latex="c^2"] .katex')
    .waitFor()
  await page.locator('.rich-pane [data-type="block-math"]').click()
  const prompt = page.getByRole('dialog', { name: 'Math' })
  const field = prompt.getByRole('textbox', { name: 'LaTeX' })
  assert.equal(await field.inputValue(), 'c^2')
  await field.fill('d^3')
  await prompt.getByRole('button', { name: 'Apply' }).click()
  await waitForAsync(page, async () =>
    (await window.hibi.getDocument()).markdown.includes('$$\nd^3\n$$'),
  )
  // The source stays hidden; the new formula renders in place.
  await page
    .locator('.rich-pane [data-type="block-math"][data-latex="d^3"] .katex')
    .waitFor()
  assert.equal(await page.locator('.rich-pane .hibi-lp-math-source').count(), 0)
  await pressShortcut(app, `${mod}+z`)
  await waitForAsync(page, async () =>
    (await window.hibi.getDocument()).markdown.includes('$$\nc^2\n$$'),
  )
  // Keyboard: an arrow key toward a formula focuses its edit control, and
  // Enter opens the prompt; the source never shows.
  const control = page.locator(
    '.rich-pane [data-type="inline-math"] button[aria-label="Edit equation"]',
  )
  await page.locator('.rich-pane .cm-line', { hasText: 'last line' }).click()
  await page.evaluate(() => {
    const view = document.querySelector('.rich-pane .cm-content').cmTile.root
      .view
    view.dispatch({ selection: { anchor: 'Text '.length } })
  })
  await page.keyboard.press('ArrowRight')
  await waitForAsync(
    page,
    () =>
      document.activeElement?.getAttribute('aria-label') === 'Edit equation',
  )
  // Arrows leave it again, on the side they point to.
  await page.keyboard.press('ArrowRight')
  assert.deepEqual(
    await page.evaluate(() => {
      const view = document.querySelector('.rich-pane .cm-content').cmTile.root
        .view
      return { focused: view.hasFocus, head: view.state.selection.main.head }
    }),
    { focused: true, head: 'Text $a+b$'.length },
  )
  await page.keyboard.press('ArrowLeft')
  await waitForAsync(
    page,
    () =>
      document.activeElement?.getAttribute('aria-label') === 'Edit equation',
  )
  await page.keyboard.press('Enter')
  assert.equal(await field.inputValue(), 'a+b')
  await field.fill('a-b')
  await page
    .getByRole('dialog', { name: 'Math' })
    .getByRole('button', { name: 'Apply' })
    .click()
  await waitForAsync(page, async () =>
    (await window.hibi.getDocument()).markdown.startsWith('Text $a-b$ end.'),
  )
  await control.waitFor()
  assert.equal(await page.locator('.rich-pane .hibi-lp-math-source').count(), 0)
  await pressShortcut(app, `${mod}+z`)
  await waitForAsync(page, async () =>
    (await window.hibi.getDocument()).markdown.startsWith('Text $a+b$ end.'),
  )
  await markers(true)
})

test('applying an unchanged prompt keeps a formula across quote lines as written', {
  timeout: 90000,
}, async () => {
  // The prompt shows the formula without the quote markers of its later
  // lines, so writing it back would leave those lines outside the quote.
  const note =
    '> Quoted $$a\n> +b$$ formula\n\n> $$\n> c\n> +d\n> $$\n\nlast line\n'
  await writeFile(join(folder, 'notes', 'quoted-prompt.md'), note)
  await markers(false)
  await open('quoted-prompt.md')
  const formulas = page.locator('.rich-pane [data-type="block-math"]')
  await page.locator('.rich-pane .cm-line', { hasText: 'Quoted' }).waitFor()
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.rich-pane [data-type="block-math"] .katex')
        .length === 2,
  )
  const prompt = page.getByRole('dialog', { name: 'Math' })
  for (const index of [0, 1]) {
    await formulas.nth(index).click()
    await prompt.getByRole('textbox', { name: 'LaTeX' }).waitFor()
    await prompt.getByRole('button', { name: 'Apply' }).click()
    await prompt.waitFor({ state: 'hidden' })
    assert.equal(await documentText(), note)
  }
  await markers(true)
})

test('2,000 formulas: only formulas near the viewport render and typing renders none', {
  timeout: 120000,
}, async () => {
  await page.evaluate(() => {
    window.mathRenders = 0
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node.nodeType === 1)
            window.mathRenders += node.matches('.katex')
              ? 1
              : node.querySelectorAll('.katex').length
    }).observe(document.body, { childList: true, subtree: true })
  })
  await open('many.md')
  await page
    .locator('.rich-pane .hibi-lp-h1', { hasText: 'Formulas' })
    .waitFor()
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.rich-pane .hibi-formatted .katex').length >
      10,
  )
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((done) =>
          requestIdleCallback(() => requestAnimationFrame(() => done()), {
            timeout: 2000,
          }),
        ),
    )
  await settle()
  const opened = await page.evaluate(() => ({
    rendered: document.querySelectorAll('.rich-pane .hibi-formatted .katex')
      .length,
    renders: window.mathRenders,
  }))
  // The rich view renders all 2,000; the formatted view only those it shows.
  assert.ok(opened.rendered < 200, JSON.stringify(opened))
  assert.ok(opened.renders < 200, JSON.stringify(opened))
  // Typing beside formulas renders none of them again.
  await page.locator('.rich-pane .cm-line', { hasText: 'Line 0.1 has' }).click()
  await page.keyboard.press('End')
  await page.evaluate(() => {
    window.mathRenders = 0
  })
  for (const key of 'typed') await page.keyboard.type(key)
  await waitForAsync(page, async () =>
    (await window.hibi.getDocument()).markdown.includes('inline.typed'),
  )
  await settle()
  assert.equal(await page.evaluate(() => window.mathRenders), 0)
  // Far down the note, the formulas there render when they come into view.
  await page.evaluate(() => {
    window.mathRenders = 0
    const view = document.querySelector('.rich-pane .cm-content').cmTile.root
      .view
    view.dispatch({
      selection: { anchor: view.state.doc.length },
      scrollIntoView: true,
    })
  })
  await page
    .locator('.rich-pane [data-type="block-math"][data-latex*="399"] .katex')
    .waitFor()
  await settle()
  const scrolled = await page.evaluate(() => ({
    rendered: document.querySelectorAll('.rich-pane .hibi-formatted .katex')
      .length,
    renders: window.mathRenders,
  }))
  console.log(JSON.stringify({ opened, scrolled }))
  assert.ok(scrolled.rendered < 200, JSON.stringify(scrolled))
  assert.ok(scrolled.renders < 200, JSON.stringify(scrolled))
})

test('wide inline and display equations scroll to both ends without widening the note', {
  timeout: 90000,
}, async () => {
  const wide = 'abcdef'.repeat(24)
  const source = `Start\n\n$${wide}$\n\n$$\n${wide}\n$$\n\nEnd\n`
  await writeFile(join(folder, 'notes', 'overflow.md'), source)
  await markers(false)
  await open('overflow.md')
  await page.waitForFunction(
    (wide) =>
      document.querySelectorAll(`.rich-pane [data-latex="${wide}"] .katex`)
        .length === 2,
    wide,
  )
  const layout = await page.evaluate(async () => {
    await document.fonts.ready
    // Let the resize observer deliver the final formula widths before hit testing.
    await new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done)),
    )
    const pane = document.querySelector('.rich-pane')
    const equations = [...pane.querySelectorAll('.hibi-lp-math')].map(
      (formula) => {
        const base = formula.querySelector('.katex-base')
        const box = formula.getBoundingClientRect()
        const hit = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        )
        const start = base.getBoundingClientRect().left >= box.left - 1
        const scroll = [...formula.querySelectorAll('*')].find(
          (node) =>
            node.scrollWidth > node.clientWidth &&
            getComputedStyle(node).overflowX === 'auto',
        )
        if (!scroll) return null
        scroll.scrollLeft = scroll.scrollWidth
        const end = base.getBoundingClientRect().right <= box.right + 1
        return { start, end, reachable: scroll.contains(hit) }
      },
    )
    return { fits: pane.scrollWidth === pane.clientWidth, equations }
  })
  const visible = { start: true, end: true, reachable: true }
  assert.deepEqual(layout, { fits: true, equations: [visible, visible] })
  assert.equal(await documentText(), source)
})

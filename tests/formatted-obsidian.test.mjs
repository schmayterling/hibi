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
  frozenOracle,
  frozenSnapshot,
  overlayScrollbars,
  recordedSpacing,
} from './frozen-oracle.mjs'
import { pressShortcut } from './keyboard.mjs'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
// What the formatted view drew while it matched the removed rich view, and
// the rich view's own styles for its wikilinks, highlights and embeds.
const check = frozenSnapshot('formatted-obsidian')
const richStyles = frozenOracle('formatted-obsidian-rich')
const parityNote = `# Wiki parity

See [[Other]] and [[Other|the other note]] here.

A ==highlighted phrase== in text, and [[ Other | spaced ]].

![[pic.png|120]]

Embedded note: ![[Other]]

Entities: [[Other|&amp; more]] and ==&lt;tag&gt;==.

- item with [[Other#Part|part]] and ==mark==

> quote with [[Other]]
`
// A 1×1 PNG; the embed's label sizes it.
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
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
  await waitForAsync(
    page,
    async (expected) => (await window.hibi.getDocument()).name === expected,
    name,
  )
  await waitForDocumentEditor(app, page)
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

const settle = () =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestIdleCallback(() => requestAnimationFrame(() => done()), {
          timeout: 2000,
        }),
      ),
  )

before(
  async () => {
    folder = await mkdtemp(join(tmpdir(), 'hibi-formatted-obsidian-'))
    await mkdir(join(folder, 'notes'))
    await mkdir(join(folder, 'profile'))
    await writeFile(join(folder, 'notes', 'parity.md'), parityNote)
    await writeFile(join(folder, 'notes', 'pic.png'), pixel)
    await writeFile(
      join(folder, 'notes', 'Other.md'),
      '# Other\n\nThe other note.\n',
    )
    let many = '# Wikilinks\n\n'
    // Under the size that opens in the source editor first.
    for (let index = 0; index < 4000; index++) {
      many += `L${index} [[N${index}]] [[O|a]] [[P]] [[Q]] [[R]] ==m${index}==\n\n`
      if (index % 10 === 0) many += `![[E${index}]]\n\n`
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

/** Computed styles of the obsidian elements. */
async function capture(selectors) {
  const styles = await page.evaluate((selectors) => {
    const read = (element, keys) => {
      const style = getComputedStyle(element)
      return Object.fromEntries(keys.map((key) => [key, style[key]]))
    }
    const all = (selector) => [...document.querySelectorAll(selector)]
    return {
      links: all(selectors.link).map((element) =>
        read(element, [
          'color',
          'textDecorationLine',
          'fontWeight',
          'fontSize',
        ]),
      ),
      highlights: all(selectors.highlight).map((element) =>
        read(element, ['color', 'backgroundColor', 'fontSize']),
      ),
      images: all('.rich-pane .obsidian-embed img').map((image) => ({
        width: image.getBoundingClientRect().width,
        height: image.getBoundingClientRect().height,
        loaded: image.complete && image.naturalWidth > 0,
      })),
      embedLinks: all('.rich-pane .obsidian-embed a').map((element) =>
        read(element, ['color', 'textDecorationLine']),
      ),
    }
  }, selectors)
  return { styles }
}

/**
 * What a pane draws in place of its pixels: each line's and inline
 * element's tag, classes and paint, and its box in the pane. Colors are per
 * color scheme; the rest is the same in both.
 */
const drawing = () =>
  page.evaluate(() => {
    const pane = [...document.querySelectorAll('.rich-pane')].find((root) =>
      root.querySelector('.hibi-lp-h1')?.textContent.includes('Wiki parity'),
    )
    const origin = pane.getBoundingClientRect()
    const round = (value) => Math.round(value * 10) / 10
    const sides = ['Top', 'Right', 'Bottom', 'Left']
    const corners = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft']
    const result = { drawn: [], paint: [], boxes: [] }
    for (const element of pane.querySelectorAll(
      '.cm-content > *, .cm-content > * *',
    )) {
      const style = getComputedStyle(element)
      const before = getComputedStyle(element, '::before')
      const edges = sides.filter(
        (side) => style[`border${side}Style`] !== 'none',
      )
      const radius = corners.map((corner) => style[`border${corner}Radius`])
      const listed = style.display === 'list-item'
      const painted = !['none', 'normal'].includes(before.content)
      result.drawn.push({
        element: [
          element.tagName.toLowerCase(),
          ...[...element.classList]
            .filter((name) => !/^cm-(active|focused)/.test(name))
            .sort(),
        ].join('.'),
        display: style.display,
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        fontStyle: style.fontStyle,
        verticalAlign: style.verticalAlign,
        textDecorationLine: style.textDecorationLine,
        opacity: style.opacity,
        ...(listed && { listStyleType: style.listStyleType }),
        ...(edges.length && {
          borders: edges.map(
            (side) =>
              `${side} ${style[`border${side}Width`]} ${style[`border${side}Style`]}`,
          ),
        }),
        ...(radius.some((value) => value !== '0px') && {
          radius: radius.join(' '),
        }),
        ...(painted && {
          before: [
            before.content,
            before.top,
            before.right,
            before.bottom,
            before.left,
          ].join(' '),
        }),
      })
      result.paint.push({
        color: style.color,
        backgroundColor: style.backgroundColor,
        ...(style.backgroundImage !== 'none' && {
          backgroundImage: style.backgroundImage,
        }),
        ...(edges.length && {
          borders: edges.map((side) => style[`border${side}Color`]),
        }),
        ...(style.textDecorationLine !== 'none' && {
          decoration: style.textDecorationColor,
        }),
        ...(listed && {
          marker: getComputedStyle(element, '::marker').color,
        }),
        ...(painted && {
          before: `${before.backgroundColor} ${before.backgroundImage}`,
        }),
      })
      const box = element.getBoundingClientRect()
      result.boxes.push([
        round(box.left - origin.left),
        round(box.top - origin.top),
        round(box.width),
        round(box.height),
      ])
    }
    return result
  })

test('wikilinks, embeds and highlights keep the rich view’s styles and their recorded drawing in light and dark', {
  timeout: 120000,
}, async (t) => {
  await overlayScrollbars(t, page)
  await recordedSpacing(t, page)
  await open('parity.md')
  await page
    .locator('.rich-pane .hibi-lp-h1', { hasText: 'Wiki parity' })
    .waitFor()
  await page.waitForFunction(() => {
    const image = document.querySelector(
      '.rich-pane .hibi-formatted .obsidian-embed img',
    )
    return image?.complete && image.naturalWidth > 0
  })
  const selectors = {
    link: '.rich-pane .hibi-lp-link[data-wiki-link]',
    // Text only: decoded entities beside it are separate widgets.
    highlight: '.rich-pane .hibi-lp-highlight:not(.hibi-lp-entity)',
  }
  for (const scheme of ['hibi-light', 'hibi-dark']) {
    await applyPalette(scheme)
    await settle()
    const formatted = await capture(selectors)
    assert.deepEqual(formatted.styles, richStyles({ scheme }), scheme)
    const drawn = await drawing()
    check('drawn', drawn.drawn)
    check(`${scheme} paint`, drawn.paint)
    check('boxes', drawn.boxes, { tolerance: 1 })
  }
  // Six wikilinks, three highlights, an image embed and a note embed, as in the rich view.
  const rich = richStyles({ scheme: 'hibi-light' })
  assert.deepEqual(
    [
      rich.links.length,
      rich.highlights.length,
      rich.images.length,
      rich.embedLinks.length,
    ],
    [6, 3, 1, 1],
  )
})

test('clicks and keys reach wikilinks and embeds: the caret reveals their source, shift-click and Enter follow them', {
  timeout: 120000,
}, async () => {
  await open('parity.md')
  await page
    .locator('.rich-pane .hibi-lp-link[data-wiki-link]')
    .first()
    .waitFor()
  // Hidden windows have no focus; markers under the caret need a focused editor.
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const marker = (text) =>
    page.locator('.rich-pane .hibi-lp-marker', { hasText: text })
  const noteEmbed = page.locator('.rich-pane .obsidian-embed a', {
    hasText: 'Other',
  })
  // The image embed loads after the note opens and moves the lines below it.
  const loaded = () =>
    page.waitForFunction(() => {
      const image = document.querySelector('.rich-pane .obsidian-embed img')
      return image?.complete && image.naturalWidth > 0
    })
  const opened = (name) =>
    waitForAsync(
      page,
      async (name) => (await window.hibi.getDocument()).name === name,
      name,
    )
  await loaded()
  assert.equal(await marker('[[').count(), 0)
  await page
    .locator('.rich-pane .hibi-lp-link', { hasText: 'the other note' })
    .click()
  await marker('[[Other|').waitFor()
  await marker(']]').first().waitFor()
  // Clicking an embed places the caret there, which shows its source.
  await noteEmbed.click()
  await marker('![[').waitFor()
  assert.equal(await noteEmbed.count(), 0)
  await page.locator('.rich-pane .obsidian-embed img').click()
  await page
    .locator('.rich-pane .cm-line', { hasText: '![[pic.png|120]]' })
    .waitFor()
  // Shift-click follows wikilinks and embeds to notes of the workspace, as links do in the formatted view.
  await app.evaluate(
    ({ dialog }, notes) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [notes],
      })
    },
    join(folder, 'notes'),
  )
  await page.evaluate(() => window.hibi.openWorkspace())
  await page
    .locator('.rich-pane .hibi-lp-link', { hasText: 'the other note' })
    .click({ modifiers: ['Shift'] })
  await opened('Other.md')
  await open('parity.md')
  await loaded()
  await noteEmbed.click({ modifiers: ['Shift'] })
  await opened('Other.md')
  // With markers hidden, clicks reveal nothing; an arrow key toward an
  // embedded note focuses its link, and Enter follows it.
  await markers(false)
  await open('parity.md')
  await loaded()
  await page
    .locator('.rich-pane .hibi-lp-link', { hasText: 'the other note' })
    .click()
  await settle()
  assert.equal(await marker('[[').count(), 0)
  await page
    .locator('.rich-pane .cm-line', { hasText: 'Embedded note:' })
    .click()
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowLeft')
  assert.equal(
    await page.evaluate(
      () => document.activeElement?.closest('.obsidian-embed')?.textContent,
    ),
    'Other',
  )
  await page.keyboard.press('Enter')
  await opened('Other.md')
  await markers(true)
})

test('keys pressed while an embedded note link has focus edit beside the embed, with undo and composition', {
  timeout: 90000,
}, async () => {
  await markers(false)
  await open('parity.md')
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const line = 'Embedded note: ![[Other]]'
  const text = (suffix, prefix = '') =>
    parityNote.replace(line, `${line.replace('![[', `${prefix}![[`)}${suffix}`)
  const focus = () =>
    page.evaluate(() => ({
      link: document.activeElement?.closest('.obsidian-embed')?.textContent,
      editor: document.querySelector('.rich-pane .cm-content').cmTile.root.view
        .hasFocus,
    }))
  const markdown = async () =>
    (await page.evaluate(() => window.hibi.getDocument())).markdown
  const saved = (markdown) =>
    waitForAsync(
      page,
      async (markdown) =>
        (await window.hibi.getDocument()).markdown === markdown,
      markdown,
    )
  try {
    // From after the embed: an arrow focuses its link, and typed keys edit
    // after it in the editor, which takes focus back.
    await page
      .locator('.rich-pane .cm-line', { hasText: 'Embedded note:' })
      .click()
    await page.keyboard.press('End')
    await page.keyboard.press('ArrowLeft')
    assert.deepEqual(await focus(), { link: 'Other', editor: false })
    await page.keyboard.type('xy')
    await page.keyboard.press('Backspace')
    await saved(text('x'))
    assert.deepEqual(await focus(), { link: undefined, editor: true })
    // The editor's own shortcuts apply too: undo from the link.
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    assert.deepEqual(await focus(), { link: 'Other', editor: false })
    await page.keyboard.press(`${mod}+z`)
    await waitForAsync(
      page,
      async (edited) => (await window.hibi.getDocument()).markdown !== edited,
      text('x'),
    )
    assert.deepEqual(await focus(), { link: undefined, editor: true })
    for (let undo = 0; (await markdown()) !== parityNote && undo < 3; undo++)
      await page.keyboard.press(`${mod}+z`)
    await saved(parityNote)
    // A composition started from the link goes to the editor as one input.
    await page.keyboard.press('ArrowLeft')
    assert.deepEqual(await focus(), { link: 'Other', editor: false })
    await session.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Process',
      code: 'KeyN',
      windowsVirtualKeyCode: 229,
      nativeVirtualKeyCode: 229,
    })
    await session.send('Input.imeSetComposition', {
      text: 'に',
      selectionStart: 1,
      selectionEnd: 1,
    })
    await session.send('Input.insertText', { text: '日' })
    await session.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Process',
      code: 'KeyN',
      windowsVirtualKeyCode: 229,
      nativeVirtualKeyCode: 229,
    })
    await saved(text('日'))
    await page.keyboard.press(`${mod}+z`)
    await saved(parityNote)
    // From before the embed, typed text goes before it.
    await page.evaluate((line) => {
      const view = document.querySelector('.rich-pane .cm-content').cmTile.root
        .view
      const at = view.state.doc.toString().indexOf(line) + line.indexOf('![[')
      view.dispatch({ selection: { anchor: at } })
    }, line)
    await page.keyboard.press('ArrowRight')
    assert.deepEqual(await focus(), { link: 'Other', editor: false })
    await page.keyboard.type('z')
    await saved(text('', 'z'))
    await page.keyboard.press(`${mod}+z`)
    await saved(parityNote)
  } finally {
    // Later tests open the note as written.
    await page.evaluate((note) => {
      const view = document.querySelector('.rich-pane .cm-content').cmTile.root
        .view
      if (view.state.doc.toString() !== note)
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: note },
        })
    }, parityNote)
    await markers(true)
  }
})

test('a revealed image embed keeps its image beside its source, as core images do', {
  timeout: 90000,
}, async () => {
  await markers(true)
  await open('parity.md')
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const images = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.rich-pane .obsidian-embed img')].map(
        (image) => ({
          width: image.getBoundingClientRect().width,
          loaded: image.complete && image.naturalWidth > 0,
        }),
      ),
    )
  await page.waitForFunction(() => {
    const image = document.querySelector('.rich-pane .obsidian-embed img')
    return image?.complete && image.naturalWidth > 0
  })
  assert.deepEqual(await images(), [{ width: 120, loaded: true }])
  await page.locator('.rich-pane .obsidian-embed img').click()
  await page
    .locator('.rich-pane .cm-line', { hasText: '![[pic.png|120]]' })
    .waitFor()
  await page.waitForFunction(() => {
    const image = document.querySelector('.rich-pane .obsidian-embed img')
    return image?.complete && image.naturalWidth > 0
  })
  assert.deepEqual(await images(), [{ width: 120, loaded: true }])
  // The image follows its source on the same line.
  const line = await page.evaluate(() => {
    const image = document.querySelector('.rich-pane .obsidian-embed img')
    const line = image.closest('.cm-line')
    return {
      text: line.textContent,
      marker: !!line.querySelector('.hibi-lp-marker'),
    }
  })
  assert.deepEqual(line, { text: '![[pic.png|120]]', marker: true })
})

test('shift-click below an image and on decoded glyphs keeps the target through mousedown', {
  timeout: 90000,
}, async () => {
  await markers(true)
  await app.evaluate(
    ({ dialog }, notes) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [notes],
      })
    },
    join(folder, 'notes'),
  )
  await page.evaluate(() => window.hibi.openWorkspace())
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  for (const selector of [
    '.hibi-lp-link[data-wiki-link="Other#Part"]',
    '.hibi-lp-entity.hibi-lp-link',
  ]) {
    await open('parity.md')
    await page.waitForFunction(() => {
      const image = document.querySelector('.rich-pane .obsidian-embed img')
      return image?.complete && image.naturalWidth > 0
    })
    await page.evaluate(() => {
      const view = document.querySelector('.rich-pane .cm-content').cmTile.root
        .view
      view.focus()
      view.dispatch({ selection: { anchor: 0 } })
    })
    const target = page.locator(`.rich-pane ${selector}`).first()
    await target.waitFor()
    const box = await target.boundingBox()
    assert.ok(box)
    await page.keyboard.down('Shift')
    try {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      assert.deepEqual(
        await page.evaluate(() => {
          const view = document.querySelector('.rich-pane .cm-content').cmTile
            .root.view
          return [
            view.state.selection.main.anchor,
            view.state.selection.main.head,
            document.querySelectorAll('.rich-pane .obsidian-embed').length,
          ]
        }),
        [0, 0, 2],
        'following a link must not select and reveal intervening embeds',
      )
    } finally {
      await page.mouse.up()
      await page.keyboard.up('Shift')
    }
    await waitForAsync(
      page,
      async () => (await window.hibi.getDocument()).name === 'Other.md',
    )
  }
  await open('parity.md')
  await page.evaluate(() => {
    const view = document.querySelector('.rich-pane .cm-content').cmTile.root
      .view
    view.focus()
    view.dispatch({ selection: { anchor: 0 } })
  })
  for (const [text, marker] of [
    ['&', '[[Other|'],
    ['<', '=='],
  ]) {
    await page
      .locator('.rich-pane .hibi-lp-entity', { hasText: text })
      .first()
      .click()
    await page
      .locator('.rich-pane .hibi-lp-marker', { hasText: marker })
      .first()
      .waitFor()
    assert.equal(
      await page.evaluate(
        async () => (await window.hibi.getDocument()).markdown,
      ),
      parityNote,
    )
    await page.evaluate(() => {
      const view = document.querySelector('.rich-pane .cm-content').cmTile.root
        .view
      view.dispatch({ selection: { anchor: 0 } })
    })
  }
})

test('without the obsidian flavor, wikilinks and highlights stay as written', {
  timeout: 90000,
}, async () => {
  await open('parity.md')
  await page
    .locator('.rich-pane .hibi-lp-link[data-wiki-link]')
    .first()
    .waitFor()
  const id = await page.evaluate(
    async () => (await window.hibi.getDocument()).id,
  )
  await page.evaluate((id) => {
    localStorage.setItem(
      `hibi:flavor:${id}`,
      JSON.stringify({ dialect: 'auto', syntax: [] }),
    )
  }, id)
  await page.reload()
  await waitForDocumentEditor(app, page)
  await page
    .locator('.rich-pane .cm-line', { hasText: 'See [[Other]] and' })
    .waitFor()
  assert.deepEqual(
    await page.evaluate(() => ({
      links: document.querySelectorAll(
        '.rich-pane .hibi-lp-link[data-wiki-link]',
      ).length,
      highlights: document.querySelectorAll('.rich-pane .hibi-lp-highlight')
        .length,
      embeds: document.querySelectorAll('.rich-pane .obsidian-embed').length,
    })),
    { links: 0, highlights: 0, embeds: 0 },
  )
  await page.evaluate((id) => localStorage.removeItem(`hibi:flavor:${id}`), id)
  await page.reload()
  await waitForDocumentEditor(app, page)
})

test('20,000 wikilinks: only embeds near the viewport render and typing renders none', {
  timeout: 120000,
}, async () => {
  await page.evaluate(() => {
    window.embedRenders = 0
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node.nodeType === 1)
            window.embedRenders += node.matches('.obsidian-embed')
              ? 1
              : node.querySelectorAll('.obsidian-embed').length
    }).observe(document.body, { childList: true, subtree: true })
  })
  await open('many.md')
  await page
    .locator('.rich-pane .hibi-lp-h1', { hasText: 'Wikilinks' })
    .waitFor()
  await page.locator('.rich-pane .obsidian-embed').first().waitFor()
  await settle()
  const opened = await page.evaluate(() => ({
    links: document.querySelectorAll('.rich-pane .hibi-lp-link[data-wiki-link]')
      .length,
    embeds: document.querySelectorAll('.rich-pane .obsidian-embed').length,
    renders: window.embedRenders,
  }))
  // The note has 20,000 wikilinks and 400 embeds; the view draws those it shows.
  assert.ok(opened.links > 0 && opened.links < 2000, JSON.stringify(opened))
  assert.ok(opened.embeds < 100, JSON.stringify(opened))
  assert.ok(opened.renders < 100, JSON.stringify(opened))
  // Typing beside them renders no embed again.
  await page.locator('.rich-pane .cm-line', { hasText: /^L3 N3 / }).click()
  await page.keyboard.press('End')
  await page.evaluate(() => {
    window.embedRenders = 0
  })
  for (const key of 'typed') await page.keyboard.type(key)
  await waitForAsync(page, async () =>
    (await window.hibi.getDocument()).markdown.includes('==m3==typed'),
  )
  await settle()
  assert.equal(await page.evaluate(() => window.embedRenders), 0)
  // Far down the note, the embeds there render when they come into view.
  await page.evaluate(() => {
    window.embedRenders = 0
    const view = document.querySelector('.rich-pane .cm-content').cmTile.root
      .view
    view.dispatch({
      selection: { anchor: view.state.doc.length },
      scrollIntoView: true,
    })
  })
  await page
    .locator('.rich-pane .obsidian-embed', { hasText: 'E3990' })
    .waitFor()
  await settle()
  const scrolled = await page.evaluate(() => ({
    embeds: document.querySelectorAll('.rich-pane .obsidian-embed').length,
    renders: window.embedRenders,
  }))
  console.log(JSON.stringify({ opened, scrolled }))
  assert.ok(scrolled.embeds < 100, JSON.stringify(scrolled))
  assert.ok(scrolled.renders < 100, JSON.stringify(scrolled))
})

test('table image aliases preserve dimensions and media in static and edited cells', {
  timeout: 90000,
}, async () => {
  const source = [
    '# Table embeds',
    '',
    '![[picture.png|200]]',
    '',
    '| kind | media |',
    '| --- | --- |',
    String.raw`| width | ![[picture.png\|200]] |`,
    String.raw`| size | ![[picture.png\|200x100]] |`,
    String.raw`| text | ![[picture.png\|caption]] |`,
    String.raw`| empty | ![[picture.png\|]] |`,
    String.raw`| blank | ![[picture.png\|   ]] |`,
    '| plain | ![[picture.png]] |',
    String.raw`| note | [[Other\|note alias]] |`,
    '',
  ].join('\n')
  await writeFile(join(folder, 'notes', 'table-embeds.md'), source)
  await writeFile(join(folder, 'notes', 'picture.png'), pixel)
  await open('table-embeds.md')
  const pane = page.locator('.rich-pane')
  const image = (root) =>
    root.locator('.obsidian-embed img').evaluateAll((images) =>
      images.map((image) => ({
        alt: image.alt,
        width: image.getAttribute('width'),
        height: image.getAttribute('height'),
      })),
    )
  const expected = [
    { alt: 'picture.png', width: '200', height: null },
    { alt: 'picture.png', width: '200', height: '100' },
    { alt: 'caption', width: null, height: null },
    { alt: 'picture.png', width: null, height: null },
    { alt: 'picture.png', width: null, height: null },
    { alt: 'picture.png', width: null, height: null },
  ]
  await markers(false)
  const table = pane.locator('.hibi-lp-table')
  await table.waitFor()
  assert.deepEqual(
    await image(
      pane
        .locator('.cm-line')
        .filter({ has: page.locator('.obsidian-embed img') }),
    ),
    [expected[0]],
    'non-table control',
  )
  assert.deepEqual(await image(table), expected, 'static table')
  for (let row = 0; row < expected.length; row++) {
    const cell = table
      .locator('tr[data-line]')
      .nth(row + 1)
      .locator('td')
      .nth(1)
    await cell.click()
    await cell.locator('.hibi-lp-cell-editor').waitFor()
    await cell.locator('.cm-content').press('End')
    assert.deepEqual(await image(cell), [expected[row]], `edited row ${row}`)
  }
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.rich-pane .obsidian-embed img')].every(
      (image) => image.complete && image.naturalWidth > 0,
    ),
  )
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).markdown,
    source,
  )
})

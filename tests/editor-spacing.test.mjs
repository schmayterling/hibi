import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  electron,
  openInDocumentEditor,
  waitForFormattedEditor,
} from './electron.mjs'
import { pressShortcut } from './keyboard.mjs'

test('line height and paragraph spacing change an open note, reset, and survive a reload', {
  timeout: 60000,
}, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'hibi-spacing-'))
  const file = join(folder, 'note.md')
  await writeFile(file, 'First paragraph.\n\nSecond paragraph.\n')
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${join(folder, 'profile')}`],
  })
  t.after(async () => {
    await app.close()
    await rm(folder, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  await waitForFormattedEditor(app, page)
  await openInDocumentEditor(app, page, () =>
    app.evaluate(({ app }, file) => {
      app.emit('open-file', { preventDefault() {} }, file)
    }, file),
  )
  await waitForFormattedEditor(app, page)
  const spacing = async (line, gap) => {
    await page.waitForFunction(
      ([line, gap]) => {
        const lines = [
          ...document.querySelectorAll('.cm-editor.hibi-formatted .cm-line'),
        ].map((element) => element.getBoundingClientRect().height)
        return lines[0] === line && lines[1] === gap && lines[2] === line
      },
      [line, gap],
    )
  }
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await spacing(28, 8)

  await pressShortcut(app, `${mod}+,`)
  await page.getByRole('tab', { name: 'Editor', exact: true }).click()
  const lineHeight = page.getByRole('slider', { name: 'Line height' })
  const paragraphs = page.getByRole('slider', { name: 'Paragraph spacing' })
  await lineHeight.press('Home')
  await paragraphs.press('End')
  assert.equal(await lineHeight.inputValue(), '1.25')
  assert.equal(await paragraphs.inputValue(), '32')
  await page.keyboard.press('Escape')
  await spacing(20, 32)

  await page.reload()
  await waitForFormattedEditor(app, page)
  await spacing(20, 32)

  await pressShortcut(app, `${mod}+,`)
  await page.getByRole('tab', { name: 'Editor', exact: true }).click()
  await page.getByRole('button', { name: 'Reset to 1.75' }).click()
  await page.getByRole('button', { name: 'Reset to 8 px' }).click()
  await page.keyboard.press('Escape')
  await spacing(28, 8)
})

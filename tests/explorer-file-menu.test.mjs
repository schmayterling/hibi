import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { electron, waitForDocumentEditor } from './electron.mjs'
import { pressShortcut } from './keyboard.mjs'

test('the file menu opens a note to the right and shows a file in the file manager', {
  timeout: 90000,
}, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'hibi-file-menu-'))
  const root = join(temp, 'workspace')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'a.md'), 'note a')
  await writeFile(join(root, 'b.md'), 'note b')
  await writeFile(join(temp, 'outside.md'), 'outside')
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${join(temp, 'profile')}`],
  })
  t.after(async () => {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 })
    })
    await app.close()
    await rm(temp, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await waitForDocumentEditor(app, page)
  await app.evaluate(({ dialog, shell }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
    globalThis.revealedItems = []
    globalThis.firstReveal = new Promise((resolve) => {
      // The system file manager would open a window outside the test's control.
      shell.showItemInFolder = (path) => {
        globalThis.revealedItems.push(path)
        resolve()
      }
    })
  }, root)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await pressShortcut(app, `${mod}+Shift+o`)
  const tree = page.getByRole('tree', { name: /workspace files/i })
  await page.locator('.app[aria-busy="false"]').waitFor()
  const choose = async (file, name) => {
    await tree.locator(`[id="sidebar-${file}"]`).click({ button: 'right' })
    await page.getByRole('menu').getByRole('menuitem', { name }).click()
  }

  await t.test(
    'Open to the right shows the file beside the note on screen',
    async () => {
      await tree.locator('[id="sidebar-a.md"]').click()
      await page.getByRole('tab', { name: 'a.md' }).waitFor()
      await choose('b.md', 'Open to the right')
      await page
        .locator('.editor-page[data-side="left"]')
        .getByText('note a')
        .waitFor()
      await page
        .locator('.editor-page[data-side="right"][data-active="true"]')
        .getByText('note b')
        .waitFor()
    },
  )

  await t.test(
    'the reveal item hands the file manager the file inside the workspace',
    async () => {
      await choose('b.md', /^Show in (Finder|File Explorer|folder)$/)
      const expected = join(await realpath(root), 'b.md')
      await app.evaluate(() => globalThis.firstReveal)
      assert.deepEqual(await app.evaluate(() => globalThis.revealedItems), [
        expected,
      ])
    },
  )

  await t.test('a path outside the workspace is refused', async () => {
    const reveal = (path) =>
      page.evaluate(async (path) => {
        const { id, workspaceGeneration } = await window.hibi.getWorkspace()
        return window.hibi.revealWorkspaceEntry(path, {
          workspaceId: id,
          workspaceGeneration,
        })
      }, path)
    await assert.rejects(reveal('../outside.md'), /without slashes or reserved/)
    await assert.rejects(
      reveal(join(temp, 'outside.md')),
      /inside this workspace/,
    )
    assert.equal((await app.evaluate(() => globalThis.revealedItems)).length, 1)
  })
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'
import { fakeDom } from './obsidian/dom.mjs'

async function setup(t) {
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
  })
  t.after(() => server.close())
  const { createCoreApi } = await server.ssrLoadModule(
    '/src/addons/obsidian/api/core/index.ts',
  )
  const { Component } = await server.ssrLoadModule(
    '/src/addons/obsidian/api/core/component.ts',
  )
  fakeDom(t)
  const app = {}
  const load = (id) => {
    const owner = new Component()
    const api = createCoreApi({ owner, hibi: {} }, app, { id })
    const plugin = new api.Plugin()
    return { owner, api, plugin }
  }
  return { app, load }
}

test('plugins share the current app and registered modes until the final unload', async (t) => {
  const { app, load } = await setup(t)
  window.app = 'previous'
  const first = load('first')
  const second = load('second')
  try {
    assert.equal(window.app, app)
    assert.equal(app.isMobile, false)
    assert.equal(first.api.normalizePath(''), '/')
    assert.equal(
      window.createFragment((el) => el.appendText('Description')).textContent,
      'Description',
    )
    assert.equal(app.plugins.getPlugin('first'), first.plugin)
    assert.equal(app.internalPlugins.getPluginById('daily-notes'), null)
    const cm = window.CodeMirror
    cm.defineMode('script', (config) => cm.getMode(config, 'javascript'))
    const script = cm.getMode({}, 'script')
    assert.equal(typeof script.token, 'function')
    assert.equal(typeof cm.startState(script), 'object')
    first.owner.unload()
    assert.equal(window.app, app)
    assert.equal(app.plugins.getPlugin('first'), null)
    assert.equal(app.plugins.getPlugin('second'), second.plugin)
  } finally {
    first.owner.unload()
    second.owner.unload()
  }
  assert.equal(window.app, 'previous')
  assert.equal(window.CodeMirror, undefined)
})

test('confirmation controls keep the action disabled until acknowledged', async (t) => {
  const { load } = await setup(t)
  const { owner, api, plugin } = load('confirm')
  try {
    const modal = new api.ConfirmationModal(plugin.app)
    let action
    modal
      .addCheckbox('Confirm', (checked) => action.setDisabled(!checked))
      .addButton((button) => {
        action = button.setButtonText('Continue').setDisabled(true)
      })
      .addCancelButton()
    assert.equal(action.buttonEl.disabled, true)
    const checkbox = modal.contentEl.children[0].children[0]
    checkbox.checked = true
    checkbox.dispatchEvent(new Event('change'))
    assert.equal(action.buttonEl.disabled, false)
    assert.match(modal.modalEl.textContent, /Cancel/)
  } finally {
    owner.unload()
  }
})

test('template suggestions select a fuzzy match by original item', async (t) => {
  const { load } = await setup(t)
  const { owner, api, plugin } = load('templates')
  try {
    let selected
    class Picker extends api.FuzzySuggestModal {
      getItems() {
        return [{ name: 'Daily' }, { name: 'Weekly' }]
      }
      getItemText(item) {
        return item.name
      }
      onChooseItem(item) {
        selected = item.name
      }
    }
    const picker = new Picker(plugin.app)
    const choices = picker.getSuggestions('wkl')
    assert.equal(choices.length, 1)
    picker.selectSuggestion(choices[0], new Event('click'))
    assert.equal(selected, 'Weekly')
  } finally {
    owner.unload()
  }
})

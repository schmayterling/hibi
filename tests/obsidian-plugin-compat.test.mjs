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

test('plugins can use their own translations during module startup and release the global on unload', async (t) => {
  const { load } = await setup(t)
  const previous = { language: 'old' }
  window.i18next = previous
  const { owner } = load('translated')
  const second = load('another')
  const i18n = window.i18next.createInstance()
  const other = window.i18next.createInstance()
  await i18n.init({ lng: 'zh-CN', fallbackLng: 'en' })
  await other.init({ lng: 'en' })
  const translate = i18n.getFixedT(null, 'settings')
  i18n.addResourceBundle('en', 'settings', { help: 'Use {{key}}' })
  i18n.addResourceBundle('zh', 'settings', { title: { name: '标题' } })
  other.addResourceBundle('en', 'settings', { help: 'Other' })
  assert.equal(translate('title.name'), '标题')
  assert.equal(translate('help', { key: '<Tab>' }), 'Use &lt;Tab&gt;')
  assert.equal(other.getFixedT('en', 'settings')('help'), 'Other')
  assert.equal(translate('constructor.name'), 'constructor.name')
  owner.unload()
  assert.equal(typeof window.i18next.createInstance, 'function')
  second.owner.unload()
  assert.equal(window.i18next, previous)
})

test('plugins can select legacy settings and inherit the common setting tab', async (t) => {
  const { load } = await setup(t)
  const { owner, api } = load('settings')
  try {
    assert.equal(api.requireApiVersion('1.13.0'), false)
    const tab = new api.PluginSettingTab(
      window.app,
      window.app.plugins.getPlugin('settings'),
    )
    assert.ok(tab instanceof api.SettingTab)
    const custom = new (class extends api.SettingTab {})()
    assert.ok(custom.containerEl instanceof HTMLElement)
  } finally {
    owner.unload()
  }
})

test('editor elements expose their own window until the last plugin unloads', async (t) => {
  const { load } = await setup(t)
  const { owner } = load('coordinates')
  const element = window.createEl('div', { text: 'Tooltip' })
  document.defaultView = window
  assert.equal(element.textContent, 'Tooltip')
  assert.equal(element.win, window)
  const other = {}
  element.ownerDocument = { defaultView: other }
  assert.equal(element.win, other)
  owner.unload()
  assert.equal(element.win, undefined)
  assert.equal(window.createEl, undefined)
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

import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { createServer } from 'vite'
import { preparePluginModules } from '../src/addons/obsidian/embedded-modules.ts'
import { wrapObsidianPlugin } from '../src/addons/obsidian/package.ts'
import { executeDesktopPlugin } from '../src/preload/obsidian-loader.ts'
import { fakeDom } from './obsidian/dom.mjs'

const fixture = `
'use strict'
const variables = \`export default {key: 'alpha'}\`
const snippets = \`export default [{replace: () => require('symbol')}]
function describe() { return 'symbol' }\`
const footer = String.raw\`
var resolveSymbol = window.resolveSymbol
function require(key) { return resolveSymbol(key) }
\`
const hidden = 'outer'
const scope = \`export default [typeof bridge, typeof process, typeof hidden, typeof module, typeof require]\`
function load(source) {
  const blob = new Blob([source], {type: 'text/javascript'})
  const url = URL.createObjectURL(blob)
  const pending = import(url)
  URL.revokeObjectURL(url)
  return pending
}
module.exports = class extends require('obsidian').Plugin {
  async expand() {
    const vars = await load(variables + '\\n//# sourceURL=variables.js')
    const rules = await load(snippets + footer)
    return vars.default.key + rules.default[0].replace()
  }
  async scope() { return (await load(scope)).default.join(',') }
  async fromSettings(source) { return load(source) }
}
`

async function portable(t, source) {
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
  })
  t.after(() => server.close())
  const { ObsidianHost } = await server.ssrLoadModule(
    '/src/addons/obsidian/runtime.ts',
  )
  const id = 'embedded'
  const descriptor = { manifest: { id }, enabled: true, hash: 'a'.repeat(64) }
  const document = fakeDom(t)
  window.hibiTransport = { invokeAddonProfile: async () => crypto.randomUUID() }
  window.resolveSymbol = (key) => (key === 'symbol' ? '!' : '?')
  const append = document.head.append.bind(document.head)
  document.head.append = (script) => {
    append(script)
    vm.runInNewContext(
      wrapObsidianPlugin(source, script.dataset.obsidianPlugin),
      {
        window,
        Blob,
        URL,
      },
    )
    script.onload?.()
  }
  const host = new ObsidianHost(
    {
      native: {
        query: async (method) => (method === 'list' ? [descriptor] : null),
      },
    },
    'empty',
  )
  t.after(() => host.stop())
  await host.start()
  assert.deepEqual([...host.errors], [])
  return { plugin: host.plugins.get(id).plugin, dispose: () => host.unload(id) }
}

async function desktop(t, source) {
  fakeDom(t)
  window.resolveSymbol = (key) => (key === 'symbol' ? '!' : '?')
  const loaded = executeDesktopPlugin(
    source,
    resolve('fixture.js'),
    { Plugin: class {} },
    assert.fail,
    {},
    {},
  )
  t.after(() => loaded.dispose())
  return { plugin: new loaded.exports(), dispose: loaded.dispose }
}

test('portable plugin teardown can still require its own API until cleanup finishes', async (t) => {
  const { plugin, dispose } = await portable(
    t,
    `
    const api = require('obsidian')
    module.exports = class extends api.Plugin {
      onload() { this.register(() => { this.cleaned = require('obsidian') === api }) }
      onunload() { this.released = require('obsidian') === api }
    }
  `,
  )
  dispose()
  assert.deepEqual([plugin.released, plugin.cleaned], [true, true])
})

for (const load of [portable, desktop]) {
  test(`${load.name} packaged defaults preserve CommonJS var redeclarations`, async (t) => {
    const program = `${fixture}\nvar exports, module, require; exports.initial = true;`
    const { plugin } = await load(
      t,
      await preparePluginModules(program, load.name),
    )
    assert.equal(await plugin.expand(), 'alpha!')
  })

  test(`${load.name} plugins import packaged defaults without exposing the host or executing settings`, async (t) => {
    const { plugin, dispose } = await load(
      t,
      await preparePluginModules(fixture, load.name),
    )
    assert.equal(await plugin.expand(), 'alpha!')
    assert.equal(
      await plugin.scope(),
      'undefined,undefined,undefined,undefined,undefined',
    )
    await assert.rejects(
      plugin.fromSettings("export default {key: 'beta'}"),
      /packaged module/,
    )
    await assert.rejects(
      plugin.fromSettings("export default {key: 'alpha'}\nwindow.ran = true"),
      /packaged module/,
    )
    assert.equal(window.ran, undefined)
    const pending = plugin.expand()
    dispose()
    await assert.rejects(pending, /disabled|unloaded/)
  })
}

test('preparing bundled defaults preserves strict mode and escaped identifiers', async (t) => {
  const program =
    fixture +
    String.raw`
    module.exports.prototype.strict = this === undefined
    module.exports.prototype.existing = typeof __hibiPackagedModul\u0065
  `
  const { plugin } = await portable(t, await preparePluginModules(program))
  assert.equal(await plugin.expand(), 'alpha!')
  assert.equal(plugin.strict, true)
  assert.equal(plugin.existing, 'undefined')
})

test('a second packaged string cannot add statements to the require adapter', async (t) => {
  const unrelated = `var sideEffect = window.ran = true
    function require(key) { return key }`
  const program = `const code = \`export default [1]\`
    const suffix = String.raw\`${unrelated}\`
    function load(text) {
      const blob = new Blob([text], {type: 'text/javascript'})
      const url = URL.createObjectURL(blob)
      const pending = import(url)
      URL.revokeObjectURL(url)
      return pending
    }
    module.exports = class extends require('obsidian').Plugin {
      run() { return load(code + suffix) }
    }`
  const { plugin } = await portable(t, await preparePluginModules(program))
  await assert.rejects(plugin.run())
  assert.equal(window.ran, undefined)
})

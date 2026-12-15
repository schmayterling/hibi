import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const loadPackage = createRequire(import.meta.url)
const { outputFiles } = await build({
  stdin: {
    contents: `
      export { default as addon } from '../src/addons/keybeats/index'
      export { startKeybeats } from '../src/addons/keybeats/engine'
      export { setPreferences } from '../src/addons/keybeats/preferences'
    `,
    resolveDir: resolve('tests'),
  },
  bundle: true,
  format: 'cjs',
  packages: 'external',
  external: ['./Settings', './profiles'],
  define: { 'import.meta.glob': 'soundUrls' },
  write: false,
})

export const settle = () => new Promise((resolve) => setImmediate(resolve))
export const key = (phase = 'down', code = 'KeyA') => ({
  phase,
  code,
  key: 'a',
  repeat: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
})

export function keybeatsAudio(browser) {
  const window = new EventTarget()
  const document = new EventTarget()
  document.hidden = false
  document.activeElement = { closest: () => true }
  let listener, resumeGate
  let preferences = JSON.stringify({
    profile: 'first',
    volume: 0.15,
    muted: false,
  })
  const events = [],
    fetched = []
  const audio = {
    state: 'running',
    destination: {},
    createGain: () => ({ gain: {}, connect() {}, disconnect() {} }),
    decodeAudioData: async (bytes) => bytes,
    createBufferSource() {
      return {
        connect() {},
        disconnect() {},
        start() {
          assert.equal(audio.state, 'running')
          events.push('start')
        },
        stop() {
          events.push('stop')
        },
      }
    },
    async suspend() {
      events.push('suspend')
      audio.state = 'suspended'
    },
    async resume() {
      events.push('resume')
      await resumeGate
      audio.state = 'running'
    },
    async close() {
      events.push('close')
      audio.state = 'closed'
    },
  }
  const context = {
    toolbar: { register: () => ({ update() {}, dispose() {} }) },
    editor: {
      onKeyEvent(callback) {
        listener = callback
        return () => {
          listener = undefined
        }
      },
    },
    notify: (message) => assert.fail(message),
  }
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    module,
    ...browser,
    AudioContext: function AudioContext() {
      events.push('construct')
      return audio
    },
    Event,
    window,
    document,
    localStorage: {
      getItem: () => preferences,
      setItem: (_key, value) => {
        preferences = value
      },
    },
    // Two one-sample keyboards make it observable which profile was loaded.
    require(id) {
      if (id !== './profiles') return loadPackage(id)
      return {
        profiles: ['first', 'second'].map((id) => ({
          id,
          press: { GENERIC: id },
          release: { GENERIC: id },
        })),
      }
    },
    soundUrls: () => ({
      './sounds/first': 'first',
      './sounds/second': 'second',
    }),
    async fetch(url) {
      fetched.push(url)
      return { ok: true, arrayBuffer: async () => ({ url }) }
    },
    setTimeout,
    clearTimeout,
  })
  return {
    addon: module.exports.addon,
    startKeybeats: module.exports.startKeybeats,
    context,
    audio,
    events,
    fetched,
    send: (event = key()) => listener?.(event),
    configure: module.exports.setPreferences,
    blur: () => window.dispatchEvent(new Event('blur')),
    leaveEditor() {
      document.activeElement = { closest: () => null }
      document.dispatchEvent(new Event('focusin'))
    },
    focus: () => window.dispatchEvent(new Event('focus')),
    hide() {
      document.hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
    },
    deferResume() {
      resumeGate = new Promise((resolve) => {
        this.finishResume = resolve
      })
    },
  }
}

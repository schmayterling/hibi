import assert from 'node:assert/strict'
import test from 'node:test'
import { validatePluginCss } from '../src/addons/obsidian/package.ts'

test('plugin styles allow scroll properties and inline icons and fonts', () => {
  validatePluginCss(`@charset "UTF-8";
    .profile:hover { overscroll-behavior: contain; scroll-behavior: smooth; }
    .task { mask: url( "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>" ); }
    .glyph { background: url(data:image/png;base64,AA==); }
    @font-face { font-family: Icons; src: url(data:font/woff2;base64,AA==); }`)
})

test('plugin styles reject unsafe resources even alongside inline icons', () => {
  for (const value of [
    'url(icons/local.svg)',
    'u/**/rl(local.svg)',
    'url("../icon.png")',
    'url("//example.test/icon")',
    'url("file:///tmp/icon")',
    'url("data:text/html,unsafe")',
    'url("data:image/png;base64")',
    String.raw`im\61ge-set("relative.png" 1x)`,
    'cross-fade("local.png", red)',
    'url("data:image/svg+xml-extra,unsafe")',
    'url("data:application/javascript,unsafe")',
    'url("\u00a0data:image/png,unsafe")',
    String.raw`u\72l(https://example.test/icon)`,
    'image-set("icon.png" 1x)',
    '-webkit-image-set(var(--icon))',
    'src("icon.png")',
    'image("icon.png")',
    'url("data:image/png,ok" "icon.png")',
    'url(bad url)',
    'expression(alert(1))',
  ]) {
    const css = `.icon { background: url(data:image/png;base64,AA==), ${value}; }`
    assert.throws(() => validatePluginCss(css), /CSS/, value)
  }
})

test('plugin styles refuse legacy bindings and resource functions with no url token', () => {
  for (const declaration of [
    'behavior: none',
    String.raw`b\65havior: none`,
    '-ms-behavior: none',
    '-moz-binding: none',
    'background: src("icon.svg")',
    'background: image("icon.png")',
  ]) {
    assert.throws(
      () => validatePluginCss(`.item { ${declaration} }`),
      /CSS/,
      declaration,
    )
  }
})

test('a quoted import needs no whitespace after the keyword', () => {
  for (const rule of ['@import"local.css"', '@im/**/port"local.css"']) {
    assert.throws(() => validatePluginCss(rule), /CSS/, rule)
  }
})

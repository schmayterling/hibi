const {
  Plugin,
  PluginSettingTab,
  Setting,
  Component,
  Events,
  Notice,
  Modal,
  Menu,
  Scope,
  Keymap,
  Platform,
  normalizePath,
  debounce,
  addIcon,
  getIcon,
  setIcon,
  parseYaml,
  stringifyYaml,
  requestUrl,
} = require('obsidian')

const formulas = `export default [{trigger: 'sq', expand: () => 'x^2'}]`

function importFormulas() {
  const blob = new Blob([formulas], { type: 'text/javascript' })
  const url = URL.createObjectURL(blob)
  const pending = import(url)
  URL.revokeObjectURL(url)
  return pending
}

class Tab extends PluginSettingTab {
  display() {
    this.containerEl.empty()
    new Setting(this.containerEl)
      .setName('Fixture toggle')
      .setDesc('Persist this value in the Hibi overlay.')
      .addToggle((control) =>
        control
          .setValue(this.plugin.settings.enabled)
          .onChange(async (value) => {
            this.plugin.settings.enabled = value
            await this.plugin.saveData(this.plugin.settings)
          }),
      )
    new Setting(this.containerEl).setName('Fixture text').addText((control) =>
      control
        .setPlaceholder('Type text')
        .setValue('hello')
        .onChange((value) => {
          this.plugin.fixture.text = value
        }),
    )
    new Setting(this.containerEl)
      .setName('Fixture area')
      .addTextArea((control) =>
        control.setValue('line one').onChange((value) => {
          this.plugin.fixture.area = value
        }),
      )
    new Setting(this.containerEl)
      .setName('Fixture choice')
      .addDropdown((control) =>
        control
          .addOptions({ first: 'First', second: 'Second' })
          .setValue('first')
          .onChange((value) => {
            this.plugin.fixture.choice = value
          }),
      )
    new Setting(this.containerEl)
      .setName('Fixture slider')
      .addSlider((control) =>
        control
          .setLimits(0, 10, 1)
          .setValue(3)
          .setDynamicTooltip()
          .onChange((value) => {
            this.plugin.fixture.slider = value
          }),
      )
    new Setting(this.containerEl)
      .setName('Fixture color')
      .addColorPicker((control) =>
        control.setValue('#112233').onChange((value) => {
          this.plugin.fixture.color = value
        }),
      )
    new Setting(this.containerEl)
      .setName('Fixture search')
      .addSearch((control) =>
        control.setValue('find').onChange((value) => {
          this.plugin.fixture.search = value
        }),
      )
    new Setting(this.containerEl)
      .setName('Fixture date')
      .addMomentFormat((control) =>
        control.setDefaultFormat('YYYY-MM-DD').setValue('YYYY'),
      )
    new Setting(this.containerEl)
      .setName('Fixture action')
      .addButton((control) =>
        control.setButtonText('Fixture button').onClick(() => {
          this.plugin.fixture.buttons++
        }),
      )
    new Setting(this.containerEl)
      .setName('Fixture extra')
      .addExtraButton((control) =>
        control
          .setIcon('check')
          .setTooltip('Fixture extra button')
          .onClick(() => {
            this.plugin.fixture.buttons++
          }),
      )
  }
}

module.exports = class HostSurface extends Plugin {
  async onload() {
    this.fixture = globalThis.__hibiHostFixture = {
      ticks: 0,
      clicks: 0,
      events: 0,
      unloaded: 0,
      childUnloaded: 0,
      commands: 0,
      checked: 0,
      buttons: 0,
      ribbon: 0,
      modalOpened: 0,
      modalClosed: 0,
      modalCallback: 0,
      menuHidden: 0,
      menu: 0,
      keys: 0,
      delayed: 0,
    }
    const fixture = this.fixture
    this.settings = (await this.loadData()) || { enabled: false }
    this.events = fixture.emitter = new Events()
    this.registerEvent(this.events.on('fixture', () => fixture.events++))
    this.registerDomEvent(
      document,
      'host-fixture-event',
      () => fixture.clicks++,
    )
    this.registerInterval(window.setInterval(() => fixture.ticks++, 40))
    const child = this.addChild(new Component())
    child.register(() => fixture.childUnloaded++)
    this.register(() => fixture.unloaded++)
    fixture.platform = {
      desktop: Platform.isDesktopApp,
      mobile: Platform.isMobile,
      mac: Platform.isMacOS,
    }
    fixture.path = normalizePath('/folder\\note//')
    fixture.yaml = parseYaml(stringifyYaml({ fixture: true }))
    fixture.hasMoment = 'moment' in require('obsidian')
    addIcon('host-fixture', '<path d="M10 10h80v80H10z"/>')
    addIcon(
      'duplicate-fill',
      '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M0 0h4" fill="#222"/></svg>',
    )
    fixture.duplicateFill = getIcon('duplicate-fill')
      ?.querySelector('path')
      ?.getAttribute('fill')
    try {
      addIcon('unsafe', '<path fill="red" fill="blue" onclick="bad()"/>')
    } catch {
      fixture.unsafeRejected = !getIcon('unsafe')
    }
    fixture.icon = !!getIcon('host-fixture') && !!getIcon('settings')
    fixture.preview = async () => {
      const { loadMathJax, renderMath, finishRenderMath } = require('obsidian')
      const rules = await importFormulas()
      const rule = rules.default.find((item) => item.trigger === 'sq')
      await loadMathJax()
      const preview = renderMath(rule.expand(), false)
      const limit = 'x' + ' '.repeat(9999)
      const boundary = renderMath(limit, false)
      const oversized = renderMath(limit + 'y', true)
      const cursor = renderMath('\\class{plugin-cursor}{z}', false)
      await finishRenderMath()
      addIcon(
        'paint',
        '<path style="stroke:currentColor;stroke-width:1.5;fill:none" d="M0 0h4"/>',
      )
      const path = getIcon('paint').querySelector('path')
      let blocked = false
      try {
        addIcon(
          'external',
          '<path style="fill:url(https://example.org/icon)"/>',
        )
      } catch {
        blocked = !getIcon('external')
      }
      return {
        formula: preview.querySelector('annotation')?.textContent,
        atLimit: boundary.querySelector('mi')?.textContent,
        literal:
          oversized.childElementCount === 0 &&
          oversized.textContent === limit + 'y',
        duplicate: !!preview.querySelector('.katex-html'),
        cursor: cursor.querySelector('mi')?.textContent,
        styled: !!cursor.querySelector('.plugin-cursor'),
        stroke: path.getAttribute('stroke'),
        width: path.getAttribute('stroke-width'),
        style: path.getAttribute('style'),
        blocked,
      }
    }
    fixture.rawElement = document.createElement('div')
    fixture.rawElement.createSpan({ text: 'scoped helper' })
    fixture.rawElement.addClass('one', 'two')
    fixture.rawElement.removeClass('two')
    fixture.rawElement.toggleClass('three', true)
    fixture.rawElement.setAttr('data-fixture', 'yes')
    setIcon(fixture.rawElement, 'host-fixture')
    const status = this.addStatusBarItem()
    status.setText('Fixture status')
    const ribbon = this.addRibbonIcon(
      'check',
      'Fixture ribbon',
      () => fixture.ribbon++,
    )
    ribbon.addClass('host-fixture-style')
    this.addSettingTab(new Tab(this.app, this))
    const scope = new Scope(this.app.scope)
    const key = scope.register([], 'F6', () => {
      fixture.keys++
      return false
    })
    this.app.keymap.pushScope(scope)
    this.register(() => {
      scope.unregister(key)
      this.app.keymap.popScope(scope)
    })
    fixture.isMod = Keymap.isModifier(
      new KeyboardEvent('keydown', { ctrlKey: true }),
      'Ctrl',
    )
    this.addCommand({
      id: 'count',
      name: 'Count fixture runs',
      callback: async () => {
        fixture.commands++
        this.settings.commands = fixture.commands
        await this.saveData(this.settings)
      },
    })
    this.addCommand({
      id: 'checked',
      name: 'Checked fixture action',
      checkCallback: (checking) => {
        if (!checking) fixture.checked++
        return true
      },
    })
    const delayed = debounce(() => fixture.delayed++, 3600000, true)
    fixture.debounced = delayed
    this.addCommand({
      id: 'schedule',
      name: 'Schedule fixture callback',
      callback: () => {
        delayed()
      },
    })
    class FixtureModal extends Modal {
      onOpen() {
        fixture.modalOpened++
        this.contentEl.createEl('p', { text: 'Fixture modal content' })
      }
      onClose() {
        fixture.modalClosed++
      }
    }
    const modal = new FixtureModal(this.app).setTitle('Fixture modal')
    fixture.modalMethods =
      typeof modal.setContent === 'function' &&
      typeof modal.setCloseCallback === 'function'
    if (fixture.modalMethods) {
      const content = document.createDocumentFragment()
      content.createEl('strong', { text: 'Seeded modal fragment' })
      modal.setContent(content).setCloseCallback(() => {
        fixture.modalCallback++
      })
    }
    fixture.openModal = () => modal.open()
    const menu = new Menu().addItem((item) =>
      item
        .setTitle('Fixture menu item')
        .setIcon('check')
        .onClick(() => {
          fixture.menu++
        }),
    )
    fixture.menuComponent = menu instanceof Component
    if (typeof menu.onHide === 'function')
      menu.onHide(() => {
        fixture.menuHidden++
      })
    fixture.menuShowReturns = menu.showAtPosition({ x: 200, y: 200 }) === menu
    fixture.menuHideReturns = menu.hide() === menu
    fixture.openMenu = () => menu.showAtPosition({ x: 200, y: 200 })
    const fragment = document.createDocumentFragment()
    const strong = fragment.createEl('strong', { text: 'Fragment notice' })
    const rich = new Notice(fragment, 0)
    fixture.noticeShape =
      !!rich.containerEl &&
      rich.noticeEl === rich.messageEl &&
      !!rich.messageEl?.contains(strong)
    const replacement = document.createDocumentFragment()
    const emphasis = replacement.createEl('em', {
      text: 'Updated fragment notice',
    })
    rich.setMessage(replacement)
    fixture.noticeFragment = !!rich.messageEl?.contains(emphasis)
    rich.hide()
    fixture.notice = new Notice('Fixture notice', 0)
    try {
      this.registerObsidianProtocolHandler('fixture', () => {})
      fixture.protocolRefused = false
    } catch {
      fixture.protocolRefused = true
    }
    try {
      await requestUrl({ url: 'file:///refused', method: 'DELETE' })
    } catch {
      fixture.networkRefused = true
    }
    fixture.loaded = true
  }
}

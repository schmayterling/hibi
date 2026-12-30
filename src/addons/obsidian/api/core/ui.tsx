import { createElement, useLayoutEffect, useRef } from 'react'
import type { AddonContext, DialogHandle } from '../../../api'
import type { App, PluginInstance } from '../types'
import { Component } from './component'
import { childElement, ownElement } from './dom'
import { reportError } from './events'
import { getIcon } from './icons'
import { Scope } from './keymap'
import { ButtonComponent, ToggleComponent } from './settings'
import { type FuzzyMatch, prepareFuzzySearch, Suggestions } from './suggestions'

export function DomMount({
  element,
  onMount,
  onUnmount,
}: {
  element: Element
  onMount?: () => void
  onUnmount?: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    ref.current?.append(element)
    onMount?.()
    return () => {
      try {
        onUnmount?.()
      } finally {
        element.remove()
      }
    }
  }, [element, onMount, onUnmount])
  return <div ref={ref} className="hibi-obsidian" />
}

class SettingTab {
  containerEl = document.createElement('div')
  icon = 'settings'
  display(): void {}
  hide(): void {}
}

export class PluginSettingTab extends SettingTab {
  id: string
  name: string
  constructor(
    readonly app: App,
    readonly plugin: PluginInstance,
  ) {
    super()
    ownElement(this.containerEl, plugin)
    this.containerEl.className = 'hibi-obsidian'
    this.id = plugin.manifest.id
    this.name = plugin.manifest.name
  }
}

let closeActiveMenu: (() => void) | null = null
function observe(value: unknown) {
  if (value instanceof Promise) void value.catch(reportError)
}

type UiContext = {
  hibi: AddonContext
  owner: Component
  app: App
  name: string
}
export function createUiApi(context: UiContext) {
  const { hibi, owner, app } = context
  class Notice {
    private lifecycle = new Component()
    containerEl = ownElement(document.createElement('div'), this.lifecycle)
    messageEl = childElement(this.containerEl, 'div', 'notice-message')
    noticeEl = this.messageEl
    private toast: ReturnType<AddonContext['toasts']['show']>
    constructor(message: string | DocumentFragment, duration = 5000) {
      if (owner.isUnloaded) throw new Error('This plugin has unloaded.')
      this.containerEl.className = 'notice'
      this.setMessage(message)
      // Mount live fragments inside Hibi's toast shell so existing DOM listeners survive.
      // The lifecycle guard prevents a queued React mount from reviving unloaded content.
      const Content = () =>
        this.lifecycle.isUnloaded
          ? null
          : createElement(DomMount, { element: this.containerEl })
      this.toast = hibi.toasts.show({
        message: this.messageEl.textContent || context.name,
        content: createElement(Content),
        duration,
      })
      this.lifecycle.register(() => {
        this.containerEl.remove()
        this.toast.dismiss()
      })
      owner.addChild(this.lifecycle)
    }
    setMessage(message: string | DocumentFragment): this {
      this.messageEl.replaceChildren(message)
      this.toast?.update({
        message: this.messageEl.textContent || context.name,
      })
      return this
    }
    hide(): void {
      owner.removeChild(this.lifecycle)
    }
  }

  class Modal {
    app = app
    scope = new Scope(app.scope)
    containerEl = ownElement(document.createElement('div'), owner)
    modalEl = childElement(this.containerEl, 'div', 'modal-content')
    titleEl = childElement(this.modalEl, 'div', 'modal-title')
    contentEl = childElement(this.modalEl, 'div', 'modal-body')
    private handle: DialogHandle<void> | null = null
    private opened = false
    private closed: () => unknown = () => {}
    private syncTitle = () => {
      const dialog = this.containerEl.closest('dialog')
      if (!dialog) return
      const labelId = dialog.getAttribute('aria-labelledby')
      const label = labelId ? document.getElementById(labelId) : null
      const title = this.titleEl.textContent || context.name
      if (label && dialog.contains(label)) label.textContent = title
      else dialog.setAttribute('aria-label', title)
    }
    private mount = () => {
      this.syncTitle()
      try {
        observe(this.onOpen())
      } catch (error) {
        reportError(error)
      }
    }
    constructor(_app: App) {
      this.titleEl.hidden = true
      const observer = new MutationObserver(this.syncTitle)
      observer.observe(this.titleEl, {
        subtree: true,
        childList: true,
        characterData: true,
      })
      owner.register(() => observer.disconnect())
      owner.register(() => this.close())
    }
    onOpen(): void | Promise<void> {}
    onClose(): void {}
    setTitle(title: string): this {
      this.titleEl.textContent = title
      this.syncTitle()
      return this
    }
    setContent(content: string | DocumentFragment): this {
      this.contentEl.replaceChildren(content)
      return this
    }
    setCloseCallback(callback: () => unknown): this {
      this.closed = callback
      return this
    }
    onHistoryBack(): void {
      this.close()
    }
    open(): void {
      if (owner.isUnloaded) throw new Error('This plugin has unloaded.')
      if (this.handle) return
      this.opened = true
      app.keymap.pushScope(this.scope)
      const handle = hibi.dialogs.open({
        title: this.titleEl.textContent || context.name,
        content: () => (
          <DomMount element={this.containerEl} onMount={this.mount} />
        ),
      })
      this.handle = handle
      void handle.result
        .then(() => {
          if (this.handle === handle) this.finish()
        })
        .catch(reportError)
    }
    private finish(): void {
      if (!this.opened) return
      this.opened = false
      this.handle = null
      app.keymap.popScope(this.scope)
      this.containerEl.remove()
      try {
        this.onClose()
      } finally {
        observe(this.closed())
      }
    }
    close(): void {
      const handle = this.handle
      if (!handle) return
      try {
        handle.close()
      } finally {
        if (this.handle === handle) this.finish()
      }
    }
  }

  class ConfirmationButton extends ButtonComponent {
    constructor(
      parent: HTMLElement,
      private modal: Modal,
    ) {
      super(parent)
      this.onClick(() => {})
    }
    override onClick(callback: (event: MouseEvent) => unknown) {
      return super.onClick(async (event) => {
        if (!(await callback(event))) this.modal.close()
      })
    }
  }
  class ConfirmationModal extends Modal {
    buttonContainerEl = childElement(
      this.modalEl,
      'div',
      'modal-button-container',
    )
    addClass(cls: string) {
      this.modalEl.addClass(cls)
      return this
    }
    addCheckbox(label: string, callback: (checked: boolean) => unknown) {
      const row = childElement(this.contentEl, 'label')
      new ToggleComponent(row).onChange(callback)
      row.append(label)
      return this
    }
    addButton(configure: (button: ConfirmationButton) => unknown) {
      configure(new ConfirmationButton(this.buttonContainerEl, this))
      return this
    }
    addCancelButton(text = 'Cancel') {
      return this.addButton((button) => button.setButtonText(text))
    }
  }

  class SettingPage {
    containerEl = ownElement(document.createElement('div'), owner)
    display(): void {}
    hide(): void {}
  }

  abstract class SuggestModal<T> extends Modal {
    inputEl = childElement(this.contentEl, 'input')
    resultContainerEl = childElement(
      this.contentEl,
      'div',
      'suggestion-container',
    )
    limit = 100
    private results = new Suggestions<T>(this, this.resultContainerEl)
    constructor(app: App) {
      super(app)
      this.inputEl.setAttribute('aria-label', 'Search')
      owner.registerDomEvent(this.inputEl, 'input', () =>
        this.updateSuggestions(),
      )
      owner.registerDomEvent(this.contentEl, 'keydown', (event) =>
        this.results.keydown(event),
      )
    }
    setPlaceholder(text: string) {
      this.inputEl.placeholder = text
    }
    override onOpen() {
      this.inputEl.focus()
      this.updateSuggestions()
    }
    updateSuggestions() {
      void this.results.update(this.inputEl.value)
    }
    abstract getSuggestions(query: string): T[] | Promise<T[]>
    abstract renderSuggestion(value: T, el: HTMLElement): void
    abstract onChooseSuggestion(
      value: T,
      event: MouseEvent | KeyboardEvent,
    ): void
    selectSuggestion(value: T, event: MouseEvent | KeyboardEvent) {
      this.close()
      observe(this.onChooseSuggestion(value, event))
    }
  }

  abstract class FuzzySuggestModal<T> extends SuggestModal<FuzzyMatch<T>> {
    abstract getItems(): T[]
    abstract getItemText(item: T): string
    abstract onChooseItem(item: T, event: MouseEvent | KeyboardEvent): void
    getSuggestions(query: string) {
      const search = prepareFuzzySearch(query)
      const results: FuzzyMatch<T>[] = []
      for (const item of this.getItems()) {
        const match = search(this.getItemText(item))
        if (match) results.push({ item, match })
      }
      return results.sort((a, b) => b.match.score - a.match.score)
    }
    renderSuggestion({ item }: FuzzyMatch<T>, el: HTMLElement) {
      el.textContent = this.getItemText(item)
    }
    onChooseSuggestion(
      { item }: FuzzyMatch<T>,
      event: MouseEvent | KeyboardEvent,
    ) {
      return this.onChooseItem(item, event)
    }
  }

  abstract class AbstractInputSuggest<T> {
    limit = 100
    private selected?: (item: T, event: MouseEvent | KeyboardEvent) => unknown
    private results: Suggestions<T>
    constructor(
      readonly app: App,
      readonly textInputEl: HTMLElement,
    ) {
      const list = ownElement(document.createElement('div'), owner)
      list.className = 'suggestion-container'
      this.results = new Suggestions<T>(this, list)
      const update = () => {
        textInputEl.after(list)
        void this.results.update(this.getValue())
      }
      owner.registerDomEvent(textInputEl, 'input', update)
      owner.registerDomEvent(textInputEl, 'focus', update)
      owner.registerDomEvent(textInputEl, 'blur', (event) => {
        if (!list.contains(event.relatedTarget as Node | null)) this.close()
      })
      owner.registerDomEvent(textInputEl, 'keydown', (event) => {
        if (event.key === 'Escape') this.close()
        else this.results.keydown(event)
      })
      owner.registerDomEvent(list, 'keydown', (event) =>
        this.results.keydown(event),
      )
    }
    getValue() {
      return this.textInputEl.isContentEditable
        ? this.textInputEl.textContent
        : (this.textInputEl as HTMLInputElement).value
    }
    setValue(value: string) {
      if (this.textInputEl.isContentEditable)
        this.textInputEl.textContent = value
      else (this.textInputEl as HTMLInputElement).value = value
    }
    abstract getSuggestions(query: string): T[] | Promise<T[]>
    abstract renderSuggestion(item: T, el: HTMLElement): void
    selectSuggestion(item: T, event: MouseEvent | KeyboardEvent) {
      this.close()
      observe(this.selected?.(item, event))
    }
    onSelect(
      callback: (item: T, event: MouseEvent | KeyboardEvent) => unknown,
    ) {
      this.selected = callback
      return this
    }
    close() {
      this.results.close()
    }
  }

  class MenuItem {
    title = ''
    icon = ''
    disabled = false
    checked = false
    section = ''
    callback: (event: MouseEvent | KeyboardEvent) => unknown = () => {}
    setTitle(title: string | DocumentFragment): this {
      this.title = typeof title === 'string' ? title : (title.textContent ?? '')
      return this
    }
    setIcon(icon: string | null): this {
      this.icon = icon ?? ''
      return this
    }
    setDisabled(disabled: boolean): this {
      this.disabled = disabled
      return this
    }
    setChecked(checked: boolean | null): this {
      this.checked = checked === true
      return this
    }
    setSection(section: string): this {
      this.section = section
      return this
    }
    onClick(callback: MenuItem['callback']): this {
      this.callback = callback
      return this
    }
  }
  class Menu extends Component {
    private items: (MenuItem | null)[] = []
    private handle: ReturnType<AddonContext['menus']['open']> | null = null
    private hidden: () => unknown = () => {}
    constructor(_app?: App) {
      super()
      owner.addChild(this)
    }
    addItem(callback: (item: MenuItem) => unknown): this {
      const item = new MenuItem()
      callback(item)
      this.items.push(item)
      return this
    }
    addSeparator(): this {
      this.items.push(null)
      return this
    }
    onHide(callback: () => unknown): void {
      this.hidden = callback
    }
    showAtMouseEvent(event: MouseEvent): this {
      return this.showAtPosition({ x: event.clientX, y: event.clientY })
    }
    showAtPosition(position: { x: number; y: number }, doc = document): this {
      if (owner.isUnloaded) throw new Error('This plugin has unloaded.')
      if (doc !== document)
        throw new Error('Menus in other windows are not supported by Hibi.')
      if (this.handle) this.hide()
      closeActiveMenu?.()
      this.load()
      owner.addChild(this)
      let separator = false
      let section = ''
      const items = this.items.flatMap((item, index) => {
        if (!item) {
          separator = true
          return []
        }
        const separatorBefore = separator || section !== item.section
        separator = false
        section = item.section
        const svg = item.icon ? getIcon(item.icon) : null
        return [
          {
            id: String(index),
            label: `${item.checked ? '✓ ' : ''}${item.title}`,
            disabled: item.disabled,
            separatorBefore,
            ...(svg ? { icon: () => <DomMount element={svg} /> } : {}),
            onSelect: async () => {
              try {
                await item.callback(
                  app.lastEvent instanceof KeyboardEvent ||
                    app.lastEvent instanceof MouseEvent
                    ? app.lastEvent
                    : new MouseEvent('click'),
                )
              } finally {
                this.hide()
              }
            },
          },
        ]
      })
      this.handle = hibi.menus.open({
        label: context.name,
        anchor: position,
        items,
      })
      const close = () => {
        this.hide()
      }
      closeActiveMenu = close
      this.register(() => {
        if (closeActiveMenu === close) closeActiveMenu = null
        const handle = this.handle
        this.handle = null
        if (handle) {
          try {
            handle.close()
          } finally {
            observe(this.hidden())
          }
        }
      })
      this.registerDomEvent(
        document,
        'keydown',
        (event) => {
          if (event.key === 'Escape') {
            this.hide()
            event.preventDefault()
            event.stopPropagation()
          }
        },
        true,
      )
      this.registerDomEvent(
        document,
        'pointerdown',
        (event) => {
          const target = event.target
          if (!(target instanceof Element) || !target.closest('[role="menu"]'))
            this.hide()
        },
        true,
      )
      return this
    }
    hide(): this {
      owner.removeChild(this)
      this.unload()
      return this
    }
    close(): void {
      this.hide()
    }
    onHistoryBack(): void {
      this.hide()
    }
  }
  return {
    Notice,
    Modal,
    ConfirmationModal,
    ConfirmationButton,
    AbstractInputSuggest,
    SuggestModal,
    FuzzySuggestModal,
    SettingPage,
    prepareFuzzySearch,
    Menu,
    MenuItem,
    SettingTab,
    PluginSettingTab,
  }
}

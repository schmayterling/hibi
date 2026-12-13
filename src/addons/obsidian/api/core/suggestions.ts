import { reportError } from './events'

export function prepareFuzzySearch(query: string) {
  const needle = query.toLowerCase()
  return (text: string) => {
    const haystack = text.toLowerCase()
    const matches: [number, number][] = []
    let next = 0
    for (const character of needle) {
      const at = haystack.indexOf(character, next)
      if (at < 0) return null
      const last = matches.at(-1)
      next = at + character.length
      if (last && last[1] === at) last[1] = next
      else matches.push([at, next])
    }
    const score = needle.length - next - matches.length
    return { score, matches }
  }
}

export type FuzzyMatch<T> = {
  item: T
  match: NonNullable<ReturnType<ReturnType<typeof prepareFuzzySearch>>>
}

type SuggestionSource<T> = {
  limit: number
  getSuggestions(query: string): T[] | Promise<T[]>
  renderSuggestion(value: T, el: HTMLElement): void
  selectSuggestion(value: T, event: KeyboardEvent | MouseEvent): void
}

export class Suggestions<T> {
  private revision = 0
  constructor(
    private source: SuggestionSource<T>,
    private list: HTMLElement,
  ) {}
  close() {
    this.revision++
    this.list.replaceChildren()
    this.list.hidden = true
  }
  async update(query: string) {
    this.close()
    const revision = this.revision
    try {
      const items = await this.source.getSuggestions(query)
      if (revision !== this.revision) return
      for (const item of items.slice(0, this.source.limit)) {
        const button = this.list.createEl('button', {
          cls: 'suggestion-item',
          type: 'button',
        })
        this.source.renderSuggestion(item, button)
        button.addEventListener('mousedown', (e) => e.preventDefault())
        button.addEventListener('click', (e) =>
          this.source.selectSuggestion(item, e),
        )
      }
      this.list.hidden = !this.list.childElementCount
    } catch (error) {
      if (revision === this.revision) reportError(error)
    }
  }
  keydown(event: KeyboardEvent) {
    if (this.list.hidden || event.isComposing) return
    const buttons = Array.from(this.list.children) as HTMLButtonElement[]
    const index = buttons.findIndex(
      (button) => button === document.activeElement,
    )
    if (event.key === 'Enter' && index === -1) buttons[0]?.click()
    else if (event.key === 'ArrowDown')
      buttons[(index + 1) % buttons.length]?.focus()
    else if (event.key === 'ArrowUp')
      buttons[index <= 0 ? buttons.length - 1 : index - 1]?.focus()
    else return
    event.preventDefault()
  }
}

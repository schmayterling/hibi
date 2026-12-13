import { type DragEvent as ReactDragEvent, useEffect, useState } from 'react'

/** The drag type the tab strip sets, carrying the dragged tab's id. */
const tabDrag = 'application/x-hibi-tab'

/**
 * While a document tab is dragged, the right half of the editor takes it and
 * shows it beside the note on screen, as Split right does.
 */
export function TabSplitDrop({
  onSplit,
  disabled,
}: {
  onSplit: (id: string) => void
  /** Hides the zone while Split right would do nothing; the drag stays tracked. */
  disabled: boolean
}) {
  const [dragging, setDragging] = useState(false)
  const [over, setOver] = useState(false)
  useEffect(() => {
    let active = false
    let source: EventTarget | null = null
    const end = () => {
      if (!active) return
      active = false
      source?.removeEventListener('dragend', end)
      source = null
      setDragging(false)
      setOver(false)
    }
    const start = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes(tabDrag)) return
      active = true
      setDragging(true)
      // A tab closed mid-drag has left the page, so its dragend reaches only
      // the tab itself.
      source?.removeEventListener('dragend', end)
      source = event.target
      source?.addEventListener('dragend', end)
    }
    // macOS can refuse a drag after dragstart and send no dragend at all.
    // Pages get no pointer events during a drag, so the next one ends it.
    const pointerEnds = ['pointermove', 'pointerdown'] as const
    document.addEventListener('dragstart', start)
    for (const type of pointerEnds) document.addEventListener(type, end, true)
    return () => {
      document.removeEventListener('dragstart', start)
      for (const type of pointerEnds)
        document.removeEventListener(type, end, true)
      source?.removeEventListener('dragend', end)
    }
  }, [])
  // A zone hidden while busy shows again unlit, wherever the pointer went.
  useEffect(() => {
    if (disabled) setOver(false)
  }, [disabled])
  if (!dragging || disabled) return null
  const accept = (event: ReactDragEvent) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setOver(true)
  }
  return (
    <div
      className="tab-split-drop"
      data-over={over}
      aria-hidden
      onDragEnter={accept}
      onDragOver={accept}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        const id = event.dataTransfer.getData(tabDrag)
        if (id) onSplit(id)
      }}
    >
      {over && <span className="tab-split-drop-label">Split right</span>}
    </div>
  )
}

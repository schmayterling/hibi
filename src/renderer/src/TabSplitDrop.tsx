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
    const end = () => {
      setDragging(false)
      setOver(false)
    }
    const start = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes(tabDrag)) return
      setDragging(true)
      // A tab closed mid-drag has left the page, so its dragend reaches only
      // the tab itself.
      event.target?.addEventListener('dragend', end, { once: true })
    }
    document.addEventListener('dragstart', start)
    return () => document.removeEventListener('dragstart', start)
  }, [])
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

import { type DragEvent as ReactDragEvent, useEffect, useState } from 'react'

/** The drag type the tab strip sets, carrying the dragged tab's id. */
const tabDrag = 'application/x-hibi-tab'

/**
 * While a document tab is dragged, the right half of the editor takes it and
 * shows it beside the note on screen, as Split right does.
 */
export function TabSplitDrop({ onSplit }: { onSplit: (id: string) => void }) {
  const [dragging, setDragging] = useState(false)
  const [over, setOver] = useState(false)
  useEffect(() => {
    const start = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes(tabDrag)) setDragging(true)
    }
    const end = () => {
      setDragging(false)
      setOver(false)
    }
    // A drag of something else, such as files, is not a tab's.
    const enter = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes(tabDrag)) end()
    }
    // A tab closed mid-drag sends its dragend nowhere. No pointer moves
    // during a drag, so the first one after it ends the zone.
    const ends = ['dragend', 'drop', 'pointermove'] as const
    document.addEventListener('dragstart', start)
    document.addEventListener('dragenter', enter)
    for (const type of ends) document.addEventListener(type, end)
    return () => {
      document.removeEventListener('dragstart', start)
      document.removeEventListener('dragenter', enter)
      for (const type of ends) document.removeEventListener(type, end)
    }
  }, [])
  if (!dragging) return null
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

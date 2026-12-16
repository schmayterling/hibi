import { readFile, writeFile } from 'node:fs/promises'
import { resolveOwn } from './resolve-own.mjs'

// CodeMirror view 6.43 gives the space below a block wrapper's lines, such as
// a code box's scrollbar, to the block after the wrapper. A viewport starting
// at that block does not draw the wrapper, and measuring the block reset that
// space to nothing: the note lost the scrollbar's height until the wrapper was
// drawn again. A block that starts the measured range outside any wrapper now
// keeps the space above it from when it was measured with what precedes it.
const path = resolveOwn('@codemirror/view')
const patches = [
  [
    `                    if (spaceAbove > 0)
                        result.push(-spaceAbove);
                    result.push(height + spaceAbove);`,
    `                    if (spaceAbove > 0)
                        result.push(-spaceAbove);
                    // What precedes the first block is not drawn: its space above is not known.
                    else if (!measureBounds && pos == from && !result.length)
                        result.push(-Infinity);
                    result.push(height + spaceAbove);`,
  ],
  [
    `        let next = measured.heights[measured.index++];
        if (next < 0) {
            this.spaceAbove = -next;`,
    `        let next = measured.heights[measured.index++];
        if (next == -Infinity) {
            next = measured.heights[measured.index++] + this.spaceAbove;
        }
        else if (next < 0) {
            this.spaceAbove = -next;`,
  ],
  [
    `                if (height < 0) {
                    above = -height;`,
    `                if (height < 0) {
                    above = height == -Infinity ? 0 : -height;`,
  ],
  // The bottom of a wrapper (such as a code box's horizontal scrollbar)
  // counts toward the next line. When a virtual gap starts in the wrapper,
  // the scan stops at the gap and would miss the wrapper's bottom edge.
  // If the wrapper covers the whole gap, the next line may be drawn
  // separately for the caret. A new closing fence there may be unmeasured.
  [
    `                if (pos > to)
                    break;
                let child = tile.children[i], end = pos + child.length;`,
    `                let child = tile.children[i], end = pos + child.length;
                if (pos > to) {
                    if (!measureBounds || i != tile.children.length - 1 ||
                        !child.isWidget() || !(child.widget instanceof BlockGapWidget))
                        break;
                    let below = measureBounds.bottom - child.dom.getBoundingClientRect().bottom;
                    if (below <= 0)
                        break;
                    let lastLineStart = this.view.state.doc.lineAt(end).from;
                    for (let wrap = RangeSet.iter(this.blockWrappers, pos); wrap.value && wrap.from <= pos; wrap.next()) {
                        if (tile.wrapper.eq(wrap.value)) {
                            result.wrapsGapEnd = wrap.to >= lastLineStart;
                            spaceAbove += below;
                            break;
                        }
                    }
                    break;
                }`,
  ],
  [
    `        scan(this.tile, 0, null);
        return result;`,
    `        scan(this.tile, 0, null);
        result.spaceBelow = spaceAbove;
        return result;`,
  ],
  // An undrawn wrapper above the first line leaves its measured space in
  // the height map. A drawn wrapper below the last line takes real space
  // in the DOM. Either edge can change without any line changing height.
  [
    `                let heights = vp.from == this.viewport.from ? lineHeights : view.docView.measureVisibleLineHeights(vp);`,
    `                let heights = vp.from == this.viewport.from ? lineHeights : view.docView.measureVisibleLineHeights(vp);
                let above = 0;
                if (vp.from && heights[0] == -Infinity) {
                    let parts = this.lineBlockAt(vp.from).type;
                    if (Array.isArray(parts) && parts[0]._content == SpaceDeco)
                        above = parts[0].height;
                }
                if (above != (vp.spaceAbove || 0) || heights.spaceBelow != (vp.spaceBelow || 0) ||
                    vp.wrapsGapEnd != heights.wrapsGapEnd) {
                    vp.wrapsGapEnd = heights.wrapsGapEnd;
                    vp.spaceAbove = above;
                    vp.spaceBelow = heights.spaceBelow;
                    result |= 2 /* UpdateFlag.Height */;
                }`,
  ],
  // Put missing space into the preceding gap and keep the following gap
  // from counting a visible wrapper's bottom twice. When the wrapper
  // covers the gap, only subtract space measured on the following line.
  [
    `                let height = (vs.lineBlockAt(end).bottom - vs.lineBlockAt(pos).top) / this.view.scaleY;`,
    `                let height = vs.lineBlockAt(end).bottom - vs.lineBlockAt(pos).top;
                let previous = vs.viewports[i - 1];
                let above = next && next.spaceAbove || 0;
                let below = previous && previous.spaceBelow || 0;
                if (previous && previous.wrapsGapEnd)
                    below = Math.min(below, above);
                height += above - below;
                height = Math.max(0, height / this.view.scaleY);`,
  ],
  // A wrapping editor hides the far parts of a line of 20,000 or more
  // characters behind a line gap sized as the wrapped rows they would take.
  // A line styled not to wrap, such as a formatted code line, is one row high
  // however long it is: its gap only added blank space below the line's start,
  // and could keep itself, as its height was most of the line's, so the end of
  // the line could not be scrolled to. Such lines get no gap once measuring
  // finds that the drawn line does not wrap; a gap drawn for one from an
  // estimate goes at that measure. Between measures, a line measured under 8
  // rows high keeps none either: wrapped, a line this long is dozens of rows,
  // and a gap there would only be dropped again at the next measure, which
  // draws the whole line anew on every edit while it is far off screen.
  [
    `            if (structure.total < doubleMargin)
                return;
`,
    `            if (structure.total < doubleMargin)
                return;
            if (wrapping && (mayMeasure ? this.isUnwrapped(line, mayMeasure) : line.height < 8 * this.heightOracle.lineHeight))
                return;
`,
  ],
  [
    `        return gaps;
    }
    gapSize(line, from, to, structure) {`,
    `        return gaps;
    }
    isUnwrapped(line, view) {
        let dom = view.docView.tile.blockTiles((tile, pos) => pos > line.from ? null : pos == line.from && tile.isLine() ? tile.dom : undefined);
        return !!dom && wrappingWhiteSpace.indexOf(getComputedStyle(dom).whiteSpace) < 0;
    }
    gapSize(line, from, to, structure) {`,
  ],
  // The measure loop gives up after its seventh pass, as when a very long
  // wrapped line's gaps move with each new height. It stopped right after
  // measuring, before drawing what that pass found: the view then named text
  // as drawn, and placed gaps, that the page did not have, and anything
  // reading positions in that frame, as the reading place does, read the
  // text a gap's height away. The last pass now draws what it measured
  // before the loop stops.
  [
    `                if (i > 5) {
                    console.warn(this.measureRequests.length
                        ? "Measure loop restarted more than 5 times"
                        : "Viewport failed to stabilize");
                    break;
                }`,
    `                let last = i > 5;
                if (last)
                    console.warn(this.measureRequests.length
                        ? "Measure loop restarted more than 5 times"
                        : "Viewport failed to stabilize");`,
  ],
  [
    `                if (redrawn)
                    this.docView.updateSelection(true);
                if (!update.viewportChanged && this.measureRequests.length == 0) {`,
    `                if (redrawn)
                    this.docView.updateSelection(true);
                if (last)
                    break;
                if (!update.viewportChanged && this.measureRequests.length == 0) {`,
  ],
  // A widget that throws while it draws, as any addon's can, fails the whole
  // update: the text is ahead of the DOM, and redrawing fails the same way
  // after CodeMirror has dropped its old plugins and content, which leaves the
  // view dead. Each widget method now fails alone: the widget shows an empty
  // element or its default, and the failure goes to the exception sink with
  // the context "widget", which is how the app tells the user.
  [
    `    if (handler.length)
        handler[0](exception);
    else if (window.onerror`,
    `    if (handler.length)
        handler[0](exception, context);
    else if (window.onerror`,
  ],
  [
    `function widgetsEq(a, b) {
    return a == b || !!(a && b && a.compare(b));
}`,
    `function logWidgetException(state, exception) {
    if (state)
        logException(state, exception, "widget");
    else
        console.error("widget:", exception);
}
function widgetsEq(a, b) {
    try {
        return a == b || !!(a && b && a.compare(b));
    }
    catch (e) {
        logWidgetException(null, e);
        return false;
    }
}
function widgetHeight(widget) {
    try {
        let height = widget.estimatedHeight;
        return Number.isFinite(height) ? height : -1;
    }
    catch (e) {
        logWidgetException(null, e);
        return -1;
    }
}
function widgetLineBreaks(widget) {
    try {
        let breaks = widget.lineBreaks;
        return Number.isInteger(breaks) && breaks > 0 ? breaks : 0;
    }
    catch (e) {
        logWidgetException(null, e);
        return 0;
    }
}
function widgetIgnoresEvent(widget, event, view) {
    try {
        return widget.ignoreEvent(event);
    }
    catch (e) {
        logWidgetException(view.state, e);
        return true;
    }
}`,
  ],
  [
    `hasHeight() { return this.widget ? this.widget.estimatedHeight > -1 : false; }`,
    `hasHeight() { return this.widget ? widgetHeight(this.widget) > -1 : false; }`,
  ],
  [
    `(this.widget.estimatedHeight >= 5 || this.widget.lineBreaks > 0)`,
    `(widgetHeight(this.widget) >= 5 || widgetLineBreaks(this.widget) > 0)`,
  ],
  [
    `            let height = deco.widget ? deco.widget.estimatedHeight : 0;
            let breaks = deco.widget ? deco.widget.lineBreaks : 0;`,
    `            let height = deco.widget ? widgetHeight(deco.widget) : 0;
            let breaks = deco.widget ? widgetLineBreaks(deco.widget) : 0;`,
  ],
  [
    `        let custom = this.widget.coordsAt(this.dom, pos, side);
        if (custom)`,
    `        let custom = null;
        try {
            custom = this.widget.coordsAt(this.dom, pos, side);
        }
        catch (e) {
            let { root } = this;
            logWidgetException(root && root.view.state, e);
        }
        if (custom)`,
  ],
  [
    `        super.destroy();
        this.widget.destroy(this.dom);`,
    `        let { root } = this;
        super.destroy();
        try {
            this.widget.destroy(this.dom);
        }
        catch (e) {
            logWidgetException(root && root.view.state, e);
        }`,
  ],
  [
    `            dom = widget.toDOM(view);
            if (!widget.editable)
                dom.contentEditable = "false";`,
    `            try {
                dom = widget.toDOM(view);
                if (!dom || dom.nodeType != 1)
                    throw new TypeError("A widget must draw an element.");
                if (!widget.editable)
                    dom.contentEditable = "false";
            }
            catch (e) {
                logWidgetException(view.state, e);
                dom = document.createElement("span");
                dom.contentEditable = "false";
            }`,
  ],
  [
    `                    (pass == 0 ? tile.widget.compare(widget)
                        : tile.widget.constructor == widget.constructor && widget.updateDOM(tile.dom, this.view, tile.widget))) {`,
    `                    (pass == 0 ? widgetsEq(tile.widget, widget)
                        : tile.widget.constructor == widget.constructor && widgetUpdatesDOM(widget, tile, this.view))) {`,
  ],
  [
    `function fallbackRect(tile) {`,
    `function widgetUpdatesDOM(widget, tile, view) {
    try {
        return widget.updateDOM(tile.dom, view, tile.widget);
    }
    catch (e) {
        logWidgetException(view.state, e);
        return false;
    }
}
function fallbackRect(tile) {`,
  ],
  [
    `tile.isWidget() && !tile.isHidden && tile.widget.ignoreEvent(event)))`,
    `tile.isWidget() && !tile.isHidden && widgetIgnoresEvent(tile.widget, event, view)))`,
  ],
  [
    `context && context.isWidget() && context.widget.ignoreEvent(event)) {`,
    `context && context.isWidget() && widgetIgnoresEvent(context.widget, event, view)) {`,
  ],
  // Drawing a mark around a note's first text moves its text node, and Chromium
  // collapses a selection inside it at the start of the line. Soon after focus
  // that looks like the browser placing the selection, so CodeMirror resets it
  // from the editor state, but skips the write when its cached range, which the
  // move did not change, already matches. The next read then took the collapsed
  // selection for the user's: the selected text was lost.
  [
    `            this.view.inputState.lastFocusTime = 0;
            view.docView.updateSelection();
            return false;`,
    `            this.view.inputState.lastFocusTime = 0;
            view.docView.forceSelection = true;
            view.docView.updateSelection();
            return false;`,
  ],
  // A quiet pass after a viewport change still has to anchor the heights
  // measured in the preceding pass. Stopping before that scroll correction
  // briefly moves a restored source view by the newly drawn lines' height.
  [
    `                if (!changed && !this.measureRequests.length && this.viewState.scrollTarget == null)
                    break;`,
    `                if (!changed && !updated && !this.measureRequests.length && this.viewState.scrollTarget == null)
                    break;`,
  ],
]

let source = await readFile(path, 'utf8')
const patched = source
for (const [before, after] of patches)
  if (!source.includes(after)) {
    if (source.split(before).length !== 2)
      throw new Error(
        'CodeMirror view changed. Review the patches in this script before updating it.',
      )
    source = source.replace(before, after)
  }
if (source !== patched) await writeFile(path, source)

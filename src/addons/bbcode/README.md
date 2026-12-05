# BBCode

Enable BBCode in Settings → Addons to edit `.bbcode` and `.bbc` files. Side-by-side view shows a live preview. The toolbar inserts BBCode for emphasis, quotes, lists, code, links, and images. Choose **Export HTML** to save the preview.

Supported tags are `[b]`, `[i]`, `[u]`, `[s]` or `[strike]`, `[color]`, `[size]`, `[url]`, `[email]`, `[img]`, `[quote]`, `[code]`, `[c]`, `[pre]`, `[list]` with `[*]`, `[ul]` and `[ol]` with `[li]` or `[*]`, `[table]` with `[tr]`, `[th]`, and `[td]`, `[center]` or `[centre]`, `[left]`, `[right]`, `[heading]`, `[notice]`, `[spoiler]`, `[box]`, and `[spoilerbox]`. `[ul]` and `[ol]` take either `[li]` items or `[*]` items, not both. In `[list]`, `[ul]` and `[ol]`, a line that starts with `*` also starts an item. Other forum-specific tags appear as plain text.

`[size]` takes a percentage from 30 to 200, as on osu!, or `tiny`, `small`, `normal`, or `large`. Smaller numbers are tenths of the normal size, so `[size=15]` is one and a half times as large. A `[spoiler]` stays covered until you point at it or select it. As on osu!, colored text inside it still shows its color. A `[box=Name]` opens when you click its name.

Local images use paths relative to a saved document. HTTPS images download from their website and show again offline, as they do in Markdown notes.

```bbcode
[b]Hello[/b]
[url=https://example.com]Visit the site[/url]
```

## Credits

Parsing uses [BBob](https://github.com/JiLiZART/BBob), licensed under MIT.

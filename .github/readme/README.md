# The README's pictures

`logo.png` is the app icon with round corners. The screenshots show made-up data, never a real account: they come from
`pnpm demo`, and the same pages are taken in each language and each theme, into `en/` (for `README.md`) and `zh-CN/` (for
`README.zh-CN.md`). GitHub shows the one that fits the reader's theme.

```bash
pnpm demo --ios                # English
pnpm demo --ios --lang zh-CN   # Chinese
pnpm demo --clean              # when done: deletes the demo's data
```

| Files | Page | State |
|---|---|---|
| `home-*.webp` | Gooko's conversation on the Mac | As it opens, scrolled to the end: from the evening's request to the last reply |
| `coding-*.webp` | The task "Fix Safari export" on the Mac | The panel beside it on Changes, and the work opened under "Worked for 36m": what the assistant said, with a line of steps under each |
| `tasks-*.webp` | Inbox on the Mac | The first filter, For you |
| `ios-*.webp` | Assistants, Gooko's conversation and Tasks on the iPhone | As they open, Tasks by status |
| `map-*.webp` | How the pieces fit | Drawn by `frame.html` itself |

All of them stand on one ground, the one beside the app's first-run page: `frame.html` draws it, with the window or the
phones around the screenshots (its first lines say how). It is 1440 px wide, 912 px high (the map 600 px), taken at 2x and
saved as WebP. The window's page is taken at 1280 × 752, also at 2x. The demo's story starts over each time, times
included, so take the pictures soon after, those of the Mac and of the iPhone in the same minute: both say how long ago
something was.

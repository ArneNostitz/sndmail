# snd.anydaysomething.com

Built with the [scroll-craft](https://github.com/nateherkai/scroll-craft) skill (MIT). `public/scrollcraft.js` and
`.css` are its engine, unedited. Self-authored, not interviewed. The request was "make a homepage", then "use the
scrollcraft and make it really nice, with features list etc". It also has to satisfy Google's review: say what the
app does, say how Google data is used, link the privacy policy on the same domain.

- **Tell someone:** it's the site that is an inbox, and by the time you've read it, it's empty.
- **Must believe:** my mail stays with me, and this app gets it out of my way.
- **Action:** ask to hear when it is out. There is no public download yet; change `#get` when there is.
- **Grammar:** live surface. The page is the app's window and each email shows real screenshots of the app.
- **Signature move:** scrolling reads and archives ten emails, one per feature. The arrow keys and E work as in the app.
- **World:** overcast sky that clears as the inbox does, in the blue of the logo.

| Part | Feeling | Cause |
|---|---|---|
| sndmail | Recognition | An inbox, ten unread, plain promise |
| One window | Trust | The real app, sidebar and all |
| Clean-up | Relief | Nine newsletters move to Trash, with undo |
| Labels, Tasks | Delight | A task ticks itself off; a line ties it to its sentence |
| Always on | Surprise | The login code is already copied |
| People, Chat view, Your addresses | Clarity | One person, one thread, all their files |
| Keyboard | Play | Keys that work on the page, and one being changed |
| **Inbox empty** | **Release, the peak** | The window goes, the logo's two halves fly in and join |
| Features, Google, ask | Trust, then intent | Plain lists, one straight line, an email to send |

Every feature named on the page exists in the app. Check them against `src/constants/helpContent.ts` when it changes.
`page.js` holds the tour. Each feature is a small film (`data-play` on the figure): a pointer moves to
the real button and clicks it, then the next screenshot shows. The coordinates are places in the picture, printed by
`shots/final.js` as `MARK` lines (minus the crop's origin in `shots/crop.py`). When the visitor does nothing, a "Scroll"
button appears. With reduced motion the films wait for "Play". Below 540px of height, or without JavaScript, everything is laid out as a normal page.

The logo is the app icon's own shape (`public/brand/sndmail-opening-animation.svg`), never redrawn or respaced.

`public/shots/` are real screenshots, double resolution, of the app at fix 056 running in Chromium with made-up mail
(all addresses end in `.example`). `shots/` here holds the scripts: `npx vite --port 1420` in the repo root, then
`DSF=2 bash all.sh` and `python3 crop.py`. The macOS notification on "Always on" is drawn, with the app's own wording.

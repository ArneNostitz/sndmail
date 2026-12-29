# snd.anydaysomething.com

Built with the [scroll-craft](https://github.com/nateherkai/scroll-craft) skill (MIT). `public/scrollcraft.js` and
`.css` are its engine, unedited. Self-authored, not interviewed. The request was "make a homepage", then "use the
scrollcraft and make it really nice, with features list etc". It also has to satisfy Google's review: say what the
app does, say how Google data is used, link the privacy policy on the same domain.

- **Tell someone:** it's the site that is an inbox, and by the time you've read it, it's empty.
- **Must believe:** my mail stays with me, and this app gets it out of my way.
- **Action:** ask to hear when it is out. There is no public download yet; change `#get` when there is.
- **Grammar:** live surface. The page is the app's window with labelled sample mail, not a picture of it.
- **Signature move:** scrolling reads and archives seven emails, one per feature. J, K and E work as in the app.
- **World:** overcast sky that clears as the inbox does, in the blue of the logo.

| Part | Feeling | Cause |
|---|---|---|
| sndmail | Recognition | An inbox, seven unread, plain promise |
| Keyboard | Play | Keys that work on the page |
| Tasks | Delight | A line ties the sentence to the task |
| Login codes | Relief | The code is there, and copied |
| Conversations | Clarity | One person, one thread |
| Search | Surprise | Found without the right words |
| Protection | Caution | The link turns red |
| **Inbox empty** | **Release, the peak** | The window goes, the logo's two halves fly off |
| Features, Google, ask | Trust, then intent | Plain lists, one straight line, an email to send |

Every feature named on the page exists in the app. Check them against `src/constants/helpContent.ts` when it changes.
`page.js` holds the tour. Below 540px of height, or without JavaScript, everything is laid out as a normal page.

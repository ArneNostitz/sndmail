# Mac App Store

`APPSTORE_PROFILE=… npm run build:appstore` makes the signed `.pkg`
(`scripts/build-appstore.mjs`, Cargo feature `app-store`, `VITE_APP_STORE`).
It uploads nothing. Every upload needs a new fix number.

## What the store version leaves out

| Left out | Why | Instead |
| --- | --- | --- |
| Background mail helper | A sandboxed helper needs its own app group and data location | The app keeps receiving mail while its window is closed; quitting it stops mail |
| Things sync | Scripting another app needs an exception from Apple | Reminders and Todoist |
| Obsidian sync, own downloads folder | The sandbox forgets a picked folder when the app quits | Downloads; ⌘-click still asks for a folder |
| macOS Quick Look | `qlmanage` cannot read the app's files | The in-app preview |
| Web inspector | Uses private WebKit calls (guideline 2.5.1) | |
| Intel Macs | No Intel library for semantic search | |

The store version keeps its data in its own container and starts empty. It has
the same bundle ID as the directly installed app, so installing one replaces the
other in `/Applications`.

`npm run build:appstore -- --trial` makes a sandboxed copy to try on this Mac. It is
called "sndmail TEST", has its own ID and data, and says so along the bottom of
its window. Ask before opening one on somebody's screen.

## Before a public release

- **Google.** The store build has no Google client of its own. Everybody creates
  one with the guide in "Add account" (G-Man, 2026-12-29), so no Google
  verification is needed. Google's Personal mode fits one account and shows no
  warning; several accounts need an External, published client.
- **An IMAP mailbox for Apple's reviewer** with some mail in it (guideline 2.1).
  Not Gmail: the reviewer would have to create a Google client first.
- **Encryption question** in App Store Connect: the app uses HTTPS/TLS and
  encrypts saved passwords on the Mac with AES-256-GCM.

## Store page

**Name:** sndmail · **Subtitle:** Fast, private email for Mac ·
**Category:** Productivity · **Price:** Free

**Description**

> sndmail is an email app for people who want to get through their inbox quickly
> and keep their mail to themselves.
>
> It talks to your mail provider directly. There is no sndmail server, no
> tracking and no advertising. Your mail is stored on your Mac.
>
> - iCloud, Outlook, Yahoo, Fastmail and any IMAP mailbox, in one inbox
> - Gmail and Google Calendar, after a guided setup of your own free Google access key
> - New mail arrives when it reaches the server
> - Keyboard shortcuts for everything, including Gmail and Apple Mail layouts
> - Turn any part of an email into a task, and sync tasks with Reminders or Todoist
> - Read all emails from one sender as a single conversation
> - Search that finds words and meaning, on your Mac
> - Snooze, schedule, undo, mail rules and labels
> - Blocks remote images and warns about suspicious links
> - Optional AI for summaries and replies, with your own key or a model on your Mac

**Keywords:** email,mail,inbox,imap,client,tasks,snooze,shortcuts,privacy,productivity

**Privacy policy:** https://sndmail.anydaysomething.com/privacy ·
**Support:** https://sndmail.anydaysomething.com

**App privacy:** Data Not Collected. Mail goes only to the providers the user
sets up, never to the developer.

**Notes for the reviewer**

> sndmail is an email client. Please add the mailbox from the sign-in
> information with "Add account", "Other mail account (IMAP/SMTP)".
>
> Gmail works too, but asks each user to create their own free Google access key,
> because sndmail has no server. The app guides them through it.
>
> Incoming network connections: Google sign-in opens in the browser and returns
> to a temporary port on this Mac (127.0.0.1:17248). Nothing else listens.
>
> Closing the window leaves sndmail in the menu bar so that mail keeps arriving.
> The Dock icon or "Show sndmail" in the menu bar brings it back, "Quit" ends it.
>
> AI features are off until the user saves their own key for Anthropic, OpenAI or
> Google and agrees to share email text with that company.
>
> Reminders access is only requested when the user turns on task sync.

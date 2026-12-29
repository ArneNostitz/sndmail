# Google verification: draft application

For the OAuth project `sndmail-515000`. Nothing here has been submitted.

## App

- **Home page:** https://sndmail.anydaysomething.com · **Privacy policy:** `/privacy` on the same domain
- The domain has to be verified in Google Search Console by an owner or editor of the project.
- **What it does:** sndmail is a desktop email and calendar app for the Mac. It
  connects from the user's computer straight to Gmail and Google Calendar, and
  keeps mail and sign-in tokens only on that computer. The developer runs no
  server that receives, stores or passes on Google user data. If the user sets
  up an AI provider with their own key, the app sends the text they ask about
  from their computer to that provider.

## Scopes

| Scope | Reason |
| --- | --- |
| `https://mail.google.com/` | Email client: read, search, send, label, archive and permanently delete mail on the user's command. IMAP access is needed so that new mail is announced at once (IMAP IDLE), and Google offers IMAP only with this scope. |
| `gmail.settings.basic` | List and add the user's send-as addresses, so replies go out from the address that was written to. |
| `calendar.events` | Show, create and change events in the app's calendar. |
| `calendar.readonly` | List the user's calendars, so they can choose which to show. |
| `userinfo.email`, `userinfo.profile` | Name the mailbox in the account list. |

`gmail.readonly`, `gmail.modify`, `gmail.send` and `gmail.labels` are requested
today as well, but `https://mail.google.com/` already covers them. Google asks
for the fewest scopes possible, so remove them from `GMAIL_SCOPES`
(`src/services/gmail/auth.ts`) before applying, and check what the app does with
the granted scopes of existing accounts.

## Video

One unlisted recording, in English, with the browser's address bar visible:

1. Start sndmail, Add account, Sign in with Google. Show the consent screen with the client ID and every scope.
2. Read, search, label, archive and permanently delete a mail. Send one.
3. Let a new mail arrive while the app is open.
4. Reply from a send-as address, and show the list in Settings.
5. Open the calendar, choose a calendar, create and change an event.
6. Remove the account.

Use a test mailbox: everything in it will be visible to Google.

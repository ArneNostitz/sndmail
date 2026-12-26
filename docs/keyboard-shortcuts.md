# Keyboard Shortcuts

sndmail is designed to be used entirely from the keyboard. All shortcuts are customizable in Settings.

## Navigation

| Key | Action |
|-----|--------|
| `j` / `k` | Next / previous thread |
| `o` or `Enter` | Open thread |
| `Escape` | Close composer / clear selection / deselect |
| `g` then `i` | Go to Inbox |
| `g` then `s` | Go to Starred |
| `g` then `t` | Go to Sent |
| `g` then `d` | Go to Drafts |
| `g` then `p` | Go to Primary |
| `g` then `u` | Go to Updates |
| `g` then `o` | Go to Promotions |
| `g` then `c` | Go to Social |
| `g` then `n` | Go to Newsletters |
| `g` then `k` | Go to Tasks |
| `g` then `a` | Go to Attachments |

## Actions

| Key | Action |
|-----|--------|
| `c` | Compose new email |
| `r` | Reply |
| `a` | Reply all |
| `f` | Forward |
| `e` | Archive |
| `s` | Star / unstar |
| `p` | Pin / unpin |
| `m` | Mute / unmute thread |
| `#`, `Backspace` or `Delete` | Trash the newest email (permanent delete if already in trash) |
| `⌥ Delete` | Trash the whole conversation |
| `Ctrl+Z` | Undo the last archive, move, delete or spam report (for 8 seconds) |
| `!` | Spam / not spam |
| `u` | Unsubscribe |
| `t` | Create task from email (AI) |
| `v` | Move to folder/label |
| `l` | Label (keeps the mail where it is) |
| `Ctrl+Enter` | Send email |
| `Shift+↓` / `Shift+↑` | Extend or shrink the selection by one thread |
| `Ctrl+A` | Select all threads |
| `Ctrl+Shift+A` | Select all from current position |

## In-thread

| Key | Action |
|-----|--------|
| `↓` (Arrow Down) | Next message in thread |
| `↑` (Arrow Up) | Previous message in thread |

## App

| Key | Action |
|-----|--------|
| `Ctrl+K` (`⌘K` on macOS) | Search mail |
| `Ctrl+Shift+P` (`⌘⇧P` on macOS) | Command palette |
| `?` | Keyboard shortcuts help |
| `i` | Ask Inbox (AI) |
| `F5` | Sync current folder |
| `Ctrl+Shift+E` | Toggle sidebar |

## Multi-select

- **Cmd+click** (Ctrl+click on Windows and Linux) selects or unselects one thread; the open thread counts as selected
- **Shift+↓ / Shift+↑** grows or shrinks the selection from the open or last selected thread
- A plain **click** clears the selection and opens that thread
- **Shift+click** to select a range
- All keyboard actions (archive, trash, star, etc.) apply to the entire selection

## Two-key sequences

sndmail supports Vim-style two-key sequences. Press the first key, then the second within 1 second:

- `g` starts the sequences in the table above; the Gmail preset adds `*` then `a` to select all
- If the second key isn't pressed in time, the sequence resets

## Customization

All shortcuts can be changed in **Settings > Shortcuts**:

- **Presets** -- start from sndMail's keys, Gmail's or Apple Mail's. The tables above list sndMail's. An action the other app has no key for keeps sndMail's.
- **Several per action** -- press **+** next to an action to add another shortcut, **x** to remove one. Press `g` (or `*`) and a second key to record a two-key shortcut.
- **No duplicates** -- a shortcut belongs to one action. Recording one that is taken names the action that has it and offers to move it.

The preset and your changes to it are persisted to the local database and restored on startup. Shortcut definitions live in `src/constants/shortcuts.ts`, the presets in `src/constants/shortcutPresets.ts`.

# Privacy policy: Lag Fix for Google AI Studio™

*Effective December 15, 2026.*

Lag Fix for Google AI Studio™ ("the extension") is a browser extension that removes typing lag in long Google AI Studio chats. It doesn't collect, transmit, sell or share any data.

## What the extension stores, and where

Everything stays in your browser's own extension storage, on your device:

| What | Where | Why |
|---|---|---|
| Your settings (box size, "Enter sends", hide older turns…) | `storage.sync` | So they stay after a restart. If you sign in to your browser and sync extensions, **your browser** (Google, Mozilla, Opera…) may sync them between your devices. The extension's author never receives them. |
| Unsent text you type in the fast compose box (drafts), keyed by the chat's address | `storage.local` | So a draft comes back after a reload or a chat switch. At most 100 drafts and 6 MB are kept, each for up to 60 days, then they're deleted. |
| An id for the current browser session | `storage.session` | To tell whether the tab that left a draft is still open. Deleted when the browser closes. |

Uninstalling the extension deletes all of it.

## What it doesn't do

- It makes **no network requests** of its own. There are no analytics, no tracking and no remote code.
- It doesn't read your chats, prompts or replies, except to move the text you type into AI Studio's own box when you send, which is what AI Studio does with it anyway.
- If you turn on **Block live token counting**, the browser blocks AI Studio's `CountTokens` requests to Google. The extension doesn't see their contents.

## Where it runs

Only on `https://aistudio.google.com/*`.

## Permissions

- **storage:** settings and drafts, as above.
- **scripting:** to start the extension in AI Studio tabs that are already open when it's installed or updated.
- **declarativeNetRequest:** only for the optional token-count blocking.
- **Access to aistudio.google.com:** the only site the extension works on.

## Contact

Questions: open an issue at https://github.com/TomWick69/aistudio_lag_fix/issues

## Trademarks

Google AI Studio is a trademark of Google LLC. This extension is not made by, affiliated with or endorsed by Google.

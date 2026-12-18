# Privacy policy: Lag Fix for Google AI Studio™

*Effective December 15, 2026. Updated for version 1.7.1.*

Lag Fix for Google AI Studio™ ("the extension") is a browser extension that removes typing lag in long Google AI Studio chats. It doesn't collect, transmit, sell or share any data.

## What the extension stores, and where

Everything stays in your browser, on your device:

| What | Where | Why |
|---|---|---|
| Your settings (box size, "Enter sends", hide older turns…) | `storage.sync` | So they stay after a restart. If you sign in to your browser and sync extensions, **your browser** (Google, Mozilla, Opera…) may sync them between your devices. The extension's author never receives them. |
| Unsent text you type in the fast compose box (drafts), keyed by the chat's address | `storage.local` | So a draft comes back after a reload or a chat switch. At most 100 drafts and 6 MB are kept, each for up to 60 days, then they're deleted. |
| An id for the current browser session | `storage.session` | To tell whether the tab that left a draft is still open. Deleted when the browser closes. |
| Ids for the tab (`asfTab`, `asfTabOf`, `asfSessOf`) | The AI Studio tab's own `sessionStorage` | So each new-chat tab keeps its own draft, also after a reload. Random ids and the browser's tab and session ids, never any text. Deleted when the tab closes. |

Uninstalling the extension deletes everything in the extension's storage. The tab ids go away when the tab closes.

**Private (incognito) windows:** if you allow the extension there, drafts typed in a private window are kept only in that tab's memory. They're never written to storage or disk, never shown in a normal window, and are gone when the tab closes or reloads.

The extension also reads one optional switch, `asfDebug`, from AI Studio's `localStorage`. You set it yourself in the browser console to turn on debug logging; the extension never writes it.

## What it doesn't do

- It makes **no network requests** of its own. There are no analytics, no tracking and no remote code.
- It doesn't collect your chats, prompts or replies. It reads them only on your device, for these purposes:
  - It moves the text you type into AI Studio's own box when you send, which is what AI Studio does with it anyway. Text that appears in AI Studio's own box (dictation, for example) is moved into the fast box and kept as a draft.
  - When you open a link to a piece of text in a chat (`#:~:text=…`) with **Hide older turns** on, it searches the chat's text in memory for that piece, so the turn holding it can be shown. Nothing is stored or sent.
- If you turn on **Block live token counting**, the browser blocks AI Studio's `CountTokens` requests to Google. The extension doesn't see their contents.

## Where it runs

Only on `https://aistudio.google.com/*`.

## Permissions

- **storage:** settings and drafts, as above.
- **scripting:** to start the extension in AI Studio tabs that are already open when it's installed, updated, or restored after a browser restart (keeping any text you were typing), and for the popup's **Start it in this tab** button.
- **declarativeNetRequest:** only for the optional token-count blocking.
- **Access to aistudio.google.com:** the only site the extension works on.

## Contact

Questions: open an issue at https://github.com/TomWick69/aistudio_lag_fix/issues

## Trademarks

Google AI Studio is a trademark of Google LLC. Use of this trademark is subject to Google Permissions. This extension is not made by, affiliated with or endorsed by Google.

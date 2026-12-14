# AI Studio Lag Fix

A browser extension that removes the typing lag in long [Google AI Studio](https://aistudio.google.com) chats.

When a chat gets long (often 100k+ tokens), every keystroke in AI Studio's prompt box can take hundreds of milliseconds. This extension gives you a **fast compose box** that sits exactly over AI Studio's text area, looks the same, and stays instant however long the chat is. AI Studio's own toolbar (attach, Tools, mic, Run…) keeps working as usual.

Works in **Chrome, Edge, Brave, Opera / Opera GX** and other Chromium browsers, and in **Firefox, Zen** and other Firefox-based browsers.

---

## Why AI Studio lags

AI Studio renders the whole conversation at once. It doesn't virtualize the chat list. On a long chat, each keystroke in the prompt box sets off:

1. **Layout of the whole page.** The browser redoes style and layout for the entire conversation, including messages you can't see. [One measurement](https://discuss.ai.google.dev/t/why-long-ai-studio-chats-lag-when-you-type-i-measured-it-and-a-fix/212459) found a median of **363 ms per keystroke** in a 58-turn chat.
2. **Angular change detection over the whole app.** It runs on every input event.
3. **A debounced `CountTokens` request.** It sends the whole conversation to count tokens, then re-renders.

Community reports on the same problem: [2M DOM nodes](https://discuss.ai.google.dev/t/long-conversation-cause-the-page-being-very-slow-18k-js-executions-plus-2m-dom-nodes-after-the-page-is-loaded-the-screenshot-on-reply/71696), [token-count requests per keystroke](https://discuss.ai.google.dev/t/bug-high-frequency-token-calculations-cause-input-lag/111967), [freezes at ~350k tokens](https://discuss.ai.google.dev/t/ai-studio-ui-freezes-crashes-at-350k-tokens-dom-rendering-issue/119697).

## How this fixes it

- **Fast compose box.** You type in an editor that lives in its own tiny `<iframe>`. Keystrokes there never reach AI Studio's page, so none of the three costs above happens while you type. When you send, the text is handed to AI Studio once and its own Run button is pressed.
- **Off-screen messages skip rendering.** CSS `content-visibility: auto` on chat turns means the browser skips layout and paint for messages that aren't on screen. They stay in the page, so Ctrl+F still finds them in Chromium browsers. This also helps AI Studio's own box and makes long chats open faster. See [Limitations](#limitations) for the trade-offs.
- **Optional: hide older messages.** Takes all but the last N turns out of rendering. They stay in the chat and in the model's context.
- **Optional: block live token counting.** For when you type in AI Studio's own box.

## Install

### Chrome, Edge, Brave, Opera / Opera GX

1. Download the latest `aistudio-lag-fix-chrome-v*.zip` from Releases and unzip it. Or build it yourself; see [Development](#development).
2. Open `chrome://extensions` (or `edge://extensions`, `opera://extensions`, …).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the unzipped folder, or `dist/chrome` if you built it.
5. Reload any open AI Studio tabs.

### Firefox, Zen, LibreWolf

Firefox-based browsers only keep **signed** extensions installed, unless your browser allows unsigned ones.

- **Try it now (until restart):** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and select `manifest.json` inside the unzipped `.xpi` or `dist/firefox`.
- **Keep it installed (Zen, Firefox Developer Edition / Nightly / ESR, LibreWolf):**
  1. In `about:config`, set `xpinstall.signatures.required` to `false`.
  2. In `about:addons`, click ⚙ → **Install Add-on From File…** and pick `aistudio-lag-fix-firefox-v*.xpi`.

  Tested in Zen 1.26b. Regular Firefox release builds ignore this setting. Needs Firefox 140 or newer (ESR 140 included).

## Using it

In a long chat (16+ turns by default), clicking, typing or pasting in AI Studio's prompt box opens the fast compose box in the same spot. Its placeholder starts with **"Fast compose"** so you can tell it's active. Anything you had already typed carries over.

| Action | How |
|---|---|
| Send | AI Studio's **Run** button, or `Ctrl+Enter` (`Cmd+Enter` on a Mac). Optionally `Enter` (see Settings) |
| Hide / show the fast box | `Esc` hides it · `Alt+Q` or the ✎ button toggles it |
| Move on to AI Studio's toolbar | `Tab` / `Shift+Tab` |
| Resize | Drag the box's top edge · double-click the edge to reset |
| More options | **⋯** in the top-right corner of the box (on hover): switch to AI Studio's box, reset size, hide |

`Alt+Q` is the key labeled Q on your keyboard. `AltGr+Q` (`@` on German keyboards) and `Option+Q` on a Mac still type their characters.

Also:
- **Drafts are saved per chat**, locally in your browser, and come back after a reload.
- **It won't press Stop for you.** If you send while the model is still responding, your text is kept and you're told to wait. Clicking AI Studio's Stop button yourself still works.
- **Each chat keeps its own draft** when you switch chats. Text you type in a new chat right after the first send stays when the chat gets its own URL.
- **Dictation keeps working.** Text that AI Studio puts into its own box, from the mic for example, moves into the fast box once you pause, without being split or repeated.
- **Files pasted into or dragged onto the box go to AI Studio**, as if the box weren't there. You can also use AI Studio's **+** button.
- **The box grows upward** as you type more, just like AI Studio's. With attachments above the text, AI Studio's card grows with it, so they stay in view.
- **Compare mode:** the fast box covers whichever prompt box you click, and sends with that box's Run button.
- **Each new-chat tab keeps its own draft.** A draft left in a new chat by a tab you closed comes back in the next new chat you open.
- **The ✎ button moves aside** if something clickable, like AI Studio's chat minimap, is under it.
- **Drafts are never lost to a failed send.** If Run can't be pressed, or you switch chats while sending, the text comes back or is kept as that chat's draft.

### Settings (toolbar icon)

| Setting | Default | |
|---|---|---|
| Fast compose box | on | When clicking AI Studio's box opens it: *in long chats*, *always* or *never*, plus what counts as long (turns, or page elements: big code replies add many) |
| Enter sends | off | `Enter` sends and `Shift+Enter` starts a new line, as with AI Studio's own setting |
| Box size | match AI Studio | Width, height, max height before scrolling, text size, Reset |
| Skip rendering off-screen turns | on | `content-visibility: auto` on `ms-chat-turn` |
| Hide older turns | off | Keep only the last N turns on screen. Each of your messages and each reply is one turn |
| Block live token counting | off | Blocks requests whose URL contains `CountTokens`, including token counts for attachments; the token counter goes stale. Stays on across browser restarts and extension updates |
| This tab | | Shows what the extension found on the page, which helps when AI Studio changes |

## Privacy

- **Nothing leaves your browser.** The extension makes no network requests, has no analytics and collects no data.
- **What it stores:** settings in `chrome.storage.sync`, and unsent drafts in `chrome.storage.local`, keyed by chat URL. Only the 100 most recent drafts are kept, for up to 60 days.
- **Where it runs:** only on `https://aistudio.google.com/*`, and the fast box only on chat pages (`/prompts/…`).
- **Permissions:**
  - `storage`, for settings and drafts.
  - `declarativeNetRequest`, only for the optional token-count blocking.
  - No host permissions: the content script is declared for AI Studio only, and blocking needs none.
  - No `tabs` permission. The background script reads only tab ids, to tell whether the tab that left a new-chat draft is still open.

## Limitations

- **It depends on AI Studio's page structure.** AI Studio changes its UI from time to time, so the extension has fallbacks that don't rely on exact names or on English:
  - Chat turns are `ms-chat-turn`. If that tag disappears, they're found by layout: the stack of same-tag elements above the prompt box.
  - The prompt box is found by known selectors, then as the lowest wide text box on the page.
  - The Run button is found by its markup (`ms-run-button`, `.run-button`) before its label. In a non-English UI, Stop is recognized because its label differs from the idle Run label.
  - Colors are read in any CSS format, and semi-transparent backgrounds are blended, so the box always matches and stays opaque.

  If the box still stops lining up, open the popup on a chat: **This tab** shows what was found. Look for `NOT FOUND`, `Chat turns found: 0`, or `found by layout`. Then see [Troubleshooting](#troubleshooting).
- **Run can look greyed out while you type in the fast box.** AI Studio can't see that text until you send, so it thinks its box is empty. Clicking Run still sends.
- **Skipping off-screen rendering has trade-offs.** If you notice any of these, turn **Skip rendering off-screen turns** off in the popup:
  - Turns you haven't scrolled to are sized as an estimate until they're first shown, so the scrollbar can shift a little when you scroll up through a long chat for the first time.
  - Each turn clips anything drawn outside its own box, and `position: fixed` inside a turn is relative to the turn. AI Studio's menus and dialogs aren't affected, because they live outside the turns.
  - Firefox's find-in-page may not find text in turns that haven't been on screen yet. Chromium browsers find it.
- **Hiding older turns removes them from Ctrl+F.** Skipping off-screen rendering doesn't.

## Troubleshooting

- **The box doesn't appear or doesn't line up.** Refresh the tab after installing or updating. Then check **This tab** in the popup.
- **Debug log:** run `localStorage.asfDebug = 1` in the AI Studio tab's DevTools console and reload.
- **Selectors to update** are near the top of [`extension/content.js`](extension/content.js):
  - `PROMPT_SPECIFIC` and `PROMPT_GENERIC`
  - `RUN_MARKUP` and `RUN_SELECTORS`
  - `TURN_TAG` (if **This tab** says turns were `found by layout`, AI Studio renamed it)

## Development

Requires Node 22.2+.

```sh
npm install          # dev dependency: Puppeteer (for tests only)
npm run build        # → dist/chrome, dist/firefox, and the .zip / .xpi packages
npm test             # build + end-to-end tests in Chrome
npm run test:firefox # end-to-end tests in Firefox
```

Tests load the built extension into a real browser and drive a mock AI Studio page served at `https://aistudio.google.com/`. The mock uses the same strict CSP and Trusted Types as the real site. It comes in several layouts, including a redesigned, German-language one, to test the fallbacks, compare mode, and a page that isn't a chat. Screenshots go to `test/shots/`. The popup's tests run in Chrome only, because Firefox automation can't open extension pages. Firefox gives script-made paste events an empty clipboard, so the paste tests also run in Chrome only.

To use a specific browser binary, set `CHROME_PATH` or `FIREFOX_PATH`. For example, point `FIREFOX_PATH` at `zen.exe` to test in Zen. Otherwise Puppeteer's own browsers are used; install them with `npx puppeteer browsers install chrome` and `npx puppeteer browsers install firefox`.

```
extension/          the extension itself (load this folder unpacked while developing)
  manifest.json     one MV3 manifest for both browser families
  content.js        fast compose box, page tweaks, diagnostics
  content.css       content-visibility rules and the box's styles
  background.js     keeps token-count blocking on across updates; tells drafts which tabs are open
  popup.html/.js    settings
  rules.json        optional CountTokens blocking rule
  icons/
scripts/build.mjs   dependency-free build: copies, adjusts the manifest per browser, zips
test/               end-to-end tests and the mock page
```

**Publishing to the Firefox add-ons site:** change `browser_specific_settings.gecko.id` in `manifest.json` to an ID you own, such as `aistudio-lag-fix@your-domain`, before submitting.

### How the code stays fast

- **It never touches the main page while you type.** Every keystroke stays inside the iframe. The box's position is measured only when it opens, on window resize, or when AI Studio's box or the column it sits in changes size.
- **No Angular change detection from the extension.** The script runs in the extension's isolated world, so its listeners and timers aren't patched by the page's `zone.js`.
- **One layout per keystroke.** Plain typing can only make the text taller, so a single `scrollHeight` read is enough. Pastes, deletions and resizes get a full re-measure.
- **Little work while a reply streams in.** The scroll listener ignores the chat list scrolling, and the hidden-turns sweep only runs when that feature is on. Window resizes are batched to one re-measure per frame, and the status toast is placed from known geometry instead of reading the page's layout.
- **Constructed stylesheets.** The extension never uses `innerHTML` or `<style>` tags in the page, so it works under AI Studio's Trusted Types and strict CSP.

## License

[MIT](LICENSE)

# Lag Fix for Google AI Studio™

<img src="extension/icons/icon.svg" width="96" align="right" alt="">

A browser extension that removes the typing lag in long [Google AI Studio](https://aistudio.google.com) chats. (Repository: `aistudio-lag-fix`.)

When a chat gets long (often 100k+ tokens), every keystroke in AI Studio's prompt box can take hundreds of milliseconds. This extension gives you a **fast compose box** that sits exactly over AI Studio's text area, looks the same, and stays instant however long the chat is. AI Studio's own toolbar (attach, Tools, mic, Run…) keeps working as usual.

Works in **Chrome, Edge, Brave, Opera / Opera GX** and other Chromium browsers, in **Firefox, Zen** and other Firefox-based browsers, and in **Firefox for Android**.

*Google AI Studio is a trademark of Google LLC. This extension is not made by, affiliated with or endorsed by Google.*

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
- **Optional: hide older messages.** Takes all but the last N turns out of the page entirely, so the browser does no work for them at all. They stay in the chat and in the model's context. Jumping to one with AI Studio's chat navigation, a link, or Ctrl+F brings it back, with the turns after it.
- **Smoother streaming replies.** While a reply streams in, the browser only works on the turns you can see. See [Streaming](#streaming) for measurements.
- **Optional: block live token counting.** For when you type in AI Studio's own box.

## Install

### Chrome, Edge, Brave, Opera / Opera GX

1. Download the latest `aistudio-lag-fix-chrome-v*.zip` from Releases and unzip it. Or build it yourself; see [Development](#development).
2. Open `chrome://extensions` (or `edge://extensions`, `opera://extensions`, …).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the unzipped folder, or `dist/chrome` if you built it. Pick the folder that has `manifest.json` in it, not the repository's root.

AI Studio tabs that are already open start using it at once, with no refresh, also after you update or reload the extension. Text typed in the fast box carries over.

**Opera / Opera GX:** AI Studio is on google.com, and Opera keeps extensions away from Google search sites unless you allow it. If the ✎ button never appears, open `opera://extensions`, click **Details** on Lag Fix for Google AI Studio™, and turn on **Allow access to search page results**.

### Firefox for Android

Install it from addons.mozilla.org once it's listed there (Firefox for Android only installs add-ons from there). To try a build before that, on a phone connected over USB with USB debugging on: `npx web-ext run --target=firefox-android --source-dir dist/firefox` (see [Mozilla's guide](https://extensionworkshop.com/documentation/develop/developing-extensions-for-firefox-for-android/)).

On a touchscreen, tapping AI Studio's prompt box opens the fast box, ⋯ is always shown, and the ✎ button toggles the box (there's no `Alt+Q`). Settings are kept on the phone: Firefox for Android doesn't sync extension settings.

### Firefox, Zen, LibreWolf

Firefox-based browsers only keep **signed** extensions installed, unless your browser allows unsigned ones.

- **Try it now (until restart):** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and select `manifest.json` inside the unzipped `.xpi` or `dist/firefox`.
- **Keep it installed (Zen, Firefox Developer Edition / Nightly / ESR, LibreWolf):**
  1. In `about:config`, set `xpinstall.signatures.required` to `false`.
  2. In `about:addons`, click ⚙ → **Install Add-on From File…** and pick `aistudio-lag-fix-firefox-v*.xpi`.

  Tested in Zen 1.26b. Regular Firefox release builds ignore this setting. Needs Firefox 140 or newer (ESR 140 included).

**Allow it on AI Studio.** Firefox lets you choose which sites an extension may run on, and may not allow `aistudio.google.com` by itself. If the toolbar icon shows a red **!**, click it and then **Allow on aistudio.google.com**. Or: click the puzzle-piece (Extensions) button, then the ⚙ next to Lag Fix for Google AI Studio™, and choose **Always Allow on aistudio.google.com**.

## Using it

In a long chat (16+ turns, or a page of 40,000+ elements, by default), clicking, typing or pasting in AI Studio's prompt box opens the fast compose box in the same spot. In a short chat it doesn't, since AI Studio's own box is fast there: press `Alt+Q` or click ✎ to open it anyway, or set **Fast compose box** to *always*. Its placeholder starts with **"Fast compose"** so you can tell it's active. Anything you had already typed carries over.

| Action | How |
|---|---|
| Send | AI Studio's **Run** button, or `Ctrl+Enter` (`Cmd+Enter` on a Mac). Optionally `Enter` (see Settings) |
| Hide / show the fast box | `Esc` hides it · `Alt+Q` (`Ctrl+Option+Q` on a Mac) or the ✎ button toggles it |
| Move on to the box's ⋯ button, then AI Studio's toolbar | `Tab` / `Shift+Tab` |
| Resize | Drag the box's top edge · double-click the edge to reset |
| More options | **⋯** in the top-right corner of the box (on hover): switch to AI Studio's box, reset size, hide |

`Alt+Q` is the key labeled Q on your keyboard. `AltGr+Q` (`@` on German keyboards) and `Option+Q` on a Mac (`œ`) still type their characters.

Also:
- **Drafts are saved per chat**, locally in your browser, and come back after a reload. In a private (incognito) window they're kept only while the tab is open, never written to disk.
- **It won't press Stop for you.** If you send while the model is still responding, your text is kept and you're told to wait. Clicking AI Studio's Stop button yourself still works.
- **Each chat keeps its own draft** when you switch chats. Text you type in a new chat right after the first send stays when the chat gets its own URL.
- **Dictation keeps working.** Text that AI Studio puts into its own box, from the mic for example, moves into the fast box once you pause, without being split or repeated.
- **Files pasted into or dragged onto the box go to AI Studio**, as if the box weren't there. You can also use AI Studio's **+** button. Cells copied from a spreadsheet are pasted as text, without the picture of them that spreadsheets also copy.
- **The box grows upward** as you type more, just like AI Studio's. With attachments above the text, AI Studio's card grows with it, so they stay in view.
- **Compare mode:** the fast box covers whichever prompt box you click, sends with that box's Run button, and keeps each box's text separate.
- **Each new-chat tab keeps its own draft.** A draft left in a new chat by a tab you closed comes back in the next new chat you open.
- **The ✎ button moves aside** if something clickable, like AI Studio's chat minimap, is under it.
- **Hidden older turns are still in reach.** Click a dot in AI Studio's chat navigation, follow a link, or search with Ctrl+F (`Cmd+F`, F3), and the hidden turn appears with every turn after it. The pill at the top says how many are still hidden and offers **Show all**. Switching chats hides them again.
- **Drafts are never lost to a failed send.** If Run can't be pressed, or you switch chats while sending, the text comes back or is kept as that chat's draft.

### Settings (toolbar icon)

| Setting | Default | |
|---|---|---|
| Fast compose box | on | When clicking AI Studio's box opens it: *in long chats*, *always* or *never*, plus what counts as long (turns, or page elements: big code replies add many) |
| Enter sends | off | `Enter` sends and `Shift+Enter` starts a new line, as with AI Studio's own setting |
| Box size | match AI Studio | Width, height, max height before scrolling, text size, Reset |
| Skip rendering off-screen turns | on | `content-visibility: auto` on `ms-chat-turn`; in Firefox, turns far off-screen are also frozen |
| Hide older turns | off | Keep only the last N turns on screen. Each of your messages and each reply is one turn. Jumping to a hidden turn, or finding text in it, shows it again |
| Block live token counting | off | Blocks AI Studio's `CountTokens` requests to Google, including token counts for attachments; the token counter goes stale. Stays on across browser restarts and extension updates |
| This tab | | How many turns are hidden, and how many the browser is skipping because they're off-screen. Also what the extension found on the page, which helps when AI Studio changes |

## Privacy

Full policy: [PRIVACY.md](PRIVACY.md).

- **Nothing leaves your browser.** The extension makes no network requests, has no analytics and collects no data.
- **What it stores:** settings in `chrome.storage.sync`, and unsent drafts in `chrome.storage.local`, keyed by chat URL. Only the 100 most recent drafts are kept, for up to 60 days. Drafts typed in a private window are kept in memory only, never in storage.
- **On AI Studio's page:** three tab ids in the tab's `sessionStorage` (`asfTab`, `asfTabOf`, `asfSessOf`), so each new-chat tab keeps its own draft. They're random or browser tab ids, never text, and go away when the tab closes.
- **Where it runs:** only on `https://aistudio.google.com/*`, and the fast box only on chat pages (`/prompts/…`).
- **One small script runs in the page's own world** ([`extension/page.js`](extension/page.js)), so it can see when something scrolls to a hidden turn. It reads nothing else and sends nothing anywhere.
- **Permissions:**
  - `storage`, for settings and drafts.
  - `scripting`, to start the extension in AI Studio tabs already open when it's installed, updated, or restored after a browser restart.
  - `declarativeNetRequest`, only for the optional token-count blocking.
  - Access to `https://aistudio.google.com/*` only.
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
- **Hidden turns are found by find in page when you open it from the keyboard** (`Ctrl+F`, `Cmd+F`, `F3`). Hidden turns are kept out of the page until then, because keeping them findable all the time costs layout work on every change. If you open find from the browser's menu instead, the extension can't tell, and hidden turns aren't searched: open it with the keyboard, or click **Show all**.
- **Jumping to a hidden turn depends on how AI Studio's navigation scrolls.** Anything that scrolls with `scrollIntoView`, as AI Studio, links and most table-of-contents scripts do, works. Other scrolling is covered when AI Studio's navigation (`ms-prompt-scrollbar`) has one item per turn; otherwise the turns are shown from a little before the likely one.
- **Skipping off-screen rendering is applied by a style rule**, so it can't be turned on for some turns and off for others: the trade-offs above apply to every turn. It works with any extension or userstyle that changes how turns look, but one that relies on drawing outside a turn's box, such as a shadow or a badge hanging over the edge, gets clipped. Turn the setting off if you use one.
- **Blocking token counting also blocks the count for files.** When **Block live token counting** is on, AI Studio can't show how many tokens an attachment uses, and may show an old total. Sending isn't affected.
- **No fast box over a dialog.** Prompt boxes inside dialogs, drawers and side panels, such as System Instructions, are left alone.
- **In Firefox and Zen, turns far off-screen are frozen** (see [Streaming](#streaming)). Their text comes back before you scroll to it, and while find in page is open from the keyboard (`Ctrl+F`, `F3`, `/`). If you open find from the browser's menu, or select all and copy, text in frozen turns is left out: scroll to it, or turn off **Skip rendering off-screen turns**.

## Streaming

`npm run bench` streams a reply into a mock chat of 500 turns (about 51,000 elements, with code blocks) and measures the style and layout work each chunk forces. AI Studio's own JavaScript isn't part of the mock, since the extension can't change it. Two cases: chunks that only add text, and chunks that also change a class on the chat that a style rule depends on, so the browser has to restyle every turn. Medians of 3 runs, 5 s each, 30 ms between chunks, on the development PC:

| Chrome | adds text | restyles the chat | frames over 50 ms (restyle) |
|---|---|---|---|
| No extension | 0.8 ms | 78.1 ms | 36 (3.6 s of long tasks in 5 s) |
| Extension, defaults | 0.6 ms | 3.1 ms | 0 |
| Extension, hide older turns | 0.3 ms | 2.2 ms | 0 |

| Firefox | adds text | restyles the chat | frames over 50 ms (restyle) |
|---|---|---|---|
| No extension | 2 ms | 30 ms | 2 |
| Extension, defaults | 1 ms | 2 ms | 0 |
| Extension, hide older turns | 0 ms | 2 ms | 0 |

Lower is better in every column. Firefox restyles off-screen turns even when it skips drawing them, so there the extension also *freezes* turns far off-screen: each keeps its height, and its contents are taken out of the page until it comes within 1.5 screens of view. Before 1.5.0, the defaults didn't help Firefox in the restyle case (about 90 ms either way).

Firefox measures time in whole milliseconds. Numbers vary from run to run, so compare within one table.

## Troubleshooting

- **The ✎ button or the box doesn't appear.**
  - Click the toolbar icon. If it shows **Allow on aistudio.google.com**, the browser hasn't given the extension the site: click it (Firefox, Zen).
  - **This tab** says when the box opens by itself (**Fast box opens:**). By default that's only in long chats: in a short one, press `Alt+Q` or click ✎.
  - If the popup says the extension isn't running in the tab, click **Start it in this tab**. In Opera / Opera GX, turn on **Allow access to search page results** for the extension (see [Install](#install)).
  - Check that only one copy of the extension is loaded on your extensions page. An old unpacked copy pointing at a different folder can fail to load, or fight the new one.
  - Other extensions that change AI Studio's prompt box can get in the way. Try with them turned off.
- **The box doesn't line up.** Check **This tab** in the popup.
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
npm run icons        # after changing extension/icons/icon.svg: the PNGs, and the store images in store/
npm test             # build + end-to-end tests in Chrome
npm run test:firefox # end-to-end tests in Firefox
npm run bench        # streaming benchmark in Chrome (bench:firefox for Firefox); see Streaming
```

Tests load the built extension into a real browser and drive a mock AI Studio page served at `https://aistudio.google.com/`. The mock uses the same strict CSP and Trusted Types as the real site. It comes in several layouts, including a redesigned, German-language one, to test the fallbacks, compare mode, and a page that isn't a chat. Screenshots go to `test/shots/`. The popup's tests run in Chrome only, because Firefox automation can't open extension pages. In Firefox, the hidden-turns tests run on a copy of the build that hides older turns by default. Firefox gives script-made paste events an empty clipboard, so the paste tests also run in Chrome only. So do the tests of drafts in storage, and of the extension reloading under an open tab. `ONLY=fixes node test/e2e.mjs chrome` runs just the checks added for 1.5.0, for trying them on older code.

To use a specific browser binary, set `CHROME_PATH` or `FIREFOX_PATH`. For example, point `FIREFOX_PATH` at `zen.exe` to test in Zen. Otherwise Puppeteer's own browsers are used; install them with `npx puppeteer browsers install chrome` and `npx puppeteer browsers install firefox`.

```
extension/          the extension itself (load this folder unpacked while developing)
  manifest.json     one MV3 manifest for both browser families
  content.js        fast compose box, page tweaks, diagnostics
  page.js           runs in the page's own world: tells content.js when something scrolls to a hidden turn
  content.css       content-visibility rules and the box's styles
  background.js     keeps token-count blocking on across updates; starts the extension in tabs already open;
                    tells drafts which tabs are open; shows a ! when the browser hasn't allowed the site
  popup.html/.js    settings
  rules.json        optional CountTokens blocking rule
  icons/
scripts/build.mjs   dependency-free build: copies, adjusts the manifest per browser, zips
test/               end-to-end tests, the streaming benchmark, and the mock page
```

**Publishing:** see [store/README.md](store/README.md): the steps, and text ready to paste into the Chrome Web Store and addons.mozilla.org forms. The Firefox ID (`browser_specific_settings.gecko.id`) is `aistudio-lag-fix@tomwick69`; it must never change once published.

### How the code stays fast

- **It never touches the main page while you type.** Every keystroke stays inside the iframe. The box's position is measured only when it opens, on window resize, or when AI Studio's box or the column it sits in changes size.
- **No Angular change detection from the extension.** The script runs in the extension's isolated world, so its listeners and timers aren't patched by the page's `zone.js`.
- **One layout per keystroke.** Plain typing can only make the text taller, so a single `scrollHeight` read is enough. Pastes, deletions and resizes get a full re-measure.
- **Little work while a reply streams in.** The scroll listener ignores the chat list scrolling, and the hidden-turns sweep only runs when that feature is on.
- **Hidden turns cost nothing.** They're `display: none`, so the browser has no style, layout or IntersectionObserver work for them. Only while find in page may be open do they get a box find can search: zero size, out of the flow, its contents never drawn. `page.js` adds one attribute check per `scrollIntoView` call and no listeners.
- **Popup counts are taken when you open the popup**, not tracked. Off-screen turns are counted with `checkVisibility({ contentVisibilityAuto: true })`, which doesn't make the browser style what it skips. Window resizes are batched to one re-measure per frame, and the status toast is placed from known geometry instead of reading the page's layout.
- **Constructed stylesheets.** The extension never uses `innerHTML` or `<style>` tags in the page, so it works under AI Studio's Trusted Types and strict CSP.

## License

[MIT](LICENSE)

# Changelog

## 1.7.1

- **Restored tabs after a browser restart:** the background script now also starts the extension in open AI Studio tabs on browser startup (`runtime.onStartup`), when a restored or snoozed tab finishes loading (`tabs.onUpdated`), and when you switch to a restored tab (`tabs.onActivated`). Previously, Opera GX (unpacked) and Firefox / Zen could restore an AI Studio tab without running the content script until you manually refreshed it or clicked **Start it in this tab**. Concurrent start calls on the same tab now share a single run.
- **Multi-account URLs:** chat pages under `/u/<n>/prompts/…` are now recognized alongside `/prompts/…` and `/app/prompts/…`.

## 1.7.0

Fixes everything found in a bug hunt of 1.6.0 before store publication (18 bugs, store-review risks, and smaller items).

**Drafts**

- **Tabs that load together as the browser starts get the same session id.** They used to race and get different ones, so a new chat could take, and delete, the draft of a tab that was still open.
- **A reopened tab keeps its own draft.** A new-chat tab reopened with Ctrl+Shift+T or restored after a restart used to be mistaken for a duplicated tab: it got a new id and took another tab's draft. Now only a copy of a tab that is still open gets a new id. A new chat's draft is also re-saved with the tab's current ids as soon as it loads, and the background script never hands a new chat the draft of a tab that's open.
- **Private (incognito) windows save nothing to disk.** Drafts typed there are kept in the tab's memory only (they survive chat switches, not a reload), and are never offered to a normal window's new chat.
- **Compare mode, switching boxes while a send is in flight:** a sent prompt no longer stays behind as the first box's draft, and a failed send's text goes back to the box it came from, not the one you switched to.
- **Compare mode, extension updated while you type in the second box:** that text is no longer lost.
- **The same short prompt typed again** in AI Studio's box right after sending it (`yes`, `continue`) is now taken into the fast box, instead of being ignored for 15 seconds.
- **Text you type that happens to end your saved draft** is no longer deleted in the first 8 seconds after a page load. That cleanup is now only for text an earlier copy of the extension put back.
- All new-chat addresses share one draft, so passing from one to another (`/prompts` → `/prompts/new_chat`) keeps it.

**Firefox and Zen**

- **Frozen turns keep their height in a flex layout.** In a chat column laid out with flexbox, frozen turns shrank to their padding, which moved the scrollbar and the scroll position.
- **Hide older turns and freezing don't overlap.** Turns hidden by "Hide older turns" are thawed, so the popup no longer counts them as both hidden and skipped, and **Show all** shows them at once.
- **Jumping to a frozen turn works after an update in an open tab.** `page.js` from before 1.5.0 blocked the newer one, which thaws frozen turns. Copies of `page.js` now hand over to newer ones.

**The box**

- **A hidden Run button is no longer picked** over the visible Run or Stop (and a dialog's Cancel button is never taken for Stop).
- **The ⋯ menu and the status message stay on screen** when the box is tall enough to reach the top of the window.
- **Clicking in the box closes the ⋯ menu.** Esc on ⋯ or ↑ hides the box, as in the editor.
- **⋯ no longer covers text** when AI Studio's Run button isn't found (the box floats with its own ↑), or on touchscreens.
- **Phones:** the box stays above the on-screen keyboard, and the resize handle is easier to grab.
- **No layout work every 3 s while a reply streams in** with the box closed.

**Popup**

- **Fits a phone's screen** (Firefox for Android shows it as a page).
- **Without access to the site, This tab says so,** instead of "Open an AI Studio chat in this tab". **Start it in this tab** also works when the browser shows the popup in a tab. After **Allow on aistudio.google.com**, the confirmation shows for a moment.
- The box size settings are greyed out while the fast compose box is off.

**Store and docs**

- `PRIVACY.md` lists the tab ids kept in the page's `sessionStorage`, the debug switch, private windows, and the local search for links to text. The store texts explain `page.js`, Firefox's `wrappedJSObject`/`cloneInto`, and the `scripting` permission more fully, and carry Google's trademark attribution.

## 1.6.0

Ready for the Chrome Web Store and addons.mozilla.org, and for Firefox for Android.

- **New name: Lag Fix for Google AI Studio™.** Store rules don't allow a Google trademark as an extension's name, only "for …". The description says it isn't made by or affiliated with Google.
- **New logo** (a prompt box with a lightning bolt; no Google-like marks), rendered to every icon size by `npm run icons` (`scripts/icons.mjs`), which also makes the store's promo images in `store/`.
- **Firefox for Android.** The manifest declares it (`gecko_android`, Firefox 142+, the first Android version that supports the data-collection declaration). On touchscreens, ⋯ always shows and is bigger, menu items are easier to tap, and the resize handle is visible. Tapping AI Studio's box already opened the fast box.
- **Permanent Firefox add-on ID:** `aistudio-lag-fix@tomwick69`. An unsigned install of an earlier version (ID `aistudio-lag-fix@local`) counts as a different add-on: remove it before installing this one.
- **Privacy policy** (`PRIVACY.md`), and `store/README.md`: the publishing steps and the text for both stores' forms. The README's permissions list is up to date (`scripting`, site access).
- `npx web-ext lint`: 0 errors, 0 warnings.
- **Tests:** touchscreen checks on a phone-sized page in Chrome and Firefox (121 in Chrome, 101 in Firefox).

## 1.5.0

Fixes everything found in an audit of 1.4.0, and the box not showing up in Opera GX and Firefox / Zen.

**Faster in Firefox and Zen**

- **Off-screen turns are frozen.** Firefox skips drawing off-screen turns but still restyles them, so with the default settings the extension didn't help Firefox when a style change hit the whole chat while a reply streamed in (about 90 ms a chunk, with or without it). Now turns far off-screen keep their height and have their contents taken out of the page until they're within 1.5 screens of view: 30 ms → 2 ms a chunk on 500 turns, with no stutters. Scrolling, jumping to a turn and find in page (from the keyboard) still work. Chrome already skips styling off-screen turns, so it's Firefox only.
- **Firefox is told apart from Chrome correctly.** Chrome now also has the `browser` object the extension used to detect Firefox, so Firefox-only behavior (`/` and `'` opening find) also ran in Chrome.

**The box shows up**

- **Open tabs start using the extension at once.** Chromium browsers (Chrome, Opera, Edge, …) don't add an extension to tabs that are already open when it's installed, updated or reloaded. The old copy in the tab then turned itself off, so there was no ✎ and no box until you refreshed. Now the background script starts it in every open AI Studio tab, and the new copy takes over from the old one with the text you were typing.
- **Firefox and Zen: the site permission.** Firefox may not let an extension run on a site until you allow it, and 1.3.0 had dropped the line that asks for it. It's back, and if the site still isn't allowed, the toolbar icon shows a red **!** and the popup offers **Allow on aistudio.google.com**.
- **The popup says why.** **This tab** now says when the box opens by itself (by default only in long chats), and on an AI Studio tab where the extension isn't running it offers **Start it in this tab**, with a hint about Opera's **Allow access to search page results** switch.

**Sending**

- Run and Stop swapped in as new buttons (as Angular does) no longer leave the box clicking a detached button.
- In a non-English AI Studio, Run is recognized even when it's enabled before the box ever saw it idle (a file attached first), and by its icon or shortcut hint. The learned label is forgotten when the page language changes.
- Text that had only just landed in AI Studio's box (dictation) is sent along, not left behind.
- If Run can't be pressed and AI Studio's own shortcut sends, text typed meanwhile is kept, and the sent text doesn't come back as a draft.
- **Switch to AI Studio's box** waits while a send is in progress.

**Typing and dictation**

- After a send, a new utterance that starts like the last one isn't cut short; a dictation revision replaces the last piece instead of adding to it.
- Closing and reopening the box quickly takes new text from AI Studio's box each time.
- Typing over a selection in AI Studio's auto-focused box replaces the selection.
- IME and dead-key input in AI Studio's box finishes composing before the box opens.
- On touch screens, tapping AI Studio's box opens the fast box.
- `Tab` goes to the box's ⋯ button, then AI Studio's toolbar.
- On a Mac, the toggle is `Ctrl+Option+Q` (`Option+Q` types `œ`), and the tooltips say `Cmd+Enter`.
- Cells pasted from a spreadsheet arrive as text, not as a picture attachment.

**Drafts**

- After a new chat sends, going to an existing chat within 30 s no longer puts the new chat's text over that chat's draft.
- Compare mode keeps a separate draft for each prompt box.
- A duplicated or restored tab gets its own new-chat draft instead of sharing the original's.
- Two new-chat tabs opening at once can't both take a draft a closed tab left behind.
- Drafts are kept under 6 MB in all; when storage is full, the oldest are dropped and the save is tried again.

**Layout**

- A System Instructions box, or any prompt box in a dialog, drawer or side panel, is left alone.
- A card with a max-height or a hidden overflow, or that would push Run out of view, isn't grown: the box covers the chips instead, as before 1.3.1.
- An empty slot above the text isn't taken for an attachment.
- A text area with `box-sizing: content-box` no longer makes the card grow too tall.
- A card with a transparent border gets a visible border on a narrower box.
- A cancelled file drag gives the box the pointer back at once.
- The ✎ button appears in place at once, and stays clear of AI Studio's chat navigation.
- Box heights below 40 px in the popup mean *match AI Studio*; resizing by dragging stays within the window.

**Hidden turns**

- An early turn AI Studio re-renders is hidden again.
- Showing turns keeps the scroll position when more get hidden at the same time.
- Find mode ends on a click in the fast box, and when the find bar is closed.
- `Ctrl+F` is recognized on non-Latin and Dvorak layouts by the character it types, and Firefox's `/` and `'` quick find count.
- A link to text in a hidden turn (`#:~:text=`) shows that turn.
- A right-click on AI Studio's navigation no longer shows hidden turns.

**Other**

- Token-count blocking matches only AI Studio's `CountTokens` requests to Google.
- The popup's number boxes take `0` as their lowest value, not the default.
- **This tab** (diagnostics) no longer changes anything on the page.
- The build keeps `dist/chrome` and `dist/firefox` in place, so a browser that has them loaded unpacked doesn't lose them.

**Tests:** checks for all of this (118 in Chrome, 99 in Firefox), with new mock layouts: a System Instructions box, a card with a max-height, an empty slot, a content-box text area, a transparent border, and no prompt box. In Chrome they also reload the extension under an open tab. On 1.4.0, 17 of the 21 new checks in `ONLY=fixes` fail.

## 1.4.0

Hidden turns stay in reach, the popup counts what's hidden and skipped, and streaming was measured.

- **Jumping to a hidden turn shows it.** With **Hide older turns** on, clicking a dot in AI Studio's chat navigation, following a link, or another script's table of contents used to scroll nowhere. Now the turn appears, with every turn after it, and the scroll lands on it. A small script in the page's own world (`page.js`) sees `scrollIntoView` calls on hidden turns. A click on AI Studio's navigation (`ms-prompt-scrollbar`) also shows the turn before AI Studio scrolls, for navigation that scrolls some other way. Switching chats hides them again, and the pill still offers **Show all**.
- **Ctrl+F finds text in hidden turns.** Hidden turns get `hidden="until-found"`. When find matches text in one, the browser fires `beforematch`, and the turn appears with the ones after it. This works when find is opened with `Ctrl+F`, `Cmd+F` or `F3`, in Chrome and in Firefox 139+.
- **Hidden turns cost nothing.** They're `display: none`, as before, except while find may be open. Then they get a zero-size box, out of the flow, whose contents are never drawn, so find can search them. No IntersectionObserver sees them in either state, so AI Studio won't render them as if they were on screen.
- **The popup counts hidden and skipped turns.** **This tab** shows how many turns are hidden, and how many the browser is skipping because they're off-screen. They're counted when the popup opens, with a check that doesn't make the browser style what it skips. A plain check took 117 ms on 500 turns; this one takes under 1 ms.
- **Streaming benchmark** (`npm run bench`). It streams a reply into a 500-turn mock chat and measures the style and layout each chunk forces. In Chrome, when each chunk restyles the chat, that drops from 80 ms per chunk (44 visible stutters in 5 s) to 4 ms with the defaults and 2 ms with older turns hidden (no stutters). In Firefox, skipping off-screen turns doesn't save styling, but hiding older turns does: 30 ms to 2 ms. See the README's Streaming section.
- **Fixed in Firefox:** scrolling to something inside a turn that had only just been shown didn't move. The turn is now drawn at once, for a moment.
- **Tests:** new checks for all of this, in Chrome and Firefox (90 in Chrome, 76 in Firefox). In Firefox, they run on a copy of the build that hides older turns by default, since Firefox automation can't open the popup. On 1.3.1, ten of the new checks fail.

## 1.3.1

Fixes the issues 1.3.0 left open.

- **Attachments stay in view as the box grows.** Before, the box grew over attachment chips above the text. Now AI Studio's own card grows upward with it, as it does when you type there, and pushes them up. This costs AI Studio a layout only when the box's height changes, never per keystroke. If the card can't grow, the box covers the chips as before, and the "Attachments hidden · show" tab appears.
- **Compare mode works.** With two prompt boxes side by side, the fast box covers the one you click and sends with that box's Run button. Before, it always covered the first one.
- **Each new-chat tab keeps its own draft.** Before, two tabs on a new chat shared one draft and overwrote each other's. A draft left by a closed tab still comes back in the next new chat you open. The background script tells whether a tab is still open from tab ids alone, with no new permissions.
- **The ✎ button moves out of the way** of AI Studio's chat minimap, or anything else clickable under it. It tries further in from the edge, then beside the prompt card, then higher up.
- **No notch at the bottom corner.** When Run sits beside the text, with no toolbar below, the box now reaches the card's rounded bottom edge. Before, the card's corner showed under it as a step.
- **Tests:** new checks for each of these, in a compare-mode page and a page with a minimap (75 in Chrome, 63 in Firefox). On 1.3.0, the four new layout checks fail.

## 1.3.0

Fixes from a full audit of 1.2.0.

**Typing and keys**
- **Fixed: typing "@" on a German keyboard (AltGr+Q) closed the fast box.** Alt+Q now follows the key labeled Q, and leaves AltGr+Q and the Mac's Option+Q alone.
- **Fixed: after Esc or Alt+Q, focus stayed in the hidden box**, so Alt+Q couldn't bring it back.
- **Ctrl+V, IME input (Chinese, Japanese, Korean) and dead keys** in AI Studio's auto-focused box now go to the fast box too. A typed key goes in at the caret, not at the end.
- **Tab and Shift+Tab** move on to AI Studio's toolbar instead of leaving the page.
- **New setting: Enter sends** (Shift+Enter for a new line).

**Files and dictation**
- **Fixed: dropping a file on the box could replace the editor with the file.** Files dragged onto the box now reach AI Studio as if the box weren't there.
- **Fixed in Firefox and Zen: pasted and dropped files reached AI Studio without the files.**
- **Fixed: dictation was split into lines every second, and could repeat itself.** Text from AI Studio's box is now taken once it stops changing, and text that only repeats what was already taken isn't added again.

**Sending and drafts**
- **Fixed: a send that never pressed Run lost the text.** The draft is kept until Run is really pressed. If Run can't be pressed, the text comes back to the box. A Ctrl+Enter fallback uses Cmd on a Mac.
- **Fixed: switching chats while sending could press Run in the other chat.** The send stops, and the text becomes the first chat's draft.
- **Fixed: switching chats took up to a second to notice.** During that second, typing went to the old chat's draft. Chat switches are now seen at once, and a draft that loads after you've started typing is kept too.
- **Drafts are saved right away** when you leave or hide the tab. Only the newest 100 are kept, for 60 days. If saving fails, you're told.

**Look and layout**
- **Fixed: opening a sidebar left the box out of place for up to a second.**
- **Fixed: a narrower box let AI Studio's placeholder show at its sides**, and a wider box had no side borders. AI Studio's placeholder is now hidden while the box covers it, and a box of a different width draws its own border.
- **Fixed: changing the width didn't re-wrap the text** until you typed.
- **A tab, "Attachments hidden · show",** appears when the box grows over attachment chips.
- **Colors like `oklch()` and `lab()` are converted by math.** Before, reading them through a canvas gave wrong colors in LibreWolf and Brave.
- **Theme switches** made through attributes or on AI Studio's app element are noticed too.
- **The ✎ button, pill, menu and toast now sit below AI Studio's dialogs.**

**AI Studio's pages and buttons**
- **Fixed: on pages that aren't chats (library, API keys…), lists could be taken for chat turns**, and could be hidden by "Hide older turns". The fast box, ✎ button and layout detection now run on chat pages only, and the box closes when you leave the chats.
- **Fixed: a "Stop dictation" or "Cancel upload" button could be taken for Run.** Run's markup now always wins over labels.
- **Fixed: in a non-English UI, Stop could be pressed** when Run's idle label wasn't known yet. Sending now waits.
- **Fixed: a system-instructions box could be taken for the prompt box.** Generic matches now prefer the lowest box on the page, and localized "system" labels are recognized.

**Extension and popup**
- **The style sheet is injected at `document_start`**, so it applies from the first paint in Firefox too.
- **"Block live token counting" stays on after updates.** A small background script reapplies it, and the popup shows an error if it can't change it.
- **No host permissions.** The minimum Firefox version is now 140, which matches `data_collection_permissions`.
- **After the extension is updated or removed,** open tabs get AI Studio's page back, with any unsent text in AI Studio's own box. They no longer keep a box that can't save.
- **Popup:**
  - Dropdowns are readable in dark mode.
  - Sub-options grey out when their feature is off.
  - Every setting updates live.
  - The "page elements" threshold can be changed.
  - A new chat no longer shows a false "selector may be outdated" warning.
- **"Reset box size" in the ⋯ menu also resets the max height**, like the popup's. Dragging and the popup slider share the same range.
- **The packages no longer include the unused icon source.**

**Tests**
- **New end-to-end tests:**
  - Keys: AltGr+Q, Alt+Q, Tab, Enter to send.
  - Files: drag-and-drop and paste.
  - Sending: Run failing, switching chats while typing.
  - Text: dictation, switching back to AI Studio's box.
  - Look: sidebar shifts, oklch colors, theme switches, width re-wrap.
  - Pages that aren't chats.
  - Real CountTokens blocking.
- **Totals:** 67 checks in Chrome, 55 in Firefox.

## 1.2.0

- **Keeps working when AI Studio changes its page.**
  - If `ms-chat-turn` is renamed, chat turns are found by layout, so off-screen skipping, hiding older turns and long-chat detection keep working.
  - The Run button is found by its markup before its label, so non-English UIs work.
  - In those UIs, Stop is recognized because its label differs from the idle Run label.
- **The placeholder no longer has an emoji.** It reads "Fast compose · …".
- **Fixed: AI Studio's Stop button couldn't be clicked** while the fast box had text in it.
- **Fixed: switching chats moved one chat's draft into the other** and overwrote that chat's own draft.
- **Fixed: on a semi-transparent input card the fast box was see-through**, so AI Studio's own placeholder could show through it. Backgrounds are now blended to a solid color, and colors in any CSS format (such as `oklch()`) are understood.
- **Fixed: if the model started responding just as you sent**, your text now comes back to the fast box instead of staying in AI Studio's hidden box.
- **Fixed: "Hide older turns" missed turns** that AI Studio re-rendered without the count changing.
- **Fixed: a setting removed from storage** now goes back to its default instead of breaking.
- **The box, ✎ button and pill update when the theme switches** between light and dark.
- **Less layout work:**
  - Window resizes are batched to one per frame.
  - The status toast no longer makes the page lay itself out on each keystroke.
- **The popup's This tab** shows when turns were found by layout, and when Run is in its Stop state.

## 1.1.0

- **The fast compose box covers only AI Studio's text area.** AI Studio's toolbar (attach, Tools, mic, Run…) stays visible and usable.
- **AI Studio's Run button sends** the fast box's text. `Ctrl+Enter` still works.
- **The placeholder now says "⚡ Fast compose"**, so you can tell when the fast box is active.
- **Text AI Studio puts into its own box moves into the fast box**, for example from dictation.
- **Off-screen turns skip rendering from the first paint**, which also helps long chats open faster.
- **Faster typing.** About 3× fewer layout passes per keystroke in large prompts.
- **Less background work while replies stream in.**
- **More reliable detection of AI Studio's prompt box and Run button**, using selectors confirmed on the live site.
- **Repo tooling:** a dependency-free build for Chromium (`.zip`) and Firefox (`.xpi`), and end-to-end tests in both.
- **New icon.**

## 1.0.0

- **First release:** the fast compose box, off-screen render skipping, hiding older turns, optional CountTokens blocking, drafts per chat, resizing, and the settings popup.

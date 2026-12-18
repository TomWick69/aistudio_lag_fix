# Publishing

Everything the Chrome Web Store and addons.mozilla.org (AMO) ask for, ready to paste. Images are in this folder; `npm run icons` remakes them from `extension/icons/icon.svg`.

| File | Used for |
|---|---|
| `icon-128.png` | Chrome Web Store icon (96×96 artwork, 16 px transparent margin) |
| `promo-small-440x280.png` | Chrome Web Store small promo tile |
| `promo-marquee-1400x560.png` | Chrome Web Store marquee (optional) |
| `../dist/aistudio-lag-fix-chrome-v<version>.zip` | Chrome Web Store upload (`npm run build`) |
| `../dist/aistudio-lag-fix-firefox-v<version>.xpi` | AMO upload |
| `../PRIVACY.md` | Privacy policy. Link: `https://github.com/TomWick69/aistudio_lag_fix/blob/main/PRIVACY.md` |

**Screenshots: take them yourself, on the real site.** Both stores want them, and they must show the real product. 1280×800 (Chrome takes 1280×800 or 640×400; AMO takes any size). Suggested:
1. A long chat with the fast box open over AI Studio's prompt (some text typed).
2. The popup, with **This tab** showing turns found.
3. Optional: "Hide older turns", with the pill at the top of the chat.

Before each upload: bump `version` in `extension/manifest.json`, `package.json` and the first two `"version"` entries in `package-lock.json`, add a CHANGELOG entry, then `npm test`, `npm run test:firefox`, `npm run build`, and `npx web-ext lint --source-dir dist/firefox` (should say 0 errors, 0 warnings).

---

## Chrome Web Store

1. Go to https://chrome.google.com/webstore/devconsole, sign in, and register as a developer (one-time fee; 2-step verification required). The developer email can't be changed later and may be shown on the listing.
2. **New item** → upload the `.zip`.
3. Fill in the tabs below, then **Submit for review**. A few days is usual; extensions that ask for site access can take longer.

### Store listing

- **Name** (from the manifest): Lag Fix for Google AI Studio™
- **Summary** (from the manifest): Lag-free typing in long Google AI Studio chats: a fast compose box over the prompt, plus off-screen render skipping.
- **Category:** Productivity → Tools (or Workflow & Planning)
- **Language:** English
- **Icon:** `icon-128.png` · **Small promo tile:** `promo-small-440x280.png` · **Marquee:** `promo-marquee-1400x560.png`
- **Homepage URL:** https://github.com/TomWick69/aistudio_lag_fix
- **Support URL:** https://github.com/TomWick69/aistudio_lag_fix/issues
- **Description:**

```
Long chats in Google AI Studio get slow: every keystroke in the prompt box can take hundreds of milliseconds, because the page re-renders the whole conversation as you type.

This extension fixes that:

• Fast compose box — a box that sits exactly over AI Studio's prompt, looks the same, and stays instant however long the chat is. Send with AI Studio's own Run button or Ctrl+Enter. Attachments, Tools and the mic keep working.
• Off-screen messages skip rendering, so scrolling and streaming replies stay smooth.
• Optional: hide older messages from the page (they stay in the chat and the model's context). Jumping to one, or Ctrl+F, brings it back.
• Optional: block AI Studio's live token counting while you type.
• Drafts are saved per chat, on your device, and come back after a reload.

Private by design: no data is collected or sent anywhere, no analytics, no remote code. It only runs on aistudio.google.com. In private windows, drafts are never saved to disk.

Open source (MIT): https://github.com/TomWick69/aistudio_lag_fix

Google AI Studio is a trademark of Google LLC. Use of this trademark is subject to Google Permissions. This extension is not made by, affiliated with or endorsed by Google.
```

### Privacy practices

- **Single purpose:**

```
Removes typing lag in long Google AI Studio chats, by giving the prompt a lightweight compose box and reducing the rendering work the page does for the conversation.
```

- **Permission justifications:**
  - **storage:** `Saves the user's settings, and unsent text typed in the compose box (drafts) so it survives a reload. Stored only in the browser.`
  - **scripting:** `Starts the extension in Google AI Studio tabs that were already open when it was installed, updated, or restored after a browser restart, so the user doesn't have to reload them, and hands over any text the user was typing so nothing is lost. Also used by the popup's "Start it in this tab" button when the browser didn't start it. Only injects the extension's own packaged files (content.js, page.js, content.css), only on aistudio.google.com.`
  - **declarativeNetRequest:** `An optional setting (off by default) blocks Google AI Studio's CountTokens requests, which re-send the whole conversation on each edit and slow the page down. Uses a static rule packaged with the extension.`
  - **Host permission (https://aistudio.google.com/\*):** `The extension only works on Google AI Studio: its content script adds the compose box to that site. It runs nowhere else.`
- **Are you using remote code?** No.
- **Data usage:** tick nothing (it collects none of the listed data types). Certify all three statements (not sold, not used for unrelated purposes, not used for creditworthiness).
- **Privacy policy URL:** `https://github.com/TomWick69/aistudio_lag_fix/blob/main/PRIVACY.md`

### Distribution

Public (or Unlisted to share by link first). All regions.

---

## Firefox Add-ons (addons.mozilla.org)

1. Sign in at https://addons.mozilla.org/developers/ with a Mozilla account (free).
2. **Submit a New Add-on** → **On this site** (a public listing; the only way to install on Firefox for Android). Or **On your own** for a signed `.xpi` without a listing.
3. Upload the `.xpi`. Compatible with: tick **Firefox** and **Firefox for Android**.
4. **Source code:** "No". The build only copies the files and adjusts the manifest; nothing is minified, bundled or transpiled.
5. Fill in the listing below. Signing is quick; a human review may follow later.

The add-on ID is `aistudio-lag-fix@tomwick69` (in the manifest). It can't change once submitted.

### Listing

- **Name:** Lag Fix for Google AI Studio™
- **Add-on URL:** `aistudio-lag-fix`
- **Summary** (250 characters max):

```
Lag-free typing in long Google AI Studio chats: a fast compose box over the prompt, plus off-screen render skipping. No data collected.
```

- **Description:** the Chrome description above works as is.
- **Categories:** Firefox: *Other* (or *Appearance*); Android: *Other*
- **Tags:** productivity, performance, ai
- **Support site:** https://github.com/TomWick69/aistudio_lag_fix/issues
- **License:** MIT
- **Privacy policy:** not required (the add-on declares that it collects no data). Optionally paste PRIVACY.md.
- **Notes to reviewer:**

```
The extension only runs on https://aistudio.google.com/ (needs a Google account to log in). To test:
1. Open a chat with 16+ turns (or set "Fast compose box" to "always" in the popup).
2. Click AI Studio's prompt box: a "Fast compose…" box opens over it. Type, then press Ctrl+Enter or AI Studio's Run button: the text is sent.
3. Alt+Q or the ✎ button toggles the box.

Permissions: "scripting" injects the extension's own packaged content.js/page.js/content.css into AI Studio tabs already open at install/update (Chromium doesn't do that by itself; Firefox mostly does, so it checks first and skips tabs that already run it). "declarativeNetRequest" is for an optional, off-by-default rule that blocks AI Studio's CountTokens requests. No remote code, no network requests, no data collected.

page.js ("world": "MAIN"): a short script (under 60 lines) that wraps Element.prototype.scrollIntoView / scrollIntoViewIfNeeded. Before the scroll, it dispatches a DOM event when the target is inside a chat turn the extension has hidden or (in Firefox) frozen, so content.js can show that turn first and the scroll lands. It reads nothing else, calls no extension APIs and sends nothing. It must run in the page's world because AI Studio's own code calls scrollIntoView.

window.wrappedJSObject / cloneInto (content.js, forwardFiles): when files are dropped or pasted onto the extension's compose box, they're forwarded to AI Studio's own prompt box as a drop/paste event. The DataTransfer and event are built in the page's context because an event built in the content script's sandbox reaches the page with its files stripped. Only the user's own dropped/pasted files are passed; nothing is read from the page.

Source: https://github.com/TomWick69/aistudio_lag_fix (npm run build produces the package; files are copied unmodified).
```

---

## Updating later

Bump the version, rebuild, and upload the new `.zip` / `.xpi` in each dashboard. Both stores refuse a version number they've already seen. The store listing, privacy answers and images carry over.

# Changelog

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

# Changelog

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

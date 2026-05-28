# AskTree for ChatGPT

AskTree is a local Chrome extension prototype for selection-based learning trees in ChatGPT.

## What it does

- Adds a right-side learning tree panel on `chatgpt.com` and `chat.openai.com`.
- Lets you select text in a ChatGPT answer and click `Ask`.
- Creates a tree node for that selected text and your question.
- Sends a focused prompt into ChatGPT when the page input can be detected.
- Lets you bind the latest ChatGPT answer to the selected node.
- Lets you continue asking under any node, creating child nodes.
- Saves the tree locally per ChatGPT conversation URL.
- Exports the tree as Markdown.

## Browser packages

Build browser-specific folders:

```bash
./package-browsers.sh
```

This creates:

- `packages/chrome-edge`
- `packages/firefox`
- `packages/safari`

Chrome and Edge can use the same Manifest V3 package. Firefox and Safari use a Manifest V2 package because it is the safer compatibility target for this content-script-only prototype.

## Install locally in Chrome / Edge

1. Open Chrome.
2. Go to `chrome://extensions`.
3. Enable `Developer mode`.
4. Click `Load unpacked`.
5. Select this folder: `ask-tree-chatgpt/packages/chrome-edge`.
6. Open or refresh ChatGPT.

For Edge, use `edge://extensions` and select the same `packages/chrome-edge` folder.

## Install temporarily in Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Click `Load Temporary Add-on`.
3. Select `ask-tree-chatgpt/packages/firefox/manifest.json`.
4. Open or refresh ChatGPT.

Firefox temporary add-ons are removed when Firefox restarts. Permanent installation requires signing through Mozilla Add-ons or using developer policies.

## Safari

Safari does not load unpacked WebExtensions directly like Chrome/Firefox. Convert the Safari package through Xcode:

```bash
xcrun safari-web-extension-converter ask-tree-chatgpt/packages/safari
```

Then open the generated Xcode project, run it, and enable the extension in Safari settings.

## MVP workflow

1. Select a sentence or phrase in a ChatGPT answer.
2. Click the floating `Ask` button.
3. Type the question and click `Create & Send`.
4. After ChatGPT answers, select the node and click `Bind latest`.
5. Use `Continue asking` inside the node detail to create follow-up branches.

## Current limitations

- ChatGPT changes its DOM often. If automatic send fails, AskTree fills the input or copies the prompt as a fallback.
- Answer binding is manual in this MVP through `Bind latest`.
- Data is saved in page `localStorage`, not synced across browsers.
- This prototype targets ChatGPT pages only, not arbitrary web pages.

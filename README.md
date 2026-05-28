# AI Code Explainer

AI Code Explainer is a Chrome Extension (Manifest V3) that explains selected code using a large language model. This repo contains the extension source and a local test page for development.

Repository layout
- `manifest.json` — extension manifest (MV3)
- `background.js` — service worker: context menu + provider network calls
- `content.js` — content script: injects overlay and receives streamed tokens
- `popup.html`, `popup.js`, `popup.css` — settings UI for API key and mock mode
- `test.html` — local test page
- `icons/` — placeholder icons

Quick start (local testing)
1. Serve the test page from this folder:

```bash
python3 -m http.server 8000
```

2. Load the extension in Chrome:
   - Open `chrome://extensions/`, enable **Developer mode**, click **Load unpacked**, and select this repository folder.
   - After code changes, click the reload icon for the extension and refresh the test page.

3. Open the test page: http://localhost:8000/test.html
   - Select the code block, right-click → **✨ Explain this code**.

Debugging
- Service Worker logs: chrome://extensions → find the extension → "Service worker" → Inspect.
- Page logs: open DevTools (F12) on the test page and watch the Console.
- If the overlay does not appear after reloading the extension, refresh the test page (content scripts are injected into pages and must be reloaded when the extension changes).

Provider keys & security
- The extension stores your API key only in `chrome.storage.local` on your machine.
- Supported key types:
  - OpenAI keys starting with `sk-` (used for streaming completions)
  - Google AI Studio keys starting with `AIza` (used for Gemini REST calls)
- Gemini typically requires billing and enabled APIs. If you see a Gemini 429/RESOURCE_EXHAUSTED with `limit: 0`, enable billing or use a project with quota.

Security recommendations
- Never share API keys publicly. Revoke any keys that may have been exposed.
- For production deployment, use a server-side proxy so keys never appear in client code.

How it works (high level)
- The background service worker creates the context menu and performs network requests to providers (avoids CORS issues).
- The content script injects a floating overlay and opens a `chrome.runtime.connect` port to receive streamed tokens from the service worker.

Common issues & fixes
- "Extension context invalidated": reload the extension and refresh the page so the content script is re-injected.
- CORS errors calling provider endpoints: network calls are performed from the service worker; if you still see CORS, ensure `host_permissions` in `manifest.json` include provider URLs.
- Provider 429 / quota errors: check provider console and enable billing or use a key with sufficient quota.

Optional: server-side proxy
- I can add a minimal Node.js proxy (`server.js`) to centralize requests securely. Tell me if you'd like that.

Contributing & next steps
- Replace the placeholder icons in `icons/`.
- Bundle `highlight.js` into the extension for syntax highlighting (avoids CSP issues).

License
- Add a `LICENSE` file if you plan to publish this repository.

If you want me to attempt to push this repository to GitHub, I can run the git commands and report back — pushing requires your GitHub credentials or a configured SSH key / PAT.

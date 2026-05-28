// content.js
// Content script: listens for messages from background.js and injects a
// floating popup into the page showing a streamed explanation from OpenAI.

(function () {
  // Ensure we only inject one popup at a time
  let injected = false;

  // Helper: create an element from HTML
  function el(html) {
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    return template.content.firstChild;
  }

  // Load extension CSS into the page (popup styling)
  function injectExtensionCss() {
    if (document.getElementById('ai-code-explainer-css')) return;
    try {
      const link = document.createElement('link');
      link.id = 'ai-code-explainer-css';
      link.rel = 'stylesheet';
      link.href = chrome.runtime.getURL('popup.css');
      document.head.appendChild(link);
      return true;
    } catch (e) {
      console.warn('content: could not inject extension css', e);
      return false;
    }
  }

  // Load highlight.js from CDN if not present
  function injectHighlightJs() {
    // Do not inject external highlight.js from third-party CDNs because
    // many pages enforce Content Security Policy which blocks loading
    // remote scripts. Instead, keep a minimal safe fallback (no-op).
    // If you want full syntax highlighting, bundle highlight.js inside
    // the extension and load it via chrome.runtime.getURL.
    return;
  }

  // Safe wrappers around chrome.storage so reloads/invalidation do not surface
  // as uncaught promise errors in the page context.
  function storageGet(keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(keys, (result) => {
          if (chrome.runtime.lastError) {
            console.warn('content: storage.get failed', chrome.runtime.lastError.message);
            resolve({});
            return;
          }
          resolve(result || {});
        });
      } catch (e) {
        console.warn('content: storage.get threw', e);
        resolve({});
      }
    });
  }

  function storageSet(items) {
    return new Promise((resolve) => {
      // Quick availability check to avoid 'Extension context invalidated' throws
      try {
        if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local || !chrome.runtime) {
          console.warn('content: chrome.storage not available');
          resolve(false);
          return;
        }
      } catch (e) {
        console.warn('content: chrome.runtime not accessible', e);
        resolve(false);
        return;
      }

      try {
        chrome.storage.local.set(items, () => {
          try {
            if (chrome.runtime.lastError) {
              console.warn('content: storage.set failed', chrome.runtime.lastError.message);
              resolve(false);
              return;
            }
          } catch (e) {
            console.warn('content: storage.set callback error', e);
            resolve(false);
            return;
          }
          resolve(true);
        });
      } catch (e) {
        console.warn('content: storage.set threw', e);
        resolve(false);
      }
    });
  }

  function formatQuotaMessage(rawText) {
    const text = String(rawText || '');
    const retryMatch = text.match(/retry in\s+([0-9.]+)s/i);
    const retryText = retryMatch ? ` Try again in about ${Math.ceil(Number(retryMatch[1]))}s.` : '';
    if (/quota exceeded|free_tier|RESOURCE_EXHAUSTED|limit: 0/i.test(text)) {
      return 'Your Gemini API quota is exhausted or disabled for this project. Enable billing or use a project with quota.' + retryText;
    }
    return 'Gemini rate limit reached.' + retryText;
  }

  // Create and show the popup UI
  async function showPopup(selectedText) {
    if (injected) return;
    injected = true;

    if (!injectExtensionCss()) {
      injected = false;
      return;
    }
    injectHighlightJs();

    const overlay = el(`
      <div id="ai-explainer-overlay" class="ace-overlay">
        <div class="ace-card" role="dialog" aria-modal="true">
          <div class="ace-header">
            <div class="ace-title">AI Code Explainer</div>
            <div class="ace-controls">
              <button class="ace-gear" title="API Key & Settings">⚙</button>
              <button class="ace-copy" title="Copy explanation">Copy</button>
              <button class="ace-close" title="Close">✕</button>
            </div>
          </div>
          <div class="ace-body">
            <div class="ace-code-preview"><pre><code class="ace-code hljs"></code></pre></div>
            <div class="ace-spinner" aria-hidden="true">●</div>
            <div class="ace-explanation" aria-live="polite"></div>
            <div class="ace-settings" style="display:none;">
              <label>API Key</label>
              <input type="password" class="ace-api-key" placeholder="sk-... or AIza...">
              <label style="display:block;margin-top:8px"><input type="checkbox" class="ace-use-mock"> Use mock mode (no network)</label>
              <div class="ace-settings-actions">
                <button class="ace-save-key">Save</button>
                <button class="ace-cancel-key">Cancel</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `);

    document.body.appendChild(overlay);

    const codeEl = overlay.querySelector('.ace-code');
    const explanationEl = overlay.querySelector('.ace-explanation');
    const spinner = overlay.querySelector('.ace-spinner');
    const closeBtn = overlay.querySelector('.ace-close');
    const copyBtn = overlay.querySelector('.ace-copy');
    const gearBtn = overlay.querySelector('.ace-gear');
    const settings = overlay.querySelector('.ace-settings');
    const apiInput = overlay.querySelector('.ace-api-key');
    const saveKeyBtn = overlay.querySelector('.ace-save-key');
    const cancelKeyBtn = overlay.querySelector('.ace-cancel-key');

    // Show code preview and syntax highlight
    codeEl.textContent = selectedText || '';
    try { if (window.hljs) window.hljs.highlightElement(codeEl); } catch (e) {}

    // Close handler
    closeBtn.addEventListener('click', () => { overlay.remove(); injected = false; });

    // Copy explanation handler
    copyBtn.addEventListener('click', async () => {
      const text = explanationEl.textContent || '';
      try { await navigator.clipboard.writeText(text); copyBtn.textContent = '✓'; setTimeout(()=>copyBtn.textContent='Copy',1200); } catch (e) { alert('Copy failed'); }
    });

    // Settings toggle
    gearBtn.addEventListener('click', async () => {
      settings.style.display = settings.style.display === 'none' ? 'block' : 'none';
      // load saved key and mock setting if any
      const res = await storageGet(['api_key', 'openai_api_key', 'ai_mock_mode']);
      if (res && (res.api_key || res.openai_api_key)) apiInput.value = res.api_key || res.openai_api_key;
      const mockCheckbox = overlay.querySelector('.ace-use-mock');
      if (mockCheckbox) mockCheckbox.checked = !!(res && res.ai_mock_mode);
    });

    cancelKeyBtn.addEventListener('click', () => { settings.style.display = 'none'; });

    saveKeyBtn.addEventListener('click', () => {
      const key = apiInput.value.trim();
      const mockCheckbox = overlay.querySelector('.ace-use-mock');
      const useMock = mockCheckbox ? !!mockCheckbox.checked : false;
      if (!key && !useMock) return alert('Enter an API key or enable mock mode');
      const obj = { ai_mock_mode: useMock };
      if (key) {
        obj.api_key = key;
        obj.openai_api_key = key;
      }
      storageSet(obj).then((ok) => {
        settings.style.display = 'none';
        if (!ok) {
          alert('Could not save settings — extension may have reloaded. Reload the extension and try again.');
        }
      });
    });

    // Immediate persist when toggling mock checkbox
    overlay.querySelector('.ace-use-mock') && overlay.querySelector('.ace-use-mock').addEventListener('change', async (e) => {
      const ok = await storageSet({ ai_mock_mode: !!e.target.checked });
      if (!ok) {
        alert('Could not update setting — extension may have reloaded. Reload the extension and try again.');
      }
    });

    // If no selection text, inform user and quit
    if (!selectedText || selectedText.trim() === '') {
      spinner.style.display = 'none';
      explanationEl.textContent = 'Please select some code first';
      return;
    }

      // Fetch API key and mock setting from storage
    (async () => {
      const res = await storageGet(['api_key', 'openai_api_key', 'ai_mock_mode']);
      const key = res && (res.api_key || res.openai_api_key) ? (res.api_key || res.openai_api_key).trim() : null;
      const useMock = !!(res && res.ai_mock_mode);
      if (!key) {
        if (useMock) {
          // proceed with mock stream even if no key
        } else {
          spinner.style.display = 'none';
          settings.style.display = 'block';
          explanationEl.textContent = 'Enter your API key to continue.';
          return;
        }
      }

      const provider = detectProvider(key);

      // Prepare system prompt
      const systemPrompt = `You are a senior developer. Explain the following code clearly and concisely.\nMention: what it does, key concepts used, and any potential issues.`;

      // Start the streaming request via service worker to avoid CORS
      spinner.style.display = 'inline-block';
      explanationEl.textContent = '';

      try {
        if (useMock) {
          await mockStream({ userContent: selectedText, onToken });
        } else {
          // connect to service worker and stream or get a completed text
          const port = chrome.runtime.connect({ name: 'ai-explainer' });
          port.postMessage({ type: 'request', apiKey: key, provider, systemPrompt, userContent: selectedText });

          let finished = false;
          const onMessage = (m) => {
            if (!m) return;
            if (m.type === 'token') {
              onToken(m.token);
            } else if (m.type === 'result') {
              // gemini returns full text
              typeOutText(m.text, onToken);
            } else if (m.type === 'error') {
              // show friendly message
              spinner.style.display = 'none';
              explanationEl.textContent = m.message || 'Provider error';
              finished = true;
            } else if (m.type === 'done') {
              spinner.style.display = 'none';
              finished = true;
            }
          };

          port.onMessage.addListener(onMessage);

          // safety timeout: if nothing arrives, abort after 45s
          const to = setTimeout(() => {
            if (!finished) {
              spinner.style.display = 'none';
              explanationEl.textContent = 'Request timed out. Try again.';
              try { port.disconnect(); } catch (e) {}
            }
          }, 45000);
        }
      } catch (err) {
        spinner.style.display = 'none';
        const msg = err && err.message ? err.message : String(err);
        if (err && err.status === 401) {
          explanationEl.textContent = 'Invalid API key. Click ⚙ to update it.';
        } else if (err && err.status === 403) {
          explanationEl.textContent = 'API key rejected by the provider. Check billing or the key format.';
        } else if (err && err.status === 429) {
          explanationEl.textContent = msg || 'Rate limit exceeded. Please wait and try again.';
        } else if (msg && msg.indexOf('Failed to fetch') >= 0) {
          explanationEl.textContent = 'Connection failed. Check your internet.';
        } else {
          explanationEl.textContent = 'Error: ' + msg;
        }
      }

      // onToken will be called when a new token arrives. We'll buffer word-by-word
      const wordQueue = [];
      let rendering = false;

      function onToken(token) {
        // push token's words into queue
        const words = token.split(/\s+/).filter(Boolean);
        for (const w of words) wordQueue.push(w);
        if (!rendering) renderWords();
      }

      function renderWords() {
        rendering = true;
        const interval = 35; // ms per word
        const iv = setInterval(() => {
          if (wordQueue.length === 0) {
            clearInterval(iv); rendering = false; return;
          }
          const w = wordQueue.shift();
          explanationEl.textContent += (explanationEl.textContent ? ' ' : '') + w;
        }, interval);
      }
    })().catch((err) => {
      console.warn('content: initialization failed', err);
      spinner.style.display = 'none';
      explanationEl.textContent = 'Extension context invalidated. Reload the extension and refresh the page.';
    });

    function detectProvider(key) {
      const trimmed = (key || '').trim();
      if (/^AIza/i.test(trimmed)) return 'gemini';
      if (/^sk-/i.test(trimmed)) return 'openai';
      return 'openai';
    }

    async function typeOutText(text, onToken) {
      const chunks = String(text || '').match(/\S+\s*/g) || [];
      for (const chunk of chunks) {
        onToken(chunk);
        await new Promise((resolve) => setTimeout(resolve, 35));
      }
    }

    // Mock streaming function: emits canned explanation pieces to onToken
    async function mockStream({ userContent, onToken }) {
      const sample = `This function named add takes two parameters a and b and returns their sum. It's a straightforward pure function with no side effects. Key concepts: function declaration, parameters, return value, and console logging. Potential issues: no type checking and no handling of non-numeric inputs; consider validating inputs or using TypeScript for safety.`;
      // Split into small chunks to simulate streaming deltas
      const chunks = sample.match(/(.{1,40})(?:\s|$)/g) || [sample];
      for (const c of chunks) {
        await new Promise(r => setTimeout(r, 120));
        onToken(c.trim());
      }
      return;
    }

    async function geminiCompletion({ apiKey, systemPrompt, userContent }) {
      const model = 'gemini-2.0-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const body = {
        systemInstruction: {
          parts: [{ text: systemPrompt }]
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: userContent }]
          }
        ],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 800
        }
      };

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      });

      if (res.status === 401 || res.status === 403) {
        const err = new Error('Invalid API key');
        err.status = res.status;
        throw err;
      }
      if (res.status === 429) {
        const text = await res.text();
        const err = new Error(formatQuotaMessage(text));
        err.status = 429;
        throw err;
      }
      if (!res.ok) {
        const text = await res.text();
        const err = new Error('API error: ' + text);
        err.status = res.status;
        throw err;
      }

      const data = await res.json();
      const candidate = data && data.candidates && data.candidates[0];
      const parts = candidate && candidate.content && candidate.content.parts ? candidate.content.parts : [];
      const text = parts.map((part) => part && part.text ? part.text : '').join('');
      if (!text) {
        const promptFeedback = data && data.promptFeedback && data.promptFeedback.blockReason;
        if (promptFeedback) {
          throw new Error('Gemini blocked the prompt: ' + promptFeedback);
        }
        throw new Error('Gemini returned no text');
      }
      return text;
    }

    // streamCompletion: calls OpenAI chat completions endpoint with stream=true
    // and invokes onToken for each piece of text received.
    async function streamCompletion({ apiKey, systemPrompt, userContent, onToken }) {
      const url = 'https://api.openai.com/v1/chat/completions';
      const body = {
        model: 'gpt-4o-mini',
        stream: true,
        max_tokens: 800,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent }
        ]
      };

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + apiKey
        },
        body: JSON.stringify(body)
      });

      if (res.status === 401) {
        const err = new Error('Invalid API key'); err.status = 401; throw err;
      }
      if (res.status === 429) {
        const text = await res.text();
        const err = new Error('Rate limit exceeded. Please wait and try again.');
        err.status = 429;
        err.details = text;
        throw err;
      }
      if (!res.ok) {
        const text = await res.text(); throw new Error('API error: ' + text);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let done = false;
      let buffer = '';

      while (!done) {
        const { value, done: d } = await reader.read();
        done = d;
        if (value) {
          buffer += decoder.decode(value, { stream: true });
          // The stream uses lines like: data: {JSON}\n\n
          const parts = buffer.split('\n\n');
          buffer = parts.pop(); // last may be incomplete
          for (const part of parts) {
            const line = part.trim();
            if (!line) continue;
            if (line.indexOf('data: ') === 0) {
              const payload = line.substring(6).trim();
              if (payload === '[DONE]') {
                return;
              }
              try {
                const obj = JSON.parse(payload);
                const delta = obj.choices && obj.choices[0] && obj.choices[0].delta;
                const content = (delta && (delta.content || delta.text)) || '';
                if (content) onToken(content);
              } catch (e) {
                // ignore non-json or parsing errors
              }
            }
          }
        }
      }
    }
  }

  // Listen for messages from background.js
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    console.log('content: received runtime message', msg);
    if (msg && msg.action === 'explain-code') {
      try {
        showPopup(msg.selection);
      } catch (e) {
        console.error('content: showPopup error', e);
      }
    }
  });

  // Fallback: listen for a custom event dispatched into the page context
  // by the background script when sendMessage cannot reach the content
  // script (some pages may block direct messaging). This improves
  // reliability across different pages.
  window.addEventListener('ai-explainer-show', (e) => {
    try {
      console.log('content: received ai-explainer-show event', e && e.detail && e.detail.selection && e.detail.selection.length);
      showPopup(e && e.detail ? e.detail.selection : '');
    } catch (err) {
      console.error('content: error handling ai-explainer-show event', err);
    }
  });

})();

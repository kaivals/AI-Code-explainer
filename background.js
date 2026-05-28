// background.js
// Service worker for the extension: creates the context menu and forwards
// the selected text to the content script via message passing.

// Create the context menu item when the extension is installed
chrome.runtime.onInstalled.addListener(() => {
  ensureContextMenu();
});

// Ensure context menu exists whenever the service worker starts (service
// workers can be started/stopped by the browser). We recreate the menu to
// avoid stale items; errors creating duplicate ids are ignored.
chrome.runtime.onStartup && chrome.runtime.onStartup.addListener(() => {
  console.log('background: onStartup - ensuring context menu');
  ensureContextMenu();
});

// Create menu helper that removes existing items then creates our item.
function ensureContextMenu() {
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({ id: 'explain-code', title: '✨ Explain this code', contexts: ['selection'] }, () => {
        if (chrome.runtime.lastError) {
          // Ignore duplicate/create errors but log others
          const msg = chrome.runtime.lastError && chrome.runtime.lastError.message;
          if (msg && msg.toLowerCase().includes('duplicate')) {
            console.log('background: context menu duplicate ignored');
          } else {
            console.log('background: create menu error', chrome.runtime.lastError);
          }
        } else {
          console.log('background: context menu created');
        }
      });
    });
  } catch (e) {
    console.error('background: ensureContextMenu threw', e);
  }
}

// Listen for clicks on the context menu and send the selection to the
// content script in the active tab.
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'explain-code') {
    const selection = info.selectionText || '';
    console.log('background: menu clicked, selection length=', (selection || '').length, 'tabId=', tab && tab.id);
    if (tab && tab.id) {
      // Try sending a message to the content script first. If it fails
      // (content script not injected on the page), fall back to injecting
      // a small script that dispatches a CustomEvent which the content
      // script can listen for.
      chrome.tabs.sendMessage(tab.id, { action: 'explain-code', selection }, (resp) => {
        if (chrome.runtime.lastError) {
          console.log('background: sendMessage failed, attempting to inject content script', chrome.runtime.lastError.message);
          try {
            // First try injecting the content script file into the page
            chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] }, () => {
              if (chrome.runtime.lastError) {
                console.log('background: inject content.js failed, dispatching fallback event', chrome.runtime.lastError.message);
                // last-resort: dispatch a page event the content script may still catch
                chrome.scripting.executeScript({
                  target: { tabId: tab.id },
                  func: (sel) => {
                    window.dispatchEvent(new CustomEvent('ai-explainer-show', { detail: { selection: sel } }));
                  },
                  args: [selection]
                }, () => {
                  if (chrome.runtime.lastError) console.log('background: executeScript error', chrome.runtime.lastError.message);
                  else console.log('background: fallback event dispatched');
                });
                return;
              }

              // After injecting, retry sending a message to the content script
              chrome.tabs.sendMessage(tab.id, { action: 'explain-code', selection }, (resp2) => {
                if (chrome.runtime.lastError) {
                  console.log('background: sendMessage after inject still failed, dispatching fallback', chrome.runtime.lastError.message);
                  try {
                    chrome.scripting.executeScript({
                      target: { tabId: tab.id },
                      func: (sel) => {
                        window.dispatchEvent(new CustomEvent('ai-explainer-show', { detail: { selection: sel } }));
                      },
                      args: [selection]
                    }, () => {
                      if (chrome.runtime.lastError) console.log('background: executeScript error', chrome.runtime.lastError.message);
                      else console.log('background: fallback event dispatched');
                    });
                  } catch (e) {
                    console.error('background: scripting.executeScript threw', e);
                  }
                } else {
                  console.log('background: message delivered to content script after inject');
                }
              });
            });
          } catch (e) {
            console.error('background: scripting.executeScript threw', e);
          }
        } else {
          console.log('background: message delivered to content script');
        }
      });
    }
  }
});

  function detectProvider(key) {
    const trimmed = String(key || '').trim();
    if (/^AIza/i.test(trimmed)) return 'gemini';
    return 'openai';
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

  async function streamOpenAI({ apiKey, systemPrompt, userContent, port }) {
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
      const err = new Error('Invalid API key');
      err.status = 401;
      throw err;
    }
    if (res.status === 429) {
      const text = await res.text();
      const err = new Error('Rate limit exceeded. Please wait and try again.');
      err.status = 429;
      err.details = text;
      throw err;
    }
    if (!res.ok) {
      const text = await res.text();
      const err = new Error('API error: ' + text);
      err.status = res.status;
      throw err;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let done = false;
    let buffer = '';

    while (!done) {
      const { value, done: d } = await reader.read();
      done = d;
      if (!value) continue;

      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop();

      for (const part of parts) {
        const line = part.trim();
        if (!line || !line.startsWith('data: ')) continue;
        const payload = line.substring(6).trim();
        if (payload === '[DONE]') {
          port.postMessage({ type: 'done' });
          return;
        }

        try {
          const obj = JSON.parse(payload);
          const delta = obj.choices && obj.choices[0] && obj.choices[0].delta;
          const content = (delta && (delta.content || delta.text)) || '';
          if (content) port.postMessage({ type: 'token', token: content });
        } catch (e) {
          // ignore parse glitches
        }
      }
    }

    port.postMessage({ type: 'done' });
  }

  async function completeGemini({ apiKey, systemPrompt, userContent }) {
    const model = 'gemini-2.0-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userContent }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 800 }
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'ai-explainer') return;

    port.onMessage.addListener(async (msg) => {
      if (!msg || msg.type !== 'request') return;

      try {
        const provider = msg.provider || detectProvider(msg.apiKey);
        if (provider === 'gemini') {
          const text = await completeGemini(msg);
          port.postMessage({ type: 'result', text });
          port.postMessage({ type: 'done' });
        } else {
          await streamOpenAI({ ...msg, port });
        }
      } catch (err) {
        port.postMessage({
          type: 'error',
          status: err && err.status,
          message: err && err.message ? err.message : String(err),
          details: err && err.details ? err.details : undefined
        });
      }
    });
  });

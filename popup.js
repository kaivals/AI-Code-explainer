// popup.js
// Action popup script: saves/clears the selected AI API key in chrome.storage.local

document.addEventListener('DOMContentLoaded', () => {
  const keyInput = document.getElementById('api-key');
  const saveBtn = document.getElementById('save');
  const clearBtn = document.getElementById('clear');

  // Load existing key
  chrome.storage.local.get(['api_key', 'openai_api_key'], (res) => {
    if (res && (res.api_key || res.openai_api_key)) keyInput.value = res.api_key || res.openai_api_key;
  });

  saveBtn.addEventListener('click', () => {
    const k = keyInput.value.trim();
    if (!k) return alert('Enter an API key');
    chrome.storage.local.set({ api_key: k, openai_api_key: k }, () => {
      saveBtn.textContent = 'Saved';
      setTimeout(()=> saveBtn.textContent='Save', 1200);
    });
  });

  clearBtn.addEventListener('click', () => {
    chrome.storage.local.remove(['api_key', 'openai_api_key'], () => {
      keyInput.value = '';
      clearBtn.textContent = 'Cleared';
      setTimeout(()=> clearBtn.textContent='Clear', 1200);
    });
  });
});

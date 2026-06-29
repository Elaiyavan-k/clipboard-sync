/* Clipboard Sync - mobile client logic */

(function () {
  'use strict';

  // ----- DOM references -----
  const statusDot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const clipboardText = document.getElementById('clipboard-text');
  const copyBtn = document.getElementById('copy-btn');
  const sendBtn = document.getElementById('send-btn');
  const sendClipboardBtn = document.getElementById('send-clipboard-btn');
  const pasteBtn = document.getElementById('paste-btn');
  const clearBtn = document.getElementById('clear-btn');
  const clearHistoryBtn = document.getElementById('clear-history');
  const historyList = document.getElementById('history-list');
  const deviceCount = document.getElementById('device-count');
  const toast = document.getElementById('toast');

  // ----- Helpers -----
  let toastTimer = null;
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 1800);
  }

  function setStatus(connected) {
    if (connected) {
      statusDot.classList.remove('dot-off');
      statusDot.classList.add('dot-on');
      statusText.textContent = '🟢 Connected';
    } else {
      statusDot.classList.remove('dot-on');
      statusDot.classList.add('dot-off');
      statusText.textContent = '🔴 Disconnected';
    }
  }

  // Track the latest value received from PC so we don't echo it back
  let lastReceived = null;

  function updateClipboardUI(text, source) {
    // Only overwrite if it came from the PC, or text differs from current view
    if (source === 'pc') {
      lastReceived = text;
      clipboardText.value = text;
    }
  }

  function renderHistory(items) {
    historyList.innerHTML = '';
    if (!items || items.length === 0) {
      const li = document.createElement('li');
      li.className = 'history-empty';
      li.textContent = 'No history yet';
      historyList.appendChild(li);
      return;
    }
    items.forEach((item, idx) => {
      const li = document.createElement('li');
      li.className = 'history-item';
      li.textContent = item;
      li.title = 'Tap to load into the editor';
      li.addEventListener('click', () => {
        clipboardText.value = item;
        clipboardText.focus();
        // Move cursor to end
        const len = clipboardText.value.length;
        clipboardText.setSelectionRange(len, len);
      });
      historyList.appendChild(li);
    });
  }

  // ----- Copy to phone clipboard -----
  async function copyToPhone() {
    const text = clipboardText.value || '';
    if (!text) {
      showToast('Nothing to copy');
      return;
    }
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        // Fallback for non-secure contexts
        clipboardText.focus();
        clipboardText.select();
        const ok = document.execCommand('copy');
        if (!ok) throw new Error('execCommand failed');
      }
      showToast('Copied to phone clipboard');
    } catch (e) {
      showToast('Copy failed');
      console.error(e);
    }
  }

  // ----- Send to PC -----
  function sendToPC() {
    const text = clipboardText.value || '';
    if (!text) {
      showToast('Type or paste something first');
      return;
    }
    if (!socket.connected) {
      showToast('Not connected');
      return;
    }
    sendBtn.disabled = true;
    socket.emit('send_to_pc', { text }, (ack) => {
      sendBtn.disabled = false;
      if (ack && ack.ok) {
        showToast('Sent to PC');
      } else {
        showToast('Send failed');
      }
    });
    // Optimistically enable after a short delay in case ack is missed
    setTimeout(() => { sendBtn.disabled = false; }, 1500);
  }

  // ----- Paste from phone clipboard -----
  async function pasteFromPhone() {
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const text = await navigator.clipboard.readText();
        if (text !== undefined) {
          clipboardText.value = text;
          clipboardText.focus();
          showToast('Pasted clipboard content');
        } else {
          showToast('Clipboard is empty');
        }
      } else {
        showToast('Direct paste requires HTTPS or local connection. Use system paste.');
      }
    } catch (e) {
      showToast('Paste blocked or unsupported: ' + e.message);
      console.error(e);
    }
  }

  // ----- Send phone clipboard directly to PC -----
  async function sendClipboardToPC() {
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const text = await navigator.clipboard.readText();
        if (!text) {
          showToast('Phone clipboard is empty');
          return;
        }
        if (!socket.connected) {
          showToast('Not connected');
          return;
        }
        sendClipboardBtn.disabled = true;
        socket.emit('send_to_pc', { text }, (ack) => {
          sendClipboardBtn.disabled = false;
          if (ack && ack.ok) {
            clipboardText.value = text;
            showToast('Sent phone clipboard to PC');
          } else {
            showToast('Send failed');
          }
        });
        setTimeout(() => { sendClipboardBtn.disabled = false; }, 1500);
      } else {
        showToast('Direct send requires HTTPS. Paste into editor first.');
      }
    } catch (e) {
      showToast('Clipboard read blocked: ' + e.message);
      console.error(e);
    }
  }

  // ----- Clear editor -----
  function clearEditor() {
    clipboardText.value = '';
    clipboardText.focus();
    showToast('Cleared editor');
  }

  // ----- Socket.IO -----
  // Transports default to ['polling','websocket'] - long-polling first then
  // upgrade, which works well on mobile networks. We rely on Socket.IO's
  // built-in reconnection (auto-reconnect).
  const socket = io({
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    reconnectionAttempts: Infinity,
    timeout: 10000
  });

  socket.on('connect', () => {
    setStatus(true);
  });

  socket.on('disconnect', () => {
    setStatus(false);
  });

  socket.on('connect_error', () => {
    setStatus(false);
  });

  socket.on('connection_status', (data) => {
    setStatus(true);
    if (data && typeof data.clients === 'number') {
      deviceCount.textContent = String(data.clients);
    }
  });

  socket.on('clipboard_update', (data) => {
    if (!data) return;
    updateClipboardUI(data.text || '', data.source);
  });

  socket.on('history_update', (items) => {
    renderHistory(items);
  });

  // ----- Event listeners -----
  copyBtn.addEventListener('click', copyToPhone);
  sendBtn.addEventListener('click', sendToPC);
  sendClipboardBtn.addEventListener('click', sendClipboardToPC);
  pasteBtn.addEventListener('click', pasteFromPhone);
  clearBtn.addEventListener('click', clearEditor);
  clearHistoryBtn.addEventListener('click', () => {
    socket.emit('clear_history');
  });

  // Allow Ctrl/Cmd+Enter to send
  clipboardText.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      sendToPC();
    }
  });

  // Initial UI state
  setStatus(false);
})();
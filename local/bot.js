const form = document.querySelector('form');
const input = document.getElementById('text');
const send = form.querySelector('button');
const chat = document.getElementById('messages');
const state = document.getElementById('state');
const refresh = document.getElementById('refresh');
const panel = document.querySelector('.rows');
let latestRead = 0;

function bubble(text, className = '') {
  const message = document.createElement('p');
  message.className = className;
  message.textContent = text;
  chat.append(message);
  chat.scrollTop = chat.scrollHeight;
}

async function loadRows() {
  if (document.hidden) return;
  // A read triggered by a new message can overtake a manual refresh.
  const request = ++latestRead;
  refresh.disabled = true;
  refresh.textContent = 'Обновляем…';
  panel.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch('/api/rows');
    if (!response.ok) throw new Error();
    const { rows } = await response.json();
    if (request !== latestRead) return;
    const body = document.querySelector('tbody');
    body.replaceChildren();
    for (const cells of rows) {
      const row = body.insertRow();
      for (const value of cells) row.insertCell().textContent = value;
    }
    state.className = '';
    state.textContent = rows.length ? '' : 'Здесь появятся адреса из Telegram и локального чата.';
  } catch {
    if (request !== latestRead) return;
    state.className = 'error';
    state.textContent = 'Не удалось прочитать файл. Проверьте локальный сервер и нажмите «Обновить».';
  } finally {
    if (request === latestRead) {
      refresh.disabled = false;
      refresh.textContent = 'Обновить';
      panel.setAttribute('aria-busy', 'false');
      panel.scrollTop = panel.scrollHeight;
    }
  }
}

async function message(text) {
  send.disabled = true;
  try {
    const response = await fetch('/api/message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error();
    bubble(result.reply);
    if (result.email) await loadRows();
  } catch {
    bubble(
      'Не удалось подтвердить запись. Проверьте таблицу и соединение с локальным сервером.',
      'error',
    );
  } finally {
    send.disabled = false;
  }
}
form.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || send.disabled) return;
  bubble(text, 'mine');
  input.value = '';
  input.focus();
  message(text);
});

function showSheet() {
  if (document.hidden) return;
  if (!chat.childElementCount && !send.disabled) message('/start');
  loadRows();
}
refresh.addEventListener('click', loadRows);
document.addEventListener('visibilitychange', showSheet);
showSheet();

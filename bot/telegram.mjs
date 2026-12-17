import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

export const username = 'iloyouNova8174bot';
const logic = await readFile(new URL('logic.js', import.meta.url), 'utf8');
const parseMessage = runInNewContext(logic + '\nparseMessage', {});

export async function processMessage(msg, write) {
  if (msg?.chat?.type !== 'private' || !Number.isSafeInteger(msg.chat.id) || msg.from?.is_bot)
    return null;
  const { email, reply } = parseMessage(msg.text);
  if (!email) return reply;
  try {
    await write(email, msg.date);
    return reply;
  } catch {
    return 'Не удалось отправить заявку. Попробуйте ещё раз через минуту.';
  }
}

export function telegram(token) {
  return async (method, options = {}) => {
    try {
      const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options),
        redirect: 'error',
        signal: AbortSignal.timeout(method === 'getUpdates' ? 40000 : 15000),
      });
      const answer = await response.json();
      if (response.ok && answer.ok) return answer.result;
      if ([401, 409].includes(response.status)) return null;
    } catch {
      // Do not propagate fetch errors, which can include the secret in the URL.
    }
    throw new Error('Telegram ' + method);
  };
}

export async function receive(api, write, { offset = 0, checkpoint } = {}) {
  let backoff = 1000;
  for (;;) {
    let batch;
    try {
      batch = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] });
      if (batch === null) return;
      backoff = 1000;
    } catch {
      await sleep(backoff);
      backoff = Math.min(30000, backoff * 2);
      continue;
    }
    for (const update of batch) {
      if (!Number.isSafeInteger(update.update_id) || update.update_id < offset) continue;
      const text = await processMessage(update.message, write);
      offset = update.update_id + 1;
      if (checkpoint) await checkpoint(offset);
      if (text) {
        try {
          await api('sendMessage', { chat_id: update.message.chat.id, text });
        } catch {
          // A failed reply must never replay an already committed row.
          console.warn('Telegram не доставил подтверждение.');
        }
      }
    }
  }
}

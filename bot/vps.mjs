import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectSheets } from './sheets.mjs';
import { receive, telegram, username } from './telegram.mjs';

// Telegram retains updates for at most 24h and may randomize IDs after a week.
// Forget stale offsets in between, even when the process runs continuously.
const idleLimit = 48 * 60 * 60 * 1000;

async function openState(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'offset.json');
  let state;
  try {
    state = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { offset: 0, savedAt: 0 };
  }
  if (
    !Number.isSafeInteger(state?.offset) ||
    state.offset < 0 ||
    !Number.isSafeInteger(state.savedAt) ||
    state.savedAt < 0
  )
    throw new Error();

  async function save(offset, savedAt) {
    const temp = join(dir, randomUUID() + '.tmp');
    try {
      await writeFile(temp, JSON.stringify({ offset, savedAt }), {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
    state.offset = offset;
    state.savedAt = savedAt;
  }
  // Verify writes before accepting updates. A restart must not refresh the timestamp.
  await save(state.offset, state.savedAt);
  return { state, save };
}

export async function runBot(
  env,
  { makeApi = telegram, connect = connectSheets, now = Date.now, signal } = {},
) {
  let failure = 'Проверьте переменные окружения и файл токена.';
  try {
    const { SHEET_ID, GOOGLE_APPLICATION_CREDENTIALS, BOT_TOKEN_FILE, BOT_STATE_DIR } = env;
    if (
      ![SHEET_ID, GOOGLE_APPLICATION_CREDENTIALS, BOT_TOKEN_FILE, BOT_STATE_DIR].every((value) =>
        value?.trim(),
      )
    )
      throw new Error();
    const token = (await readFile(BOT_TOKEN_FILE, 'utf8')).trim();
    if (!/^\d+:[\w-]+$/.test(token)) throw new Error();

    failure = 'Не удалось подтвердить имя Telegram-бота.';
    const api = makeApi(token);
    const me = await api('getMe');
    if (!me?.is_bot || me.username?.toLowerCase() !== username.toLowerCase()) throw new Error();
    failure = 'Проверьте Telegram. Для чтения сообщений нужен пустой webhook.';
    if ((await api('getWebhookInfo'))?.url !== '') throw new Error();

    failure = 'Проверьте ключ Google, доступ и заголовки листа «Задача 2».';
    const write = await connect(SHEET_ID, GOOGLE_APPLICATION_CREDENTIALS);
    if (typeof write !== 'function') throw new Error();
    failure = 'Не удалось прочитать или записать состояние бота.';
    const { state, save } = await openState(BOT_STATE_DIR);
    const checkpoint = (offset) => save(offset, now());
    const expired = () => state.offset > 0 && now() - state.savedAt >= idleLimit;
    console.log('Бот @' + username + ' готов к приёму сообщений.');

    // End the current receive loop before changing its in-memory lower bound.
    const poll = (method, options) => {
      if (method === 'getUpdates' && (signal?.aborted || expired())) return null;
      return api(method, options);
    };
    while (!signal?.aborted) {
      if (expired()) await checkpoint(0);
      await receive(poll, write, { offset: state.offset, checkpoint });
      if (!signal?.aborted && !expired()) {
        failure = 'Чтение остановлено. Проверьте токен и отсутствие второго экземпляра бота.';
        throw new Error();
      }
    }
  } catch {
    // Never log errors containing raw Telegram URLs, Google credentials or message bodies.
    throw new Error(failure);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  try {
    await runBot(process.env, { signal: controller.signal });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

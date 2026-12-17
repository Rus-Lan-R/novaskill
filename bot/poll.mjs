import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { username, telegram, receive } from './telegram.mjs';

const preview = 'http://127.0.0.1:4173';

async function save(email) {
  // Delegate to the same serial writer as the local preview to avoid lost rows.
  const response = await fetch(preview + '/api/message', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: email }),
    signal: AbortSignal.timeout(20000),
    redirect: 'error',
  });
  if (!response.ok || (await response.json()).email !== email) throw new Error('Local storage');
}

// Default is in-memory only. A private token file can be provisioned once for the worker.
function connect() {
  const tokenFile = process.env.BOT_TOKEN_FILE;
  let busy = false;
  const server = createServer(async (req, res) => {
    const host = '127.0.0.1:' + server.address().port;
    const end = (status, text) => {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'same-origin',
        'Content-Security-Policy':
          "default-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; style-src 'unsafe-inline'",
      });
      res.end(
        '<!doctype html><html lang="ru"><meta charset="utf-8"><title>NovaSkill · Telegram</title><style>body{max-width:32em;margin:12vh auto;padding:1.5em;font:17px/1.6 system-ui;color:#14223d}input,button{display:block;font:inherit;margin:.8em 0;padding:.5em 1em;border:1px solid #b9c2d5;border-radius:8px}button{color:white;background:#174bdc;cursor:pointer}input{width:80%}</style><h2>NovaSkill · Telegram</h2>' +
          text +
          '</html>',
      );
    };
    if (req.headers.host !== host || req.url !== '/') return end(403, 'Нет доступа.');
    if (req.method === 'GET')
      return end(
        200,
        '<p>Локальный запуск @' +
          username +
          (tokenFile
            ? '. Сохранить ключ бота в закрытом файле вне проекта для подключения к Google Таблицам.</p>'
            : '. Адреса сохраняются в NovaSkill.xlsx на этом компьютере. Ключ действует в памяти процесса до остановки.</p>') +
          '<form method="post" autocomplete="off"><label>Токен от BotFather<input type="password" name="token" autocomplete="off" required maxlength="100"></label><button>Подключить бота</button></form>',
      );
    if (
      req.method !== 'POST' ||
      req.headers.origin !== 'http://' + host ||
      busy ||
      req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded' ||
      !(Number(req.headers['content-length']) <= 250)
    )
      return end(403, 'Запрос отклонён. Откройте локальную форму заново.');
    busy = true;
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const token = new URLSearchParams(body).get('token');
      if (!/^\d{6,}:[\w-]{30,}$/.test(token)) throw new Error();
      const api = telegram(token);
      const bot = await api('getMe');
      if (bot?.username?.toLowerCase() !== username.toLowerCase()) return end(400, 'Неверный бот.');
      if ((await api('getWebhookInfo'))?.url !== '') return end(409, 'У бота уже есть вебхук.');
      if (tokenFile) {
        await writeFile(tokenFile, token, { flag: 'wx', mode: 0o600 });
        end(200, 'Ключ проверен и сохранён. Можно запускать бота.');
        server.close();
        return;
      }
      if (
        !(
          await fetch(preview + '/api/rows', {
            signal: AbortSignal.timeout(5000),
            redirect: 'error',
          })
        ).ok
      )
        throw new Error();
      end(200, 'Бот @' + username + ' подключён. Проверьте /start в Telegram.');
      server.close();
      console.log('Локальный бот подключён. Для остановки нажмите Ctrl+C.');
      receive(api, save)
        .then(() => console.log('Локальный приём остановлен.'))
        .catch(() => console.error('Не удалось получить обновления.'));
    } catch {
      end(
        502,
        'Не удалось подключить бота. Проверьте ключ, подключение к Telegram и локальный сервер.',
      );
    } finally {
      busy = false;
    }
  });
  server.listen(0, '127.0.0.1', () =>
    console.log('http://127.0.0.1:' + server.address().port + '/'),
  );
}

async function runLocal(path) {
  const token = (await readFile(path, 'utf8')).trim();
  if (!/^\d{6,}:[\w-]{30,}$/.test(token)) throw new Error();
  const api = telegram(token);
  if ((await api('getMe'))?.username?.toLowerCase() !== username.toLowerCase()) throw new Error();
  if ((await api('getWebhookInfo'))?.url !== '') throw new Error();
  const status = await fetch(preview + '/api/rows', {
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  if (!status.ok) throw new Error();
  console.log('Локальный бот @' + username + ' подключён к NovaSkill.xlsx.');
  await receive(api, save);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.BOT_TOKEN_FILE && !process.argv.includes('--provision')) {
    await runLocal(process.env.BOT_TOKEN_FILE).catch(() => {
      console.error('Проверьте локальный сервер, файл токена и доступ к Telegram.');
      process.exitCode = 1;
    });
  } else connect();
}

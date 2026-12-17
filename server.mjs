import { execFile } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';

const root = import.meta.dirname;
const workbook = resolve(process.env.WORKBOOK || join(root, 'workbook/NovaSkill.xlsx'));
if (!existsSync(workbook)) {
  await mkdir(dirname(workbook), { recursive: true });
  try {
    await copyFile(join(root, 'workbook/template.xlsx'), workbook, constants.COPYFILE_EXCL);
  } catch (error) {
    // Another preview may have initialized the workbook during startup.
    if (error.code !== 'EEXIST') throw error;
  }
}

const runtime = join(
  homedir(),
  '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python',
);
const python = process.env.PYTHON || (existsSync(runtime) ? runtime : 'python3');
const run = promisify(execFile);
const logic = await readFile(join(root, 'bot/logic.js'), 'utf8');
const parseMessage = runInNewContext(logic + '\nparseMessage', {});

// Serialize read-modify-write operations so simultaneous messages cannot lose rows.
let pending = Promise.resolve();
function store(email = null) {
  const action = pending.then(async () => {
    const job = run(python, [join(root, 'local/store.py'), workbook], {
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
    });
    job.child.stdin.end(JSON.stringify(email));
    return JSON.parse((await job).stdout);
  });
  pending = action.catch(() => {});
  return action;
}

const files = new Map([
  ['/', 'site/index.html'],
  ['/index.html', 'site/index.html'],
  ['/style.css', 'site/style.css'],
  ['/app.js', 'site/app.js'],
  ['/mark.svg', 'site/mark.svg'],
  ['/moon.svg', 'site/moon.svg'],
  ['/bot/', 'local/index.html'],
  ['/bot/bot.css', 'local/bot.css'],
  ['/bot/bot.js', 'local/bot.js'],
  ['/NovaSkill.xlsx', workbook],
]);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

async function message(req, json) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json(415, { error: 'Ожидается application/json.' });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) return json(413, { error: 'Слишком длинное сообщение.' });
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return json(400, { error: 'Некорректный JSON.' });
  }
  if (typeof body?.text !== 'string') return json(400, { error: 'Нужно строковое поле text.' });
  const result = parseMessage(body.text, true);
  if (result.email) await store(result.email);
  json(200, result);
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  function json(status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  }

  const { host, origin } = req.headers;
  const port = server.address().port;
  if (
    ![`127.0.0.1:${port}`, `localhost:${port}`].includes(host) ||
    (origin !== undefined && origin !== 'http://' + host)
  ) {
    return json(403, { error: 'Доступ только с локального адреса.' });
  }

  const path = req.url.split('?')[0];
  try {
    if (path === '/api/message' && req.method === 'POST') return await message(req, json);
    if (!['GET', 'HEAD'].includes(req.method) || path === '/api/message') {
      return json(405, { error: 'Метод не поддерживается.' });
    }
    if (path === '/api/rows') return json(200, await store());
    if (path === '/bot') return res.writeHead(302, { Location: '/bot/' }).end();

    const file = /^\/fonts\/[\w.-]+\.(?:woff2|txt)$/.test(path) ? 'site' + path : files.get(path);
    if (!file) return json(404, { error: 'Страница не найдена.' });
    const data = await readFile(resolve(root, file));
    if (file === workbook) res.setHeader('Content-Disposition', 'attachment; filename="NovaSkill.xlsx"');
    res.writeHead(200, { 'Content-Type': types[extname(file)], 'Content-Length': data.length });
    res.end(data);
  } catch (err) {
    if (err.code === 'ENOENT' && !path.startsWith('/api/'))
      return json(404, { error: 'Файл не найден.' });
    json(500, {
      error: 'Не удалось открыть или обновить таблицу. Проверьте файл и установку openpyxl.',
    });
  }
});

server.listen(Number(process.env.PORT ?? 4173), '127.0.0.1', () => {
  console.log('NovaSkill — http://127.0.0.1:' + server.address().port + '/');
});

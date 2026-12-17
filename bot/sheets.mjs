import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { JWT } from 'google-auth-library';

const sheetsScope = 'https://www.googleapis.com/auth/spreadsheets';
const moscow = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

async function serviceAccount(path) {
  try {
    const { type, client_email: email, private_key: key } = JSON.parse(await readFile(path, 'utf8'));
    if (
      type !== 'service_account' ||
      typeof email !== 'string' ||
      !/^[a-z0-9._-]+@(?:[a-z0-9-]+\.)+gserviceaccount\.com$/i.test(email) ||
      typeof key !== 'string' ||
      !key.startsWith('-----BEGIN PRIVATE KEY-----') ||
      crypto.createPrivateKey(key).asymmetricKeyType !== 'rsa'
    ) {
      throw new Error();
    }
    // Never take token endpoints, delegated subjects or scopes from the input file.
    return new JWT({ email, key, scopes: [sheetsScope] });
  } catch {
    throw new Error('Проверьте JSON-ключ сервисного аккаунта Google.');
  }
}

export async function connectSheets(spreadsheetId, credentialsPath) {
  if (typeof spreadsheetId !== 'string' || !/^[\w-]+$/.test(spreadsheetId)) {
    throw new Error('Неверный идентификатор Google Таблицы.');
  }
  const client = await serviceAccount(credentialsPath);
  const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + spreadsheetId + '/values/';
  const range = (cells) => encodeURIComponent("'Задача 2'!" + cells);

  async function request(path, options) {
    const { token } = await client.getAccessToken();
    if (!token) throw new Error();
    // A lost append response may already have committed the row. Never replay a POST.
    const response = await fetch(base + path, {
      ...options,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error();
    return response.json();
  }

  let header;
  try {
    header = (await request(range('A1:B1')))?.values?.[0];
  } catch {
    throw new Error('Не удалось прочитать лист «Задача 2». Проверьте доступ сервисного аккаунта.');
  }
  if (header?.[0] !== 'Email' || header?.[1] !== 'Получено (МСК)') {
    throw new Error('Проверьте заголовки A1 и B1 на листе «Задача 2».');
  }

  return async function write(email, telegramDate) {
    try {
      if (typeof email !== 'string' || !email || !Number.isSafeInteger(telegramDate)) throw new Error();
      const timestamp = moscow.format(telegramDate * 1000).replace(/,\s*/, ' ');
      const result = await request(
        range('A:B') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS',
        {
          method: 'POST',
          body: JSON.stringify({ majorDimension: 'ROWS', values: [[email, timestamp]] }),
        },
      );
      const update = result?.updates;
      if (
        result?.spreadsheetId !== spreadsheetId ||
        update?.updatedRows !== 1 ||
        update.updatedColumns !== 2 ||
        update.updatedCells !== 2 ||
        !/^(?:'Задача 2'|Задача 2)!A([2-9]|[1-9]\d+):B\1$/.test(update.updatedRange)
      ) {
        throw new Error();
      }
    } catch {
      // Google and transport errors may contain credentials, the URL or the submitted row.
      throw new Error('Не удалось подтвердить запись на листе «Задача 2».');
    }
  };
}

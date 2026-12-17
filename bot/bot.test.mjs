import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = ['logic.js', 'Code.gs']
  .map((name) => readFileSync(new URL(name, import.meta.url), 'utf8'))
  .join('\n');

function fixture() {
  const state = { BOT_TOKEN: 'mock', SHEET_ID: 'demo' };
  const properties = {
    getProperty: (key) => state[key],
    setProperty: (key, value) => {
      state[key] = value;
    },
  };
  const requests = [];
  const rows = [];
  let locked = false;
  const lock = {
    waitLock() {
      assert.equal(locked, false);
      locked = true;
    },
    releaseLock() {
      assert.equal(locked, true);
      locked = false;
    },
  };
  const sheet = {
    getLastRow: () => rows.length + 1,
    getRange(...args) {
      if (args[0] === 'A1') return { getValue: () => 'Email' };
      assert.deepEqual(args, [rows.length + 2, 1, 1, 2]);
      return {
        setRichTextValues([cells]) {
          assert.ok(locked);
          rows.push(Array.from(cells, (cell) => cell.literal));
        },
      };
    },
  };
  const env = vm.createContext({
    PropertiesService: { getScriptProperties: () => properties },
    ScriptApp: { getService: () => ({ getUrl: () => 'https://example.org/exec' }) },
    LockService: { getScriptLock: () => lock },
    HtmlService: { createHtmlOutput: (body) => body },
    Utilities: {
      getUuid: () => 'key',
      formatDate(date, tz, pattern) {
        assert.equal(date.toISOString(), '2026-01-01T00:00:00.000Z');
        assert.equal(tz, 'Europe/Moscow');
        assert.equal(pattern, 'dd.MM.yyyy HH:mm:ss');
        return '01.01.2026 03:00:00';
      },
    },
    SpreadsheetApp: {
      openById: (id) => ({ getSheetByName: (name) => id === 'demo' && name === 'Задача 2' && sheet }),
      newRichTextValue: () => ({ setText: (literal) => ({ build: () => ({ literal }) }) }),
      flush() {
        assert.ok(locked);
      },
    },
    UrlFetchApp: {
      fetch(url, options) {
        assert.equal(locked, false);
        assert.equal(options.method, 'post');
        requests.push([url.split('/').pop(), JSON.parse(options.payload)]);
        return { getResponseCode: () => 200, getContentText: () => '{"ok":true}' };
      },
    },
  });
  vm.runInContext(source, env);
  function send(text, id = 1, key = 'key', type = 'private') {
    const message = { text, date: 1767225600, chat: { id: 1234, type } };
    const contents = JSON.stringify({ update_id: id, message });
    assert.equal(env.doPost({ pathInfo: key, postData: { contents } }), 'OK');
    assert.equal(locked, false);
  }
  return { env, state, requests, rows, send };
}

test('Preview accepts tags, subdomains, Cyrillic and preserves case', () => {
  const { env } = fixture();
  for (const email of [
    'First.Last+Tag@x.Example.com',
    'юзер@пример.рф',
    'a@a.xn--p1ai',
    'a@b.technology',
  ]) {
    const result = env.parseMessage('  ' + email + '\n', true);
    assert.equal(result.email, email);
    assert.match(result.reply, /заявка на обучение принята/);
  }
});

test('Commands and bad input return guidance without a write', () => {
  const { env, send, rows, requests } = fixture();
  env.setup();
  const inputs = [
    '/start',
    '/help@bot',
    '/start ref',
    '',
    null,
    undefined,
    'foo@',
    'a@@b.c',
    'a@b',
    'a..b@example.com',
    '.a@b.cc',
    'a@-b.com',
    'a@a..b.com',
    'a@b.123',
    'a@b.cc b@b.cc',
    'a@b.cc\ntext',
    'a'.repeat(65) + '@x.com',
    '=SUM(1)',
  ];
  inputs.forEach((text, id) => send(text, id));
  assert.equal(rows.length, 0);
  assert.equal(requests.length, 1 + inputs.length);
  assert.match(requests[1][1].text, /таблицу заявок/);
  assert.match(requests[2][1].text, /отдельным сообщением/);
  for (const [, body] of requests.slice(4)) {
    assert.doesNotMatch(body.text, /Задача 2|таблиц|вымышленн|локальн|тестов/);
    assert.match(body.text, /anna@example.com/);
  }
});

test('Webhook uses secret path and accepts private Telegram messages only', () => {
  const { env, send, requests, rows } = fixture();
  send('ignored@example.com');
  env.setup();
  assert.deepEqual(requests, [
    [
      'setWebhook',
      {
        url: 'https://example.org/exec/key',
        max_connections: 1,
        allowed_updates: ['message'],
      },
    ],
  ]);
  send('ignored@example.com', 1, 'bad-key');
  send('ignored@example.com', 2, 'key', 'group');
  for (const contents of ['{', 'null', '{}', '{"message": {}}']) {
    assert.equal(env.doPost({ pathInfo: 'key', postData: { contents } }), 'OK');
  }
  assert.equal(rows.length, 0);
  assert.equal(requests.length, 1);
});

test('Writes literal text and Moscow time once per update, with no personal data in properties', () => {
  const { env, send, state, rows, requests } = fixture();
  env.setup();
  send('=demo@example.org', 12);
  send('=demo@example.org', 12);
  send('=demo@example.org', 11);
  assert.deepEqual(rows, Array(2).fill(['=demo@example.org', '01.01.2026 03:00:00']));
  assert.equal(requests.length, 3);
  assert.equal(requests[1][0], 'sendMessage');
  assert.equal(requests[1][1].chat_id, 1234);
  assert.match(requests[1][1].text, /Готово/);
  assert.equal(state.RECENT_IDS, '[12,11]');
});

test('No false success if Sheets is unavailable', () => {
  const { env, send, state, rows, requests } = fixture();
  env.setup();
  state.SHEET_ID = 'other';
  send('demo@example.com');
  assert.equal(rows.length, 0);
  assert.match(requests[1][1].text, /Не удалось/);
});

test('A deployment needs configuration, and network errors never expose the token', () => {
  const { env, state } = fixture();
  delete state.BOT_TOKEN;
  assert.throws(() => env.setup(), /BOT_TOKEN/);
  state.BOT_TOKEN = 'mock';
  env.UrlFetchApp.fetch = (url) => {
    throw new Error(url);
  };
  assert.throws(() => env.setup(), /^Error: Ошибка Telegram API при вызове setWebhook$/);
});

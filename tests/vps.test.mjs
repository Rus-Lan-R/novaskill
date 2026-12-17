import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { username } from '../bot/telegram.mjs';
import { runBot } from '../bot/vps.mjs';

const day = 86_400_000;
const email = 'test@example.org';
const date = 1767225600;
const update = (update_id) => ({
  update_id,
  message: { text: email, date, chat: { type: 'private', id: 42 } },
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'novaskill-vps-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    SHEET_ID: 'fixture',
    BOT_TOKEN_FILE: join(dir, 'token'),
    GOOGLE_APPLICATION_CREDENTIALS: join(dir, 'google.json'),
    BOT_STATE_DIR: join(dir, 'state'),
  };
  await writeFile(env.BOT_TOKEN_FILE, '12345:mock-only\n');
  const offsets = [];
  const writes = [];
  const clock = { time: date * 1000 };
  const run = (batches, overrides = {}) => {
    const controller = new AbortController();
    return runBot(env, {
      signal: controller.signal,
      now: () => clock.time,
      connect:
        async () =>
        (...args) =>
          writes.push(args),
      makeApi: () => async (method, options) => {
        if (method === 'getMe') return { username, is_bot: true };
        if (method === 'getWebhookInfo') return { url: '' };
        if (method !== 'getUpdates') return true;
        offsets.push(options.offset);
        if (!batches.length) {
          controller.abort();
          return null;
        }
        const batch = batches.shift();
        return typeof batch === 'function' ? batch() : batch;
      },
      ...overrides,
    });
  };
  return { env, path: join(env.BOT_STATE_DIR, 'offset.json'), run, writes, offsets, clock };
}

test('Wrong bot, webhook, missing settings and Sheets errors fail before polling', async (t) => {
  const { run, offsets, env } = await fixture(t);
  const makeApi = () => async (method) =>
    method === 'getMe' ? { is_bot: true, username } : { url: 'https://example.org' };
  await assert.rejects(run([], { makeApi }), /webhook/);
  await assert.rejects(
    run([], { makeApi: () => async () => ({ is_bot: true, username: 'other' }) }),
    /имя/,
  );
  const connect = async () => {
    throw new Error('sensitive-data');
  };
  await assert.rejects(
    run([], { connect }),
    (error) => error.message.includes('Google') && !error.message.includes('sensitive-data'),
  );
  delete env.BOT_STATE_DIR;
  await assert.rejects(run([]), /переменные/);
  assert.deepEqual(offsets, []);
});

test('Private checkpoint survives restart and skips replayed updates', async (t) => {
  const { run, writes, path, env, offsets, clock } = await fixture(t);
  await run([[update(100)]]);
  await run([[update(100), update(101)]]);
  assert.deepEqual(offsets, [0, 101, 101, 102]);
  assert.deepEqual(writes, [
    [email, date],
    [email, date],
  ]);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { offset: 102, savedAt: clock.time });
  assert.deepEqual(await readdir(env.BOT_STATE_DIR), ['offset.json']);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test('Idle process and cold restart both accept randomized lower Telegram IDs', async (t) => {
  const { run, offsets, clock, writes } = await fixture(t);
  await run([
    [update(200)],
    () => {
      clock.time += 8 * day;
      return [];
    },
    [update(20)],
  ]);
  clock.time += 8 * day;
  await run([[update(2)]]);
  assert.deepEqual(offsets, [0, 201, 0, 21, 0, 3]);
  assert.equal(writes.length, 3);
});

test('Conflicting pollers and malformed state stop safely', async (t) => {
  const { run, offsets, path } = await fixture(t);
  await assert.rejects(run([null]), /второго экземпляра/);
  await writeFile(path, '{"offset":-1,"savedAt":123}');
  await assert.rejects(run([]), /состояние/);
  assert.deepEqual(offsets, [0]);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processMessage, receive } from '../bot/telegram.mjs';

const chat = { type: 'private', id: 113 };
const email = 'test+123@example.org';

test('Private chat commands and invalid messages never write an email', async () => {
  const writes = [];
  const service = (data) => processMessage(data, async (value) => writes.push(value));
  assert.match(await service({ chat, text: '/start' }), /NovaSkill/);
  assert.match(await service({ chat, text: '/help' }), /отдельным сообщением/);
  assert.match(await service({ chat, text: 'wrong@' }), /После @ не хватает домена/);
  assert.equal(await service({ chat: { ...chat, type: 'group' }, text: email }), null);
  assert.equal(await service({ chat, from: { is_bot: true }, text: email }), null);
  assert.deepEqual(writes, []);
  assert.match(await service({ chat, text: email }), /заявка на обучение принята/);
  assert.deepEqual(writes, [email]);
  const error = await processMessage({ chat, text: email }, async () => {
    throw new Error('db');
  });
  assert.match(error, /Не удалось/);
});

test('Telegram offset advances for ignored messages and prevents duplicate writes', async () => {
  const updates = [1, 1, 2, 3].map((update_id) => ({
    update_id,
    message: update_id === 3 ? undefined : { chat, text: email },
  }));
  const writes = [],
    offsets = [],
    replies = [];
  await receive(
    async (method, opts) => {
      if (method === 'getUpdates') {
        offsets.push(opts.offset);
        return offsets.length === 1 ? updates : null;
      }
      replies.push(opts.chat_id);
    },
    async (value) => writes.push(value),
  );
  assert.deepEqual(writes, [email, email]);
  assert.deepEqual(replies, [chat.id, chat.id]);
  assert.deepEqual(offsets, [0, 4]);
});

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { JWT } from 'google-auth-library';
import { connectSheets } from '../bot/sheets.mjs';

const id = 'test_sheet-ID';
const email = '=tag+123@example.org';
const account = {
  type: 'service_account',
  client_email: 'demo@test.iam.gserviceaccount.com',
  private_key: '-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----',
};
const headers = { values: [['Email', 'Получено (МСК)']] };
const updated = {
  spreadsheetId: id,
  updates: { updatedRows: 1, updatedColumns: 2, updatedCells: 2, updatedRange: "'Задача 2'!A12:B12" },
};

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'nova-sheets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'account.json');
  await writeFile(path, JSON.stringify(account));
  // No actual key, token exchange or Sheets traffic.
  const auth = t.mock.method(JWT.prototype, 'getAccessToken', async () => ({ token: 'fake-token' }));
  t.mock.method(crypto, 'createPrivateKey', (key) => {
    if (key !== account.private_key) throw new Error('invalid fake key');
    return { asymmetricKeyType: 'rsa' };
  });
  const network = t.mock.method(globalThis, 'fetch', async (_, options) =>
    Response.json(options.method === 'POST' ? updated : headers),
  );
  return { path, auth, network };
}

test('Connect verifies the headers using only Sheets scope and writes a literal address with Moscow time', async (t) => {
  const { path, auth, network } = await fixture(t);
  const write = await connectSheets(id, path);
  assert.equal(network.mock.callCount(), 1);
  const client = auth.mock.calls[0].this;
  assert.deepEqual(client.scopes, ['https://www.googleapis.com/auth/spreadsheets']);
  assert.equal(client.email, account.client_email);
  assert.equal(client.subject, undefined);
  const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + id + "/values/'Задача 2'!";
  assert.equal(decodeURIComponent(network.mock.calls[0].arguments[0]), base + 'A1:B1');

  await write(email, Date.UTC(2025, 11, 31, 21, 4, 5) / 1000);
  assert.equal(network.mock.callCount(), 2);
  const [url, options] = network.mock.calls[1].arguments;
  assert.equal(
    decodeURIComponent(url),
    base + 'A:B:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS',
  );
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.Authorization, 'Bearer fake-token');
  assert.deepEqual(JSON.parse(options.body), {
    majorDimension: 'ROWS',
    values: [[email, '01.01.2026 00:04:05']],
  });
});

test('Reject malformed or non-service credentials and invalid sheet IDs before authentication', async (t) => {
  const { path, auth, network } = await fixture(t);
  await assert.rejects(connectSheets('unsafe/other', path), /идентификатор/);
  for (const value of [
    '{',
    JSON.stringify({ ...account, type: 'authorized_user' }),
    JSON.stringify({ ...account, client_email: email }),
    JSON.stringify({ ...account, private_key: account.private_key + 'malformed' }),
  ]) {
    await writeFile(path, value);
    await assert.rejects(connectSheets(id, path), /JSON-ключ/);
  }
  assert.equal(auth.mock.callCount(), 0);
  assert.equal(network.mock.callCount(), 0);
});

test('No writer is returned for a missing or mismatched header or a read error', async (t) => {
  const { path, auth, network } = await fixture(t);
  for (const row of [[], ['Name', 'Получено (МСК)'], ['Email', 'UTC']]) {
    network.mock.mockImplementationOnce(async () => Response.json({ values: [row] }));
    await assert.rejects(connectSheets(id, path), /заголовки/);
  }
  auth.mock.mockImplementationOnce(async () => {
    throw new Error(account.private_key);
  });
  await assert.rejects(connectSheets(id, path), (err) => {
    assert.match(err.message, /Не удалось прочитать/);
    assert.doesNotMatch(err.stack, /FAKE/);
    return true;
  });
  assert.equal(network.mock.callCount(), 3);
});

test('Failed, partial and ambiguous writes do not leak data or retry', async (t) => {
  const { path, network } = await fixture(t);
  const write = await connectSheets(id, path);
  for (const response of [
    async () => Response.json({ error: email }, { status: 503 }),
    async () => Response.json({ ...updated, updates: { ...updated.updates, updatedCells: 1 } }),
    async () =>
      Response.json({ ...updated, updates: { ...updated.updates, updatedRange: "'Задача 2'!A1:B1" } }),
    async () => {
      throw new Error(email + ' fake-token');
    },
  ]) {
    const before = network.mock.callCount();
    network.mock.mockImplementationOnce(response);
    await assert.rejects(write(email, 1767225600), (err) => {
      assert.match(err.message, /Не удалось подтвердить/);
      assert.doesNotMatch(err.stack, /example\.org|fake-token/);
      assert.equal(err.cause, undefined);
      return true;
    });
    assert.equal(network.mock.callCount(), before + 1);
  }
});

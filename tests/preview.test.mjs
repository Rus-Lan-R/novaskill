import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright';

const root = new URL('../', import.meta.url);
let browser, preview, address, dir, file;
async function startPreview() {
  preview = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT: '0', WORKBOOK: file },
  });
  const [startup] = await once(preview.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  address = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)[0];
}
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nova-preview-'));
  file = join(dir, 'workbook', 'NovaSkill.xlsx');
  await startPreview();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  preview?.kill();
  if (dir) await rm(dir, { recursive: true, force: true });
});
async function open(t, width = 1366, path = '') {
  const page = await browser.newPage({
    viewport: { width, height: 760 },
    reducedMotion: 'reduce',
    hasTouch: width < 500,
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push([r.status(), r.url()]);
  });
  await page.route('**/*', (route) => {
    if (route.request().url().startsWith(address)) return route.continue();
    errors.push(route.request().url());
    return route.abort();
  });
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(address + path);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

for (const width of [1366, 360]) {
  test('Interactive report at ' + width + 'px', async (t) => {
    const page = await open(t, width);
    const read = (id) => page.locator('#' + id).innerText();
    assert.deepEqual(await page.locator('.staff-kpis dd').allTextContents(), ['7', '10', '12']);
    const summary = await page.locator('.staff-kpis').boundingBox();
    assert.ok(
      summary.y + summary.height < 640,
      'Full staffing plan should be visible without scrolling',
    );
    assert.deepEqual(await page.locator('#curves text').allTextContents(), [
      '92',
      '127',
      '176',
      '9',
      '14',
      '18',
    ]);
    assert.equal(await read('warmChange'), '+39% к июлю');
    assert.equal(await read('hotChange'), '+29% к июлю');
    for (const [month, a, b, ratio] of [
      ['Июнь', 92, 9, '10,2'],
      ['Июль', 127, 14, '9,1'],
      ['Август', 176, 18, '9,8'],
    ]) {
      const button = page.getByRole('button', { name: month });
      if (width < 500) await button.tap();
      else await button.click();
      assert.equal(await button.getAttribute('aria-pressed'), 'true');
      assert.equal(+(await read('warm')), a);
      assert.equal(+(await read('hot')), b);
      assert.ok((await read('ratio')).includes(ratio));
      assert.equal(await page.locator('#months .active').innerText(), month);
    }
    await page.locator('#months b').first().click();
    assert.equal(await read('warm'), '92');
    for (const [label, expected] of [
      ['Горячие заявки', ['100%', '82%', '61%', '43%']],
      ['Тёплые контакты', ['100%', '64%', '18%', '7%']],
    ]) {
      await page.getByRole('button', { name: label }).click();
      assert.deepEqual(await page.locator('#stages strong').allTextContents(), expected);
      assert.deepEqual(await page.locator('#stages .warm .percent').allTextContents(), [
        '100%',
        '64%',
        '18%',
        '7%',
      ]);
      assert.deepEqual(await page.locator('#stages .hot .percent').allTextContents(), [
        '100%',
        '82%',
        '61%',
        '43%',
      ]);
      assert.equal(await read('drop'), label === 'Горячие заявки' ? '−21 п. п.' : '−46 п. п.');
    }
    await page.click('#recommend');
    assert.ok(await page.getByRole('dialog').isVisible());
    await page.keyboard.press('Escape');
    assert.ok(await page.getByRole('dialog').isHidden());
    await page.click('#recommend');
    await page.click('button.close');
    assert.ok(await page.getByRole('dialog').isHidden());
    await page.click('#recommend');
    await page.click('#toStaff');
    assert.ok(page.url().endsWith('#staff'));
    const range = page.getByRole('slider');
    await range.press('Home');
    assert.ok(await page.isDisabled('#minus'));
    for (let n = 4; n <= 12; n++) {
      assert.equal(await read('count'), String(n));
      assert.equal(await read('status'), n < 7 ? 'Дефицит' : n === 7 ? 'Баланс' : 'Резерв');
      assert.equal(await read('work'), (Math.round(480 / n) / 10).toString().replace('.', ',') + ' ч');
      assert.ok((await read('capacity')).includes(Math.round(4800 / (n * 7)) + '%'));
      assert.ok((await read('scenario')).includes(Math.ceil((7 * n) / 5) + ' человек'));
      assert.equal(await read('hours'), 7 * n + ' ч');
      assert.ok((await read('balance')).includes(Math.abs(48 - 7 * n) + ' ч'));
      if (n < 12) await page.click('#plus');
    }
    assert.ok(await page.isDisabled('#plus'));
    await page.click('#minus');
    assert.equal(await range.inputValue(), '11');
    const box = await range.boundingBox();
    await page.mouse.click(box.x + box.width * 0.375, box.y + box.height / 2);
    assert.equal(await read('status'), 'Баланс');
  });
}

for (const [width, height] of [
  [360, 740],
  [320, 568],
  [1024, 480],
]) {
  test(`Recommendation stays readable and actionable at ${width}×${height}`, async (t) => {
    const page = await open(t, width);
    await page.setViewportSize({ width, height });
    await page.click('#recommend');
    const dialog = page.locator('#decision');
    // A locator click alone would auto-scroll a clipped button into view.
    const fullyVisible = async (selector) => {
      const visible = await page.locator(selector).evaluate(
        (el) =>
          new Promise((resolve) => {
            const observer = new IntersectionObserver(([entry]) => {
              observer.disconnect();
              const { x, y, width, height } = entry.boundingClientRect;
              const hit = document.elementFromPoint(x + width / 2, y + height / 2);
              resolve(entry.intersectionRatio > 0.999 && el.contains(hit) && !el.disabled);
            });
            observer.observe(el);
          }),
      );
      assert.ok(visible, selector + ' is clipped or obstructed');
    };
    await fullyVisible('#toStaff');
    await fullyVisible('.close');
    await fullyVisible('#decision-title');
    await fullyVisible('.decision-body');
    const body = dialog.locator('.decision-body');
    assert.equal(await body.locator('li').count(), 3);
    const readable = await body.evaluate((el) => {
      if (el.scrollTop !== 0 || el.scrollWidth > el.clientWidth + 1) return false;
      const canScroll = ['auto', 'scroll'].includes(getComputedStyle(el).overflowY);
      if (el.scrollHeight > el.clientHeight && !canScroll) return false;
      const range = document.createRange();
      range.selectNodeContents(el);
      const { top, bottom } = el.getBoundingClientRect();
      const lines = [...range.getClientRects()].filter((r) => r.height > 0);
      if (!lines.length || lines.some((r) => r.top < top - 1)) return false;
      el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
      range.selectNodeContents(el.querySelector('li:last-child'));
      const end = [...range.getClientRects()].at(-1)?.bottom;
      const footer = document.querySelector('#toStaff').getBoundingClientRect();
      return end > top && end <= Math.min(bottom, footer.top) + 1;
    });
    assert.ok(readable, 'All recommendation text must be reachable by scrolling the body');
    await fullyVisible('.close');
    await fullyVisible('#toStaff');
    await page.click('.close');
    await page.click('#recommend');
    assert.equal(await body.evaluate((el) => el.scrollTop), 0, 'Reopen at the first step');
    await page.click('#toStaff');
    assert.ok(await dialog.isHidden());
    assert.ok(page.url().endsWith('#staff'));
    await fullyVisible('#people');
  });
}

test('Responsive layout has no horizontal overflow', async (t) => {
  const page = await open(t);
  for (const width of [
    320, 350, 355, 356, 360, 375, 390, 401, 440, 560, 580, 581, 600, 601, 768, 780, 781, 800, 860, 861,
    960, 1000, 1001, 1024, 1151, 1160, 1161, 1440, 1920,
  ]) {
    await page.setViewportSize({ width, height: 740 });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    const overflow = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          'body, section, .switch, .row, .heading, .simulator, .label, .response, .pair, .stage, .stage-cell, .staff-kpis, .readings, .metrics',
        ),
      ]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.className || el.tagName),
    );
    assert.deepEqual(overflow, [], width + 'px ' + overflow.join(','));
  }
});
test('Local chat initializes the workbook, rejects invalid input and preserves rows after restart', async (t) => {
  assert.deepEqual(await readFile(file), await readFile(new URL('workbook/template.xlsx', root)));
  assert.deepEqual(await (await fetch(address + 'api/rows')).json(), { rows: [] });
  const page = await open(t, 360, 'bot/');
  await page.waitForSelector('#messages p');
  await page.waitForFunction(() => !document.querySelector('#state').textContent.includes('Загружаем'));
  const prior = await page.locator('tbody tr').count();
  const send = async (text) => {
    await page.fill('input', text);
    const result = page.waitForResponse((r) => r.url() === address + 'api/message');
    await page.getByRole('button', { name: 'Отправить' }).tap();
    return (await result).json();
  };
  const original = await readFile(file);
  assert.equal((await send('wrong@')).email, null);
  assert.deepEqual(await readFile(file), original);
  for (const email of ['Tester+tag@example.org', 'пример@почта.рф', '=tag@example.org']) {
    assert.equal((await send(email)).email, email);
    await page.waitForSelector('form button:enabled');
    assert.equal(await page.locator('tbody tr:last-child td:first-child').textContent(), email);
  }
  await page.reload();
  await page.waitForSelector('tbody tr');
  assert.equal(await page.locator('tbody tr').count(), prior + 3);
  const downloaded = await fetch(address + 'NovaSkill.xlsx');
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), await readFile(file));
  assert.notDeepEqual(await readFile(file), original);
  const saved = await readFile(file);
  preview.kill();
  await once(preview, 'exit');
  await startPreview();
  assert.deepEqual(await readFile(file), saved);
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 360);
  assert.equal(
    (
      await fetch(address + 'api/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://example.org' },
        body: '{}',
      })
    ).status,
    403,
  );
});
test('Automated WCAG 2 A/AA checks on report, recommendation and chat', async (t) => {
  const issues = [];
  for (const path of ['', 'bot/']) {
    const page = await open(t, 1280, path);
    await page.addScriptTag({ path: 'node_modules/axe-core/axe.min.js' });
    for (const modal of path ? [false] : [false, true]) {
      if (modal) await page.click('#recommend');
      const violations = await page.evaluate(async () => {
        const result = await window.axe.run({
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
        });
        return result.violations.map((v) => [
          v.id,
          v.nodes.map((n) => [n.target.join(' '), n.failureSummary]),
        ]);
      });
      issues.push(...violations);
    }
  }
  assert.deepEqual(issues, []);
});

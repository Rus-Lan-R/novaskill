// Standalone Apps Script (V8). Include logic.js as a second script file.
// Set BOT_TOKEN and SHEET_ID in Script Properties, deploy as a web app
// (execute as owner, access Anyone), then run setup() from the editor.
function setup() {
  const script = PropertiesService.getScriptProperties();
  const url = ScriptApp.getService().getUrl();
  if (!url || !url.endsWith('/exec')) throw new Error('Опубликуйте веб-приложение.');
  if (!script.getProperty('BOT_TOKEN')) throw new Error('Укажите BOT_TOKEN.');
  targetSheet_(script);
  const key = script.getProperty('WEBHOOK_KEY') || Utilities.getUuid();
  script.setProperty('WEBHOOK_KEY', key);
  telegram_(script, 'setWebhook', {
    url: url + '/' + key,
    max_connections: 1,
    allowed_updates: ['message'],
  });
}

function targetSheet_(script) {
  const id = script.getProperty('SHEET_ID');
  if (!id) throw new Error('Укажите SHEET_ID.');
  const sheet = SpreadsheetApp.openById(id).getSheetByName('Задача 2');
  if (!sheet || sheet.getRange('A1').getValue() !== 'Email') {
    throw new Error('Проверьте лист «Задача 2» и заголовок Email в A1.');
  }
  return sheet;
}

function telegram_(script, method, body) {
  const token = script.getProperty('BOT_TOKEN');
  try {
    const response = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(body),
      muteHttpExceptions: true,
      followRedirects: false,
    });
    if (response.getResponseCode() === 200 && JSON.parse(response.getContentText()).ok) return;
  } catch (_) {
    // Fetch errors may contain the request URL, including the bot token.
  }
  throw new Error('Ошибка Telegram API при вызове ' + method);
}

function doPost(e) {
  const ack = HtmlService.createHtmlOutput('OK');
  const script = PropertiesService.getScriptProperties();
  const key = script.getProperty('WEBHOOK_KEY');
  if (!key || !e || e.pathInfo !== key || !e.postData) return ack;
  let update;
  try {
    update = JSON.parse(e.postData.contents);
  } catch (_) {
    return ack;
  }
  const msg = update && update.message;
  if (
    !msg ||
    !msg.chat ||
    msg.chat.type !== 'private' ||
    !Number.isSafeInteger(msg.chat.id) ||
    !Number.isSafeInteger(update.update_id) ||
    (msg.from && msg.from.is_bot)
  )
    return ack;

  const result = parseMessage(msg.text);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    // Store delivery IDs only. A new message with the same email is a new entry.
    const ids = JSON.parse(script.getProperty('RECENT_IDS') || '[]');
    if (ids.includes(update.update_id)) return ack;
    if (result.email) {
      try {
        const sheet = targetSheet_(script);
        const date = Number.isInteger(msg.date) ? new Date(msg.date * 1000) : new Date();
        const time = Utilities.formatDate(date, 'Europe/Moscow', 'dd.MM.yyyy HH:mm:ss');
        // Explicit rich text makes even a leading "=" a literal, never a formula.
        const cells = [result.email, time].map((s) =>
          SpreadsheetApp.newRichTextValue().setText(s).build(),
        );
        sheet.getRange(sheet.getLastRow() + 1, 1, 1, 2).setRichTextValues([cells]);
        SpreadsheetApp.flush();
      } catch (_) {
        result.reply = 'Не удалось сохранить адрес. Пришлите его ещё раз чуть позже.';
      }
    }
    ids.push(update.update_id);
    script.setProperty('RECENT_IDS', JSON.stringify(ids.slice(-256)));
  } finally {
    lock.releaseLock();
  }
  telegram_(script, 'sendMessage', { chat_id: msg.chat.id, text: result.reply });
  return ack;
}

// Shared by the chat preview, the local Telegram bot and the VPS service.
function parseMessage(text, localDemo = false) {
  const value = typeof text === 'string' ? text.trim() : '';
  const example = 'anna@example.com';
  const prompt = (reply) => ({ email: null, reply });
  if (/^\/start(?:@\w+)?(?:\s|$)/i.test(value)) {
    const notice = localDemo
      ? 'В этом чате адрес сохранится только на вашем компьютере.'
      : 'Адрес будет виден всем, у кого есть ссылка на таблицу заявок.';
    return prompt(
      'Здравствуйте! Чтобы оставить заявку на обучение в NovaSkill, отправьте свой email.\n\n' +
        notice,
    );
  }
  if (/^\/help(?:@\w+)?(?:\s|$)/i.test(value)) {
    return prompt(
      'Пришлите email отдельным сообщением, например ' +
        example +
        '. Имя и номер телефона не нужны.',
    );
  }
  if (!validEmail_(value)) {
    if (!value || /\s/.test(value) || /.+@.+@/.test(value)) {
      return prompt('Отправьте один email без дополнительного текста, например ' + example + '.');
    }
    if (/^[^@]+@$/.test(value))
      return prompt('После @ не хватает домена. Пришлите полный адрес, например ' + example + '.');
    if (value.startsWith('@'))
      return prompt('В адресе не хватает имени перед @. Например, ' + example + '.');
    if (!value.includes('@'))
      return prompt('В адресе не хватает @. Пришлите email в формате ' + example + '.');
    return prompt(
      'Похоже, в адресе опечатка. Проверьте его и отправьте ещё раз. Пример — ' + example + '.',
    );
  }
  return { email: value, reply: 'Готово! Ваша заявка на обучение принята.' };
}

function validEmail_(value) {
  if (value.length > 254) return false;
  const parts = value.split('@');
  if (parts.length !== 2) return false;
  const [name, domain] = parts;
  if (name.length > 64 || !/^[\p{L}\p{M}\p{N}.!#$%&'*+/=?^_`{|}~-]+$/u.test(name)) return false;
  if (name.startsWith('.') || name.endsWith('.') || name.includes('..')) return false;
  const labels = domain.split('.');
  if (labels.length < 2 || !/^(?:\p{L}{2,}|xn--[a-z0-9-]+)$/iu.test(labels[labels.length - 1]))
    return false;
  return labels.every((label) => /^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?$/u.test(label));
}

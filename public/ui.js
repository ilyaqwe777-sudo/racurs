export const $ = (selector, root = document) => root.querySelector(selector);
export const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
export const icon = name => `<i class="i icon-${name}" aria-hidden="true"></i>`;
export const money = amount => new Intl.NumberFormat('ru-RU').format(amount) + ' ₽';
export const formatDay = local => new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
}).format(new Date(local.slice(0, 10) + 'T12:00:00Z'));
export const slotLabel = slot => formatDay(slot.localTime) + ', ' + slot.localTime.slice(11, 16);
export const shortTime = at => new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit', minute: '2-digit',
}).format(at);
export const cityList = cities => cities.map(escape).join(', ');
export const statusNames = {
  pending: 'Ждёт ответа', quoted: 'Предложена цена', confirmed: 'Подтверждён', cancelled: 'Отменён', expired: 'Срок истёк', completed: 'Завершён',
};
export const stateBadge = status => `<span class="status status-${status}">${statusNames[status]}</span>`;
export const noContent = (symbol, title, copy, cta = '') => `
  <div class="empty">
    <div class="empty-icon">${icon(symbol)}</div>
    <h2>${title}</h2><p>${copy}</p>${cta}
  </div>`;
export const field = (label, content, wide = false) => `<label class="field${wide ? ' field-wide' : ''}"><span>${label}</span>${content}</label>`;
export const errorLine = '<p class="form-error" data-form-error role="alert" hidden></p>';
export const tab = (href, label, glyph, active) =>
  `<a class="tab${active ? ' active' : ''}" href="${href}"${active ? ' aria-current="page"' : ''}>${icon(glyph)}${label}</a>`;
export const normalize = value => value.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е');
export function stored(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
export function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}
export async function api(path, method = 'GET', data) {
  const options = { method, cache: 'no-store' };
  if (method !== 'GET') {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data || {});
  }
  let response;
  try { response = await fetch('/api' + path, options); }
  catch { throw new Error('Проверьте подключение к интернету и попробуйте ещё раз.'); }
  const value = await response.json().catch(() => null);
  if (!response.ok || value === null) {
    throw Object.assign(new Error(value?.error || 'Сервис временно недоступен. Попробуйте ещё раз.'), { status: response.status });
  }
  return value;
}
export async function fileData(file) {
  if (file.size > 6_000_000) throw new Error('Размер одной фотографии — до 6 МБ.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let raw = '';
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    raw += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  }
  return { name: file.name, data: btoa(raw) };
}

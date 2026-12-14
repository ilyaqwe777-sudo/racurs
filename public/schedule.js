import { normalize } from './ui.js';

export function searchOrders(orders, filters) {
  const needle = normalize(filters.query || '');
  const result = orders.filter(order =>
    (!filters.status || order.status === filters.status) &&
    (!filters.day || order.localTime.startsWith(filters.day)) &&
    normalize([order.client, order.photographer, order.type, order.city, order.id].join(' ')).includes(needle));
  if (filters.sort === 'date') result.sort((a,b) => a.start - b.start);
  return result;
}

const utc = ms => new Date(ms).toISOString().replaceAll(/[-:]/g, '').slice(0,15) + 'Z';
const text = s => s.replaceAll(/([\\;,])/g, '\\$1').replaceAll(/\r\n|\r|\n/g, '\\n');
function fold(line) {
  const encoder = new TextEncoder();
  let length = 0, out = '';
  for (const c of line) {
    const bytes = encoder.encode(c).length;
    if (length + bytes > 75) { out += '\r\n '; length = 1; }
    out += c;
    length += bytes;
  }
  return out;
}

export function calendarEvent(order) {
  if (order.status !== 'confirmed') throw new Error('В календарь можно добавить подтверждённую съёмку.');
  return [
    'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Rakurs//Bookings//RU','BEGIN:VEVENT',
    'UID:' + order.id + '@ra.ru', 'DTSTAMP:' + utc(Date.now()),
    'DTSTART:' + utc(order.start), 'DTEND:' + utc(order.start + order.package.duration * 60000),
    'SUMMARY:' + text(order.type + ' съёмка · ' + (order.photographerSide ? order.client : order.photographer)),
    'LOCATION:' + text([order.city, order.location].filter(Boolean).join(', ')),
    'END:VEVENT','END:VCALENDAR','',
  ].map(fold).join('\r\n');
}

export function saveCalendar(order) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([calendarEvent(order)], { type: 'text/calendar;charset=utf-8' }));
  link.download = 'rakurs-' + order.id + '.ics';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

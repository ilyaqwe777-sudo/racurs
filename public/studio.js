import { escape as e, icon, money, slotLabel, shortTime, tab, stateBadge, noContent, field, errorLine } from './ui.js';

const timezones = {
  'Europe/Kaliningrad': 'Калининград (МСК−1)',
  'Europe/Moscow': 'Москва (МСК)',
  'Europe/Samara': 'Самара (МСК+1)',
  'Asia/Yekaterinburg': 'Екатеринбург (МСК+2)',
  'Asia/Omsk': 'Омск (МСК+3)',
  'Asia/Novosibirsk': 'Новосибирск (МСК+4)',
  'Asia/Irkutsk': 'Иркутск (МСК+5)',
  'Asia/Yakutsk': 'Якутск (МСК+6)',
  'Asia/Vladivostok': 'Владивосток (МСК+7)',
  'Asia/Magadan': 'Магадан (МСК+8)',
  'Asia/Kamchatka': 'Камчатка (МСК+9)',
};
const zoneSelect = (selected = 'Europe/Moscow') => `<select name="timezone">${Object.entries(timezones)
  .map(([zone, label]) => `<option value="${zone}"${zone === selected ? ' selected' : ''}>${label}</option>`).join('')}</select>`;

export function studioTabs(active, user) {
  return `<div class="workspace-tabs">
    ${tab('#studio', 'Заказы', 'inbox', active === 'orders')}
    ${user.demo ? '' : tab('#studio/calendar', 'Календарь', 'calendar-days', active === 'calendar')}
    ${user.demo ? '' : tab('#studio/profile', 'Мой профиль', 'user-round', active === 'profile')}
  </div>`;
}

function demoSwitch(user) {
  if (!user?.demo) return '';
  const next = user.role === 'client' ? 'photographer' : 'client';
  return `<button class="button button-outline" data-action="demo-switch" data-role="${next}">${icon('refresh-cw')} ${next === 'client' ? 'Роль клиента' : 'Роль фотографа'}</button>`;
}

function tools(user, canSwitch = true) {
  return `<div class="workspace-actions">${canSwitch ? demoSwitch(user) : ''}<button class="button button-outline" data-action="logout">${icon('log-out')} Выйти</button></div>`;
}

export function invitePhotographer(user) {
  return `<div class="wrap interior"><a href="#catalog" class="back-link">${icon('arrow-left')} К фотографам</a>
    ${noContent('camera', 'Кабинет фотографа', 'Создайте профиль, заполните портфолио, добавьте свободное время и принимайте заказы.',
      `<div class="cta-group"><button class="button button-primary" data-action="register" data-role="photographer">Зарегистрироваться</button>
      <button class="button button-outline" data-action="login" data-role="photographer">Войти</button>
      <button class="button button-outline" data-action="demo-switch" data-role="photographer">Попробовать демо</button></div>`)}
    ${user ? '<p class="form-hint centered">Выполнен вход в аккаунт клиента.</p>' : ''}
  </div>`;
}
export function inviteClient() {
  return `<div class="wrap interior">${noContent('calendar-days', 'Мои съёмки', 'Войдите, чтобы посмотреть свои заказы, переписку и галереи.',
    '<button class="button button-primary" data-action="login">Войти</button>')}</div>`;
}

export function orderList(orders, user) {
  const photographer = user.role === 'photographer';
  return `<div class="wrap interior">
    <div class="workspace-title"><div><h1>${photographer ? 'Кабинет фотографа' : 'Мои съёмки'}</h1>
      <p>${photographer ? 'Заявки и подтверждённые съёмки' : 'Заказы, переписка и фотографии'}</p></div>${tools(user)}</div>
    ${photographer ? studioTabs('orders', user) : ''}
    ${user.demo ? '<p class="notice">Демо-режим. Смените роль, чтобы посмотреть тот же заказ с другой стороны.</p>' : ''}
    ${orders.length ? `<div class="order-list">${orders.map(order => `<a href="#orders/${e(order.id)}" class="panel order-line">
      <span class="order-glyph">${icon('calendar-days')}</span>
      <div class="order-line-name"><strong>${e(order.type)} съёмка</strong><small>${e(photographer ? order.client : order.photographer)} · ${e(order.city)} · ${slotLabel(order)}</small></div>
      ${stateBadge(order.status)}<b>${money(order.quote || order.total)}</b>${icon('chevron-right')}
    </a>`).join('')}</div>` : noContent('inbox', 'Пока нет заказов', photographer ? 'Входящие заявки появятся здесь.' : 'Отправьте первую заявку из каталога.',
      photographer && !user.demo ? '<a href="#studio/profile" class="button button-primary">Настроить профиль</a>' : '<a href="#catalog" class="button button-primary">Найти фотографа</a>')}
  </div>`;
}

export function messageList(messages) {
  return messages.length ? messages.map(message => `<div class="message${message.mine ? ' mine' : ''}">
      <div><strong>${e(message.name)}</strong><small>${shortTime(message.created)}</small></div><p>${e(message.body)}</p></div>`).join('')
    : '<p class="muted chat-empty">Здесь можно обсудить место, детали съёмки и оплату.</p>';
}

function gallery(order) {
  const { photographerSide, status } = order;
  if (!['confirmed', 'completed'].includes(status)) return '<p class="muted">Галерея будет доступна после подтверждения заказа.</p>';
  const proofs = order.gallery.filter(photo => photo.stage === 'proof');
  const finals = order.gallery.filter(photo => photo.stage === 'final');
  const selectable = !photographerSide && status === 'confirmed';
  const limit = order.package.photos + order.extra;
  return `
    <div class="gallery-section"><h3>Кадры на выбор</h3>
      <p class="form-hint">${photographerSide ? 'Отметки клиента видны на кадрах.' : 'Отметьте фотографии, которые хотите получить в ретуши.'}</p>
      ${proofs.length ? `<form id="selection-form" class="stack-form">
        <div class="gallery-grid">${proofs.map(photo => `<div class="gallery-item">
          <button type="button" class="gallery-preview" data-action="lightbox" data-source="${e(photo.url)}" aria-label="Открыть ${e(photo.name)}"><img src="${e(photo.url)}" alt="${e(photo.name)}"></button>
          ${selectable ? `<label class="photo-check"><input type="checkbox" name="photos" value="${e(photo.id)}"${photo.selected ? ' checked' : ''}> В ретушь</label>`
            : `<span class="photo-check">${photo.selected ? icon('check') + ' Выбран' : 'Кадр'}</span>`}
        </div>`).join('')}</div>
        ${selectable ? `<div class="gallery-toolbar"><span data-selection-count>${proofs.filter(photo => photo.selected).length} / ${limit} кадров</span>
          <button type="submit" class="button button-primary">Сохранить выбор</button></div>${errorLine}` : ''}
      </form>` : '<p class="muted">Кадры ещё не загружены.</p>'}
    </div>
    <div class="gallery-section"><h3>Готовые фото</h3>
      ${finals.length ? `<div class="gallery-grid">${finals.map(photo => `<div class="gallery-item">
        <button type="button" class="gallery-preview" data-action="lightbox" data-source="${e(photo.url)}" aria-label="Открыть ${e(photo.name)}"><img src="${e(photo.url)}" alt="${e(photo.name)}"></button>
        <a class="photo-check" href="${e(photo.url)}?download" download>${icon('download')} Скачать</a></div>`).join('')}</div>`
        : '<p class="muted">Готовые фотографии появятся после ретуши.</p>'}
    </div>
    ${photographerSide && status === 'confirmed' ? `<form id="gallery-upload" class="stack-form gallery-upload">
      <div class="form-grid">${field('Куда загрузить', '<select name="stage"><option value="proof">Кадры на выбор</option><option value="final">Готовые фото</option></select>')}
        ${field('Фотографии', '<input type="file" name="images" accept="image/jpeg,image/png,image/webp" multiple required>')}</div>
      ${errorLine}<button type="submit" class="button button-outline">${icon('image-up')} Загрузить фото</button>
    </form>
    ${finals.length ? '<button type="button" class="button button-primary" data-action="order-action" data-value="publish">Передать готовые фото</button>' : ''}` : ''}`;
}

export function orderView(order, user) {
  const { status, photographerSide } = order;
  const canCancel = ['pending', 'quoted', 'confirmed'].includes(status);
  return `<div class="wrap interior order-page">
    <a class="back-link" href="${photographerSide ? '#studio' : '#orders'}">${icon('arrow-left')} К списку заказов</a>
    <div class="workspace-title"><div><h1>${e(order.type)} съёмка</h1><p>${e(photographerSide ? order.client : order.photographer)} · ${e(order.city)} · ${slotLabel(order)}</p></div>
      <div class="workspace-actions">${stateBadge(status)}${demoSwitch(user)}</div></div>
    <div class="order-layout">
      <section class="panel order-details"><h2>Детали заказа</h2>
        <dl><div><dt>Пакет</dt><dd>${e(order.package.name)}</dd></div><div><dt>Длительность</dt><dd>${order.package.duration} мин</dd></div>
          <div><dt>Кадры в ретуши</dt><dd>${order.package.photos + order.extra}</dd></div>
          ${order.location ? `<div><dt>Место</dt><dd>${e(order.location)}</dd></div>` : ''}
          ${order.notes ? `<div><dt>Пожелания</dt><dd class="long-text">${e(order.notes)}</dd></div>` : ''}
          ${order.quote ? `<div><dt>По пакету</dt><dd>${money(order.total)}</dd></div>` : ''}
          <div class="order-price"><dt>${order.quote ? 'Цена фотографа' : 'Стоимость'}</dt><dd>${money(order.quote || order.total)}</dd></div></dl>
        ${photographerSide && status === 'pending' ? '<button class="button button-primary full" data-action="order-action" data-value="confirm">Подтвердить заказ</button>' : ''}
        ${photographerSide && ['pending', 'quoted'].includes(status) ? `<form id="quote-form" class="stack-form quote-form">
          ${field('Индивидуальная цена, ₽', `<input type="number" name="quote" value="${order.quote || ''}" min="1" max="100000000" required>`)}
          ${errorLine}<button type="submit" class="button button-outline full">Предложить цену</button></form>` : ''}
        ${!photographerSide && status === 'quoted' ? `<button class="button button-primary full" data-action="order-action" data-value="accept">Принять цену ${money(order.quote)}</button>` : ''}
        ${canCancel ? '<button class="text-button cancel-order" data-action="cancel-order">Отменить заказ</button>' : ''}
      </section>
      <section class="panel chat"><div class="panel-heading"><h2>Переписка</h2><button class="icon-button" data-action="refresh-order" aria-label="Обновить заказ">${icon('refresh-cw')}</button></div>
        <div class="chat-list" aria-live="polite">${messageList(order.messages)}</div>
        <form id="message-form" class="compose"><div><input name="text" aria-label="Сообщение" placeholder="Написать сообщение…" maxlength="2000" required>
          <button class="button button-primary" aria-label="Отправить сообщение" type="submit">${icon('send')}</button></div>${errorLine}</form>
      </section>
      <section class="panel gallery-panel"><h2>${icon('images')} Личная галерея</h2>${gallery(order)}</section>
      ${!photographerSide && status === 'completed' ? `<section class="panel gallery-panel"><h2>Отзыв</h2>
        ${order.review ? `<p><span class="rating">${icon('star')} ${order.review.rating}</span> ${e(order.review.body)}</p>`
          : `<form id="review-form" class="stack-form">${field('Оценка', '<select name="rating"><option>5</option><option>4</option><option>3</option><option>2</option><option>1</option></select>')}
          ${field('Ваш отзыв', '<textarea name="text" rows="3" maxlength="1000" required></textarea>')}
          ${errorLine}<button type="submit" class="button button-primary">Опубликовать отзыв</button></form>`}</section>` : ''}
    </div>
  </div>`;
}

export function packageRow(item = {}) {
  return `<div class="package-edit">
    <div class="form-grid">
      ${field('Название пакета', `<input name="packageName" required maxlength="80" value="${e(item.name)}" placeholder="Например, Базовый">`, true)}
      ${field('Стоимость, ₽', `<input name="packagePrice" type="number" min="1" max="10000000" value="${e(item.price)}" required>`)}
      ${field('Длительность, мин', `<input name="packageDuration" type="number" min="15" max="720" value="${e(item.duration ?? 60)}" required>`)}
      ${field('Фото в ретуши', `<input name="packagePhotos" type="number" min="1" max="5000" value="${e(item.photos ?? 15)}" required>`)}
      ${field('Доп. кадр, ₽', `<input name="packageExtra" type="number" min="0" max="10000000" value="${e(item.extra ?? 500)}" required>`)}
    </div><button type="button" class="text-button cancel-order" data-action="remove-package">${icon('trash-2')} Удалить пакет</button>
  </div>`;
}

export function portfolioEdit(images) {
  return images.map(photo => `<div class="portfolio-item"><img src="${e(photo.url)}" alt="Работа в портфолио">
    <button class="icon-button" type="button" data-action="remove-portfolio" data-id="${e(photo.id)}" aria-label="Убрать работу">${icon('x')}</button></div>`).join('');
}

function monthCalendar(studio, month) {
  const [year, last] = month.split('-').map(Number);
  const title = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, last - 1, 1)));
  const count = new Date(Date.UTC(year, last, 0)).getUTCDate();
  const skipped = (new Date(Date.UTC(year, last - 1, 1)).getUTCDay() + 6) % 7;
  const days = [
    ...Array.from({ length: skipped }, () => '<span></span>'),
    ...Array.from({ length: count }, (_, i) => {
      const key = month + '-' + String(i + 1).padStart(2, '0');
      const available = studio.slots.filter(slot => slot.localTime.startsWith(key));
      return `<button type="button" class="calendar-day${available.length ? ' has-slots' : ''}" data-action="calendar-day" data-value="${key}" aria-label="${key}${available.length ? ', интервалов: ' + available.length : ''}">
        ${i + 1}${available.length ? '<span></span>' : ''}</button>`;
    }),
  ];
  return `<div class="calendar-heading"><button class="icon-button" data-action="month" data-value="-1" aria-label="Показать предыдущий месяц">${icon('chevron-left')}</button>
    <strong>${title}</strong><button class="icon-button" data-action="month" data-value="1" aria-label="Показать следующий месяц">${icon('chevron-right')}</button></div>
    <div class="calendar-grid">${['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d => `<small>${d}</small>`).join('')}${days.join('')}</div>`;
}

export function calendarView(studio, user, month) {
  const { profile, slots } = studio;
  return `<div class="wrap interior">
    <div class="workspace-title"><div><h1>Календарь</h1><p>Свободное время для бронирования</p></div>${tools(user)}</div>${studioTabs('calendar', user)}
    ${!profile ? noContent('calendar-days', 'Сначала заполните профиль', 'Добавьте города и пакеты съёмки, чтобы открыть бронирование.',
      '<a href="#studio/profile" class="button button-primary">Заполнить профиль</a>') : `
      <div class="calendar-layout"><section class="panel calendar-panel">${monthCalendar(studio, month)}</section>
      <section class="panel"><h2>Добавить время</h2><form class="stack-form" id="slot-form">
        ${field('Город', `<select name="city">${profile.cities.map(city => `<option>${e(city)}</option>`).join('')}</select>`)}
        ${field('Часовой пояс', zoneSelect(profile.timezone))}
        ${field('Дата и время', '<input type="datetime-local" name="localTime" required>')}
        ${field('Доступно минут', '<input type="number" name="minutes" min="15" max="720" value="120" required>')}
        ${errorLine}<button class="button button-primary" type="submit">${icon('plus')} Добавить</button>
      </form></section></div>
      <section class="panel upcoming"><h2>Ближайшие интервалы</h2>
        ${slots.length ? `<div class="slot-rows">${slots.map(slot => `<div><span>${icon('calendar-days')} ${slotLabel(slot)} · ${e(slot.city)} · ${slot.minutes} мин</span>
          ${slot.booked ? '<small class="status status-confirmed">Есть заказ</small>' : `<button class="text-button" type="button" data-action="delete-slot" data-id="${e(slot.id)}">Убрать</button>`}</div>`).join('')}</div>`
          : '<p class="muted">Добавьте дату и время, чтобы клиенты могли отправлять заявки.</p>'}
      </section>`}
  </div>`;
}

export function editProfile(studio, user, images) {
  const profile = studio.profile || {};
  return `<div class="wrap interior">
    <div class="workspace-title"><div><h1>Мой профиль</h1><p>Информация, которую увидят клиенты</p></div>${tools(user)}</div>${studioTabs('profile', user)}
    <form class="stack-form profile-editor" id="profile-form">
      <section class="panel"><h2>О фотографе</h2><div class="form-grid">
        ${field('Имя в каталоге', `<input name="name" required maxlength="90" value="${e(profile.name ?? user.name)}">`)}
        ${field('Города через запятую', `<input name="cities" required maxlength="500" placeholder="Москва, Казань" value="${e(profile.cities?.join(', '))}">`)}
        ${field('Часовой пояс по умолчанию', zoneSelect(profile.timezone))}
        ${field('Виды съёмок через запятую', `<input name="types" required maxlength="500" placeholder="Портретная, Семейная" value="${e(profile.types?.join(', '))}">`)}
        ${field('Описание', `<textarea name="about" rows="3" maxlength="1800">${e(profile.about)}</textarea>`, true)}
        ${field('Условия съёмки', `<textarea name="terms" rows="3" maxlength="1500">${e(profile.terms)}</textarea>`, true)}
      </div></section>
      <section class="panel"><h2>Портфолио</h2><p class="form-hint">До 12 работ в JPG, PNG или WebP. Размер одной фотографии — до 6 МБ.</p>
        <div class="gallery-grid" id="portfolio-edit">${portfolioEdit(images)}</div>
        <label class="field"><span>Добавить работы</span><input id="portfolio-files" type="file" accept="image/jpeg,image/png,image/webp" multiple></label>
        <p id="upload-status" role="status" class="form-hint"></p></section>
      <section class="panel"><h2>Пакеты и цены</h2><div id="package-edit-list">${(profile.packages || [{}]).map(packageRow).join('')}</div>
        <button class="button button-outline" type="button" data-action="add-package">${icon('plus')} Добавить пакет</button></section>
      <div class="panel profile-publish">
        <label class="check-label"><input type="checkbox" name="published"${profile.published ? ' checked' : ''}> Показывать профиль в каталоге</label>
        ${profile.published ? `<a class="back-link" href="#p/${e(profile.id)}">Посмотреть профиль ${icon('arrow-up-right')}</a>` : ''}
        ${errorLine}<button type="submit" class="button button-primary">Сохранить профиль</button></div>
    </form>
  </div>`;
}

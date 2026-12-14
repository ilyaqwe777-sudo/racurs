import { accountSettings, codeForm } from './security.js';
import { $, escape as e, icon, api, cityList, field, errorLine, money, stateBadge, statusNames } from './ui.js';

const main = $('#admin-main');
const logout = $('#admin-logout');
const dialog = $('#admin-detail');
const detailBody = $('#admin-detail-body');
const toast = $('#toast');
const dateTime = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
const profileStatuses = { published: 'В каталоге', hidden: 'Скрыт модератором', draft: 'Черновик' };
const sections = {
  profiles: { label: 'Фотографы', glyph: 'camera', search: 'Имя, город или ID', statuses: profileStatuses, empty: 'Анкеты не найдены.' },
  orders: { label: 'Заказы', glyph: 'calendar-days', search: 'Номер заказа', statuses: statusNames, empty: 'Заказы не найдены.' },
  summary: { label: 'Статистика', glyph: 'users' },
  actions: { label: 'Журнал действий', glyph: 'list-checks', empty: 'Действий пока нет.' },
};
const view = { section: 'profiles', page: 1, q: '', status: '' };
let listRequest = 0;
let detailRequest = 0;
let toastTimer;
let submitLock = false;
let adminUser;
let mailEnabled = false;

function flash(message) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.add('visible');
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 3600);
}

function showLogin(message = '') {
  listRequest++;
  if (dialog.open) dialog.close();
  logout.hidden = true;
  adminUser = null;
  main.innerHTML = `<section class="panel admin-login">
    <div class="empty-icon">${icon('shield-check')}</div><h1>Панель администратора</h1>
    <p class="muted">Войдите под аккаунтом администратора «Ракурса».</p>
    <form class="stack-form" id="admin-login">
      ${field('Электронная почта', '<input name="email" type="email" autocomplete="username" maxlength="254" required>')}
      ${field('Пароль', '<input name="password" type="password" autocomplete="current-password" maxlength="200" required>')}
      ${errorLine}
      <button class="button button-primary full" type="submit">Войти ${icon('arrow-right')}</button>
    </form>
  </section>`;
  if (message) formError($('#admin-login'), message);
}

function formError(form, text) {
  const error = $('[data-form-error]', form);
  error.textContent = text;
  error.hidden = !text;
}

function sectionFromHash() {
  const hash = location.hash.slice(1);
  return Object.hasOwn(sections, hash) ? hash : 'profiles';
}

function showDashboard() {
  logout.hidden = false;
  const section = sections[view.section];
  const options = section.statuses ? Object.entries(section.statuses).map(([value, name]) =>
    `<option value="${value}" ${value === view.status ? 'selected' : ''}>${name}</option>`).join('') : '';
  main.innerHTML = `<div class="admin-heading"><h1>Управление «Ракурсом»</h1>
    <button class="button button-outline" data-security>${icon('shield-check')} Безопасность</button></div>
    <nav class="workspace-tabs" aria-label="Разделы админки">${Object.entries(sections).map(([key, item]) =>
      `<a href="#${key}" class="tab${key === view.section ? ' active' : ''}" ${key === view.section ? 'aria-current="page"' : ''}>${icon(item.glyph)}${item.label}</a>`).join('')}</nav>
    <section class="panel admin-section" aria-labelledby="admin-section-heading">
      <h2 id="admin-section-heading">${section.label}</h2>
      ${section.search ? `<form id="admin-filter" class="admin-filters">
        ${field(section.search, `<input type="search" name="q" value="${e(view.q)}" maxlength="100">`)}
        ${field('Статус', `<select name="status"><option value="">Любой статус</option>${options}</select>`)}
        <button class="button button-dark" type="submit">${icon('search')} Найти</button>
      </form>` : ''}
      <div id="admin-results"></div>
    </section>`;
  loadList();
}

function profileBadge(row) {
  const value = row.moderated ? 'hidden' : row.published ? 'published' : 'draft';
  return `<span class="status admin-status-${value}">${profileStatuses[value]}</span>`;
}

function orderDate(row) {
  return `${row.localTime.slice(8, 10)}.${row.localTime.slice(5, 7)}.${row.localTime.slice(0, 4)} · ${row.localTime.slice(11, 16)}`;
}

function table(items) {
  let headers;
  let rows;
  if (view.section === 'profiles') {
    headers = ['Фотограф', 'Города', 'Статус', 'Анкета'];
    rows = items.map(row => [
      `<strong>${e(row.name)}</strong>${row.demo ? '<small class="muted">Демопрофиль</small>' : ''}`,
      cityList(row.cities),
      profileBadge(row),
      `<button class="button button-outline" type="button" data-profile="${e(row.id)}">Открыть <span class="admin-sr">${e(row.name)}</span>${icon('arrow-up-right')}</button>`,
    ]);
  } else if (view.section === 'orders') {
    headers = ['Номер заказа', 'Фотограф', 'Дата и город', 'Стоимость', 'Статус'];
    rows = items.map(row => [
      `<code>${e(row.id)}</code>${row.demo ? '<small class="muted">Демозаказ</small>' : ''}`,
      `<strong>${e(row.photographer)}</strong><small class="muted">${e(row.type)}</small>`,
      `${orderDate(row)}<small class="muted">${e(row.city)}</small>`,
      money(row.price),
      stateBadge(row.status),
    ]);
  } else {
    headers = ['Действие', 'Фотограф', 'Причина', 'Администратор', 'Дата'];
    rows = items.map(row => [
      row.action === 'hide' ? 'Профиль скрыт' : 'Профиль восстановлен',
      `<button class="text-button" type="button" data-profile="${e(row.profileId)}">${e(row.profile)}</button>`,
      e(row.reason || '—'),
      `<strong>${e(row.actor)}</strong><small class="muted">${e(row.actorEmail)}</small>`,
      dateTime.format(row.created),
    ]);
  }
  return `<div class="admin-table-wrap"><table class="admin-table" aria-labelledby="admin-section-heading">
    <thead><tr>${headers.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(cells => `<tr>${cells.map((cell, index) =>
      `<td data-label="${headers[index]}">${cell}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

async function loadList() {
  const current = ++listRequest;
  const results = $('#admin-results');
  results.innerHTML = '<p class="admin-empty muted" role="status">Загрузка…</p>';
  const query = new URLSearchParams({ page: view.page, q: view.q, status: view.status });
  try {
    if (view.section === 'summary') {
      const { clients, photographers, orders } = await api('/admin/summary');
      if (current !== listRequest) return;
      const total = orders.reduce((sum,row) => sum + row.count, 0);
      const completed = orders.find(row => row.status === 'completed');
      const metrics = [['Клиенты',clients],['Фотографы',photographers],['Всего заказов', total],
        ['Сумма завершённых заказов', money(completed?.amount || 0)]];
      results.innerHTML = `<p class="muted">За всё время, без демо-аккаунтов. Суммы рассчитаны по согласованным ценам. Оплата на сайте не отслеживается.</p>
        <div class="summary-metrics">${metrics.map(([label, amount]) => `<div><span>${label}</span><strong>${amount}</strong></div>`).join('')}</div>
        <h3>Заказы по статусам</h3>${Object.entries(statusNames).map(([key,title]) => {
          const n = orders.find(row => row.status === key)?.count || 0;
          return `<div class="summary-row"><span>${title}</span><progress aria-label="${title}" max="${total || 1}" value="${n}"></progress><b>${n}</b></div>`;
        }).join('')}`;
      return;
    }
    const { items, hasNext } = await api('/admin/' + view.section + '?' + query);
    if (current !== listRequest) return;
    results.innerHTML = (items.length ? table(items) : `<p class="admin-empty muted" role="status">${sections[view.section].empty}</p>`) +
      (view.page > 1 || hasNext ? `<nav class="admin-pager" aria-label="Страницы">
        <button class="button button-outline" type="button" data-page="${view.page - 1}" ${view.page === 1 ? 'disabled' : ''}>Назад</button>
        <span>Страница ${view.page}</span>
        <button class="button button-outline" type="button" data-page="${view.page + 1}" ${hasNext ? '' : 'disabled'}>Далее</button>
      </nav>` : '');
  } catch (error) {
    if (current !== listRequest) return;
    if ([401, 403].includes(error.status)) return showLogin('Войдите снова, чтобы продолжить.');
    results.innerHTML = `<p class="admin-empty form-error" role="alert">${e(error.message)} <button class="text-button" data-retry type="button">Повторить</button></p>`;
  }
}

async function openProfile(id) {
  const current = ++detailRequest;
  $('#admin-detail-title').textContent = 'Анкета фотографа';
  detailBody.innerHTML = '<p role="status">Загрузка…</p>';
  if (!dialog.open) dialog.showModal();
  try {
    const row = await api('/admin/profiles/' + encodeURIComponent(id));
    if (detailRequest !== current || !dialog.open) return;
    $('#admin-detail-title').textContent = row.name;
    detailBody.innerHTML = `
      <div class="admin-detail-meta">${profileBadge(row)} ${e(row.cities.join(', '))}${row.demo ? ' · Демопрофиль' : ''}</div>
      ${row.about ? `<p class="admin-detail-about">${e(row.about)}</p>` : ''}
      ${row.portfolio?.length ? `<section><h3>Портфолио</h3><div class="admin-portfolio">${row.portfolio.map((url, i) =>
        `<a href="${e(url)}" target="_blank" rel="noopener" aria-label="Открыть фото ${i + 1}"><img src="${e(url)}" alt="Фото ${i + 1}" loading="lazy"></a>`).join('')}</div></section>` : '<p class="muted">В анкете пока нет фотографий.</p>'}
      ${row.moderated ? `<p class="notice admin-reason"><strong>Причина скрытия</strong><br>${e(row.reason)}</p>` : ''}
      <form class="stack-form admin-moderation" id="admin-moderation" data-id="${e(row.id)}" data-hidden="${!row.moderated}">
        ${field(row.moderated ? 'Причина восстановления (по желанию)' : 'Причина скрытия',
          `<textarea name="reason" rows="3" maxlength="500" ${row.moderated ? '' : 'required'}></textarea>`)}
        ${row.moderated && !row.published ? '<p class="form-hint">Анкета появится в каталоге, когда фотограф опубликует её.</p>' : ''}
        ${errorLine}
        <button class="button ${row.moderated ? 'button-dark' : 'button-primary'}" type="submit">${row.moderated ? 'Восстановить профиль' : 'Скрыть профиль'}</button>
      </form>`;
  } catch (error) {
    if (detailRequest !== current || !dialog.open) return;
    if ([401, 403].includes(error.status)) return showLogin('Войдите снова, чтобы продолжить.');
    detailBody.innerHTML = `<p class="form-error" role="alert">${e(error.message)}</p>`;
  }
}

async function submit(form) {
  if (form.id === 'admin-filter') {
    const { q, status } = Object.fromEntries(new FormData(form));
    Object.assign(view, { q: q.trim(), status, page: 1 });
    return loadList();
  }
  if (submitLock) return;
  submitLock = true;
  const button = $('button[type="submit"]', form);
  button.disabled = true;
  const values = Object.fromEntries(new FormData(form));
  formError(form, '');
  try {
    if (form.id === 'admin-login') {
      const result = await api('/admin/login', 'POST', values);
      const enter = ({ user }) => {
        adminUser = user;
        view.section = sectionFromHash();
        showDashboard();
      };
      if (result.challenge) {
        main.innerHTML = '<section class="panel admin-login"><h1>Подтвердите вход</h1><div id="admin-code"></div></section>';
        codeForm($('#admin-code'), result, values.email, enter, showLogin);
      } else enter(result);
    } else {
      const { id, hidden } = form.dataset;
      await api('/admin/profiles/' + encodeURIComponent(id) + '/moderation', 'PUT', {
        hidden: hidden === 'true', reason: values.reason,
      });
      dialog.close();
      flash(hidden === 'true' ? 'Профиль скрыт' : 'Профиль восстановлен');
      await loadList();
    }
  } catch (error) {
    if (form.id !== 'admin-login' && [401, 403].includes(error.status)) showLogin('Войдите снова, чтобы продолжить.');
    else formError(form, error.message);
  } finally {
    button.disabled = false;
    submitLock = false;
  }
}

document.addEventListener('submit', event => {
  event.preventDefault();
  submit(event.target);
});
main.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.hasAttribute('data-security')) accountSettings(adminUser, mailEnabled, user => { adminUser = user; });
  if (button.dataset.profile) openProfile(button.dataset.profile);
  if (button.dataset.page) {
    view.page = Number(button.dataset.page);
    loadList();
  }
  if (button.hasAttribute('data-retry')) loadList();
});
$('#admin-close').addEventListener('click', () => dialog.close());
logout.addEventListener('click', async () => {
  logout.disabled = true;
  try {
    await api('/auth/logout', 'POST');
    showLogin();
  } catch (error) {
    flash(error.message);
  } finally {
    logout.disabled = false;
  }
});
window.addEventListener('hashchange', () => {
  if (logout.hidden) return;
  const section = sectionFromHash();
  if (view.section === section) return;
  Object.assign(view, { section, page: 1, q: '', status: '' });
  showDashboard();
});

try {
  const session = await api('/session');
  const { user } = session;
  adminUser = user;
  mailEnabled = session.mailEnabled;
  if (user?.role === 'admin') {
    view.section = sectionFromHash();
    showDashboard();
  } else showLogin();
} catch (error) {
  showLogin(error.message);
}

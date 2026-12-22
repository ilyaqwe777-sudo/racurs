import { referenceSearch } from './reference.js';
import { searchOrders, saveCalendar } from './schedule.js';
import { accountSettings, codeForm } from './security.js';
import { extraLimit } from './pricing.js';
import { $, escape as e, icon, money, formatDay, slotLabel, noContent, field, errorLine, normalize, stored, store, api, fileData } from './ui.js';
import { compareOffers, header, footer, home, categoryBar, filteredProfiles, catalogCount, card, favoritesView, profileView, bookingFields, matchesFilters } from './market.js';
import { invitePhotographer, inviteClient, orderRows, orderList, orderView, messageList, editProfile, calendarView, packageRow, portfolioEdit } from './studio.js';

const main = $('#main');
const dialog = $('#dialog');
const toast = $('#toast');
const state = {
  user: null, demoEnabled: false, mailEnabled: false, route: '', profiles: [], categories: [], photoIndices: {}, filters: { city: '', type: '', date: '' },
  favorites: stored('kadr-favorites', []), sort: 'featured', month: new Date().toISOString().slice(0, 7),
  profile: null, order: null, studio: null, portfolio: [], booking: null, installPrompt: null,
};
const references = referenceSearch(state, renderCatalog, showDialog);
let navigation = 0;
let messageTimer;
let catalogLoaded = false;
let catalogError = false;
let allCities;

function announce(message) {
  clearTimeout(messageTimer);
  toast.textContent = message;
  toast.classList.add('visible');
  messageTimer = setTimeout(() => toast.classList.remove('visible'), 3700);
}

function showDialog(title, html, className = '') {
  dialog.className = className;
  dialog.innerHTML = `<div class="modal-head"><h2 id="modal-title">${title}</h2><button class="icon-button" data-action="close" aria-label="Закрыть">${icon('x')}</button></div><div class="modal-body">${html}</div>`;
  if (!dialog.open) dialog.showModal();
  else $('.modal-head button', dialog)?.focus();
  dialog.scrollTop = 0;
}
function closeDialog() {
  if (dialog.open) dialog.close();
}
let lastUpdates = '';
let updateRequest = 0;
async function refreshUpdates() {
  const who = state.user;
  const serial = ++updateRequest;
  if (!who || who.role === 'admin' || document.hidden) return;
  try {
    const updates = await api('/updates');
    if (serial !== updateRequest || who !== state.user) return;
    const link = $('.account-button');
    if (link) {
      link.classList.toggle('has-updates', !!updates.length);
      link.title = updates.length ? 'Заказов с обновлениями — ' + updates.length : '';
    }
    const key = JSON.stringify(updates);
    if (key !== lastUpdates && state.orders && ['studio', 'orders'].includes(state.route) && !$('.loading')) {
      const orders = await api('/orders');
      if (serial !== updateRequest || who !== state.user || !['studio','orders'].includes(state.route)) return;
      lastUpdates = key;
      state.orders = withNotices(orders, updates);
      const form = $('#order-search');
      if (form) $('.order-list').innerHTML = orderRows(searchOrders(state.orders, formValues(form)), who);
      else if (orders.length) main.innerHTML = orderList(state.orders, who);
    }
  } catch { /* Retry on the next poll. */ }
}
function withNotices(orders, updates) {
  const labels = new Map(updates.map(item => [item.id, item.label]));
  return orders.map(order => ({ ...order, update: labels.get(order.id) }));
}
function viewed(order) {
  if (!order.notice || document.hidden || routeString() !== 'orders/' + order.id) return;
  api('/orders/' + order.id + '/read', 'POST', { token: order.notice }).then(refreshUpdates).catch(() => {});
}

function renderHeader() {
  refreshUpdates();
  $('#site-header').innerHTML = header(state.user, state.route);
}

async function loadCatalog() {
  try {
    const data = await api('/catalog');
    state.profiles = data.profiles;
    state.categories = data.categories;
    references.rank();
    catalogLoaded = true;
    catalogError = false;
  } catch {
    catalogError = !catalogLoaded;
  }
}

function renderCatalog() {
  const grid = $('#catalog-grid');
  if (!grid) return;
  const count = $('#catalog-count');
  $('#catalog-reset').hidden = !Object.values(state.filters).some(Boolean);
  if (!catalogLoaded && !catalogError) {
    count.textContent = 'Загрузка фотографов…';
    grid.innerHTML = Array.from({ length: 3 }, () => '<div class="card skeleton" aria-hidden="true"></div>').join('');
    return;
  }
  const profiles = filteredProfiles(state);
  count.textContent = catalogError ? 'Каталог сейчас недоступен' : catalogCount(profiles.length);
  grid.innerHTML = profiles.length ? profiles.map(profile => card(profile, state)).join('') :
    catalogError ? noContent('refresh-cw', 'Каталог сейчас недоступен', 'Проверьте интернет, чтобы увидеть фотографов и свободные даты.',
      '<button class="button button-outline" data-action="retry">Повторить</button>') :
    !state.profiles.length ? noContent('camera', 'В каталоге пока нет фотографов', 'Здесь появятся первые опубликованные портфолио. Вы фотограф? Добавьте свои работы.',
      '<a class="button button-outline" href="#studio">Кабинет фотографа</a>') :
      noContent('search', 'Фотографы не найдены', 'Попробуйте выбрать другой город, дату или вид съёмки.',
        '<button class="button button-outline" data-action="reset">Сбросить фильтры</button>');
}

function showHome() {
  main.innerHTML = home(state);
  references.paint();
  $('#sort').value = state.sort;
  renderCatalog();
}

const rootRoutes = new Set(['', 'catalog', 'how', 'main']);
function routeString() {
  return location.hash.replace(/^#\/?/, '').replace(/\/$/, '');
}
function go(path) {
  const hash = path ? '#' + path : '#/';
  if (location.hash === hash) return renderRoute();
  location.hash = hash;
}
async function renderRoute({ keepScroll = false } = {}) {
  const current = ++navigation;
  state.route = routeString();
  const route = state.route;
  const scroll = keepScroll ? window.scrollY : 0;
  const anchor = route === 'catalog' || route === 'how';
  if (!keepScroll && current > 1 && !anchor) window.scrollTo(0, 0);
  renderHeader();
  document.title = 'Ракурс — найти фотографа';
  if (rootRoutes.has(route)) {
    showHome();
    if (anchor) requestAnimationFrame(() => document.getElementById(route)?.scrollIntoView());
    await sessionReady;
    if (navigation !== current) return;
    await loadCatalog();
    if (navigation !== current) return;
    if (route !== 'main') {
      const currentCity = $('#search-city-label');
      if (currentCity) currentCity.textContent = state.filters.city || 'Все города';
      const kind = $('#search-form [name="type"]');
      if (kind) {
        kind.replaceChildren(new Option('Любой вид', ''), ...state.categories.map(type => new Option(type, type)));
        kind.value = state.filters.type;
      }
    }
    $('#category-bar').innerHTML = categoryBar(state);
    renderCatalog();
    return;
  }
  if (!keepScroll || !main.innerHTML) main.innerHTML = '<div class="wrap interior loading" role="status">Загрузка…</div>';
  try {
    await sessionReady;
    if (navigation !== current) return;
    let html;
    if (route === 'favorites') {
      await loadCatalog();
      html = favoritesView(state);
    } else if (route.startsWith('p/')) {
      const profile = await api('/profiles/' + encodeURIComponent(route.slice(2)));
      if (navigation !== current) return;
      state.profile = profile;
      document.title = profile.name + ' — Ракурс';
      html = profileView(profile, state);
    } else if (route.startsWith('orders/')) {
      if (!state.user) html = inviteClient();
      else {
        const order = await api('/orders/' + encodeURIComponent(route.slice(7)));
        if (navigation !== current) return;
        state.order = order;
        html = orderView(order, state.user);
      }
    } else if (route === 'orders' || route.startsWith('studio')) {
      if (route.startsWith('studio') && state.user?.role !== 'photographer') html = invitePhotographer(state.user, state.demoEnabled);
      else if (!state.user) html = inviteClient();
      else if (['studio/calendar', 'studio/profile'].includes(route) && !state.user.demo) {
        const studio = await api('/studio');
        if (navigation !== current) return;
        state.studio = studio;
        if (route.endsWith('calendar')) html = calendarView(studio, state.user, state.month);
        else {
          state.portfolio = (studio.profile?.portfolio || []).map(url => ({ url, id: url.split('/').at(-1) }));
          html = editProfile(studio, state.user, state.portfolio);
        }
      } else {
        const [items, updates] = await Promise.all([api('/orders'), api('/updates')]);
        if (navigation !== current) return;
        lastUpdates = JSON.stringify(updates);
        const orders = withNotices(items, updates);
        if (navigation !== current) return;
        state.orders = orders;
        html = orderList(orders, state.user);
      }
    } else {
      html = `<div class="wrap interior">${noContent('search', 'Страница не найдена', 'Вернитесь в каталог, чтобы найти фотографа.',
        '<a href="#catalog" class="button button-primary">В каталог</a>')}</div>`;
    }
    if (navigation !== current) return;
    main.innerHTML = html;
    if (route.startsWith('orders/') && state.order) viewed(state.order);
    if (keepScroll) window.scrollTo(0, scroll);
    scrollChat();
  } catch (error) {
    if (navigation !== current) return;
    main.innerHTML = `<div class="wrap interior">${noContent('info', 'Не удалось открыть страницу', e(error.message),
      '<a href="#catalog" class="button button-outline">В каталог</a>')}</div>`;
  }
}

function updateFilters(form) {
  const values = new FormData(form);
  state.filters.type = String(values.get('type') || '');
  state.filters.date = String(values.get('date') || '');
  $('#search-date-label').textContent = state.filters.date ? formatDay(state.filters.date) : 'Любая дата';
  $('#category-bar').innerHTML = categoryBar(state);
  renderCatalog();
}

const popularCities = [
  'Москва', 'Санкт-Петербург', 'Казань', 'Екатеринбург', 'Новосибирск', 'Краснодар', 'Нижний Новгород',
  'Ростов-на-Дону', 'Красноярск', 'Самара', 'Уфа', 'Владивосток',
].map(name => ({ name }));
function suggestCities(value) {
  const region = $('#city-results', dialog);
  if (!region) return;
  const query = normalize(value);
  let entries = query ? (allCities || popularCities).filter(city => normalize(city.name).includes(query) || normalize(city.region || '').startsWith(query)).slice(0, 18)
    : popularCities;
  if (query && !entries.length) entries = [{ name: value.trim(), region: 'Указать город' }];
  const option = (name, region) => `<button type="button" class="city-option" data-action="choose-city" data-value="${e(name)}">${icon('map-pin')} <span>${e(name || 'Все города')}${region ? `<small>${e(region)}</small>` : ''}</span>${icon('chevron-right')}</button>`;
  region.innerHTML = (query ? '' : option('', '')) + entries.map(city => option(city.name, city.region)).join('');
}
async function cityDialog() {
  showDialog('Выберите город',
    `<div class="city-picker"><label class="input-icon">${icon('search')} <input id="city-query" type="search" aria-label="Поиск города" placeholder="Например, Казань" autocomplete="off" autofocus></label><div id="city-results"></div></div>`);
  suggestCities('');
  if (!allCities) {
    try {
      const response = await fetch('/cities.json');
      if (response.ok) allCities = await response.json();
      const input = $('#city-query', dialog);
      if (input) suggestCities(input.value);
    } catch {}
  }
}

function forgotDialog(email = '') {
  showDialog('Восстановление пароля', `<form id="forgot-form" class="stack-form">
    <p>Укажите почту аккаунта. Введите код из письма в этом же окне и выберите новый пароль.</p>
    ${field('Электронная почта', `<input type="email" name="email" value="${e(email)}" maxlength="254" autocomplete="email" required>`)}
    ${errorLine}
    <button type="submit" class="button button-primary full">Получить код</button>
    <button type="button" class="text-button centered" data-action="login">Вернуться ко входу</button>
  </form>`);
}

function authDialog(mode = 'login', role = 'client') {
  if (state.booking?.profile.demo) {
    return showDialog('Пробное бронирование', `<div class="stack-form">
      <p>Войдите как демо-клиент. Эта заявка останется в демонстрационном режиме.</p>
      <button type="button" class="button button-primary" data-action="demo-switch" data-role="client">Демо-клиент</button>
    </div>`);
  }
  const register = mode === 'register';
  const keepRole = register ? role : state.booking ? 'client' : role;
  showDialog(register ? 'Создать аккаунт' : 'Войти в Ракурс', `
    <form class="stack-form" id="auth-form" data-mode="${mode}">
      ${register ? field('Вы регистрируетесь как', `<select name="role"><option value="client"${keepRole === 'client' ? ' selected' : ''}>Клиент</option><option value="photographer"${keepRole === 'photographer' ? ' selected' : ''}>Фотограф</option></select>`) : ''}
      ${register ? field('Имя', '<input name="name" autocomplete="name" maxlength="90" required>') : ''}
      ${field('Электронная почта', '<input type="email" name="email" autocomplete="email" maxlength="254" required>')}
      ${field('Пароль', `<input type="password" name="password" autocomplete="${register ? 'new-password' : 'current-password'}" ${register ? 'minlength="8"' : ''} maxlength="200" required>`)}
      ${register ? '<p class="form-hint">Регистрация бесплатна. <a href="/terms.html" target="_blank" rel="noopener">Условия сервиса</a> · <a href="/privacy.html" target="_blank" rel="noopener">Политика конфиденциальности</a></p>' : ''}
      ${register && state.mailEnabled ? '<p class="form-hint">Чтобы завершить регистрацию, понадобится код из письма.</p>' : ''}
      ${!register ? '<button class="text-button forgot-link" type="button" data-action="forgot">Забыли пароль?</button>' : ''}
      ${errorLine}
      <button type="submit" class="button button-primary full">${register ? 'Зарегистрироваться' : 'Войти'} ${icon('arrow-right')}</button>
      <button type="button" class="text-button centered" data-action="${register ? 'login' : 'register'}" data-role="${keepRole}">${register ? 'Уже есть аккаунт? Войти' : 'Создать аккаунт'}</button>
    </form>
    ${(!state.demoEnabled || state.booking) ? '' : `<div class="demo-block"><p>Попробуйте сервис с демонстрационным аккаунтом.</p><div class="cta-group">
      <button type="button" class="button button-outline" data-action="demo-switch" data-role="client">Демо-клиент</button>
      <button type="button" class="button button-outline" data-action="demo-switch" data-role="photographer">Демо-фотограф</button>
    </div></div>`}`);
}

async function afterAuth(user, switching = false, onboarding = false) {
  const previous = state.user;
  state.user = user;
  renderHeader();
  if (state.booking && user.role === 'client') {
    openBooking(state.booking.profile, state.booking.packageId, state.booking.draft);
    return;
  }
  state.booking = null;
  closeDialog();
  if (switching && previous?.demo && state.route.startsWith('orders/')) {
    await renderRoute({ keepScroll: true });
    announce(user.role === 'client' ? 'Вы в роли клиента' : 'Вы в роли фотографа');
  } else {
    go(user.role === 'photographer' ? (onboarding ? 'studio/profile' : 'studio') : 'orders');
  }
}

function openBooking(profile, packageId, draft = {}) {
  state.booking = { profile, packageId, draft };
  showDialog('Забронировать съёмку', bookingFields(profile, packageId, draft, state.filters), 'booking-dialog');
  const packages = $('#booking-form', dialog).elements.packageId;
  if (packages.selectedOptions[0]?.disabled) {
    packages.value = [...packages.options].find(option => !option.disabled)?.value || '';
  }
  bookingTotal(draft.slotId);
}
function bookingTotal(chosen, refreshSlots = true) {
  const form = $('#booking-form', dialog);
  if (!form || !state.booking) return;
  const { profile } = state.booking;
  const item = profile.packages.find(candidate => candidate.id === form.elements.packageId.value) || profile.packages[0];
  const max = extraLimit(item);
  form.elements.extra.max = String(max);
  const extra = Math.max(0, Number(form.elements.extra.value) || 0);
  $('#extra-limit').textContent = max ? `Можно добавить до ${max} кадров к этому пакету.` : 'Пакет уже включает максимум в 250 кадров.';
  form.elements.extra.setCustomValidity(extra > max ? `Можно добавить не более ${max} кадров.` : '');
  $('#booking-total').textContent = money(item.price + extra * item.extra);
  $('#booking-breakdown').textContent = `${item.duration} мин · ${item.photos} фото включено${extra ? ' + ' + extra + ' доп. × ' + money(item.extra) : ''}`;
  if (!refreshSlots) return;
  const slots = profile.slots.filter(slot => slot.minutes >= item.duration && matchesFilters(slot, state.filters));
  const control = form.elements.slotId;
  control.replaceChildren(new Option(slots.length ? 'Выберите дату и время' : 'Нет свободного времени', ''),
    ...slots.map(slot => new Option(slotLabel(slot) + ' · ' + slot.city, slot.id)));
  control.value = slots.some(slot => slot.id === chosen) ? chosen : '';
  form.querySelector('button[type="submit"]').disabled = !slots.length;
}

function scrollChat() {
  const list = $('.chat-list');
  if (list) list.scrollTop = list.scrollHeight;
}
function paintOrder(order) {
  if (state.route !== 'orders/' + order.id || routeString() !== state.route) return;
  state.order = order;
  main.innerHTML = orderView(order, state.user);
  scrollChat();
}
async function orderAction(action, values = {}) {
  const id = state.order?.id;
  if (!id) return;
  const result = await api('/orders/' + id + '/' + action, 'POST', values);
  paintOrder(result);
}
async function liveOrder() {
  const order = state.order;
  if (document.hidden || dialog.open || !order || routeString() !== 'orders/' + order.id) return;
  try {
    const after = order.messages.at(-1)?.id || 0;
    const fresh = await api('/orders/' + order.id + '?after=' + after + '&gallery=' + order.galleryVersion);
    if (state.order !== order || routeString() !== 'orders/' + order.id) return;
    const chat = $('.chat-list');
    const changed = fresh.messages.length > 0;
    fresh.messages = changed ? order.messages.concat(fresh.messages) : order.messages;
    fresh.gallery ??= order.gallery;
    if (changed && chat) {
      const bottom = chat.scrollHeight - chat.clientHeight - chat.scrollTop < 36;
      chat.innerHTML = messageList(fresh.messages);
      if (bottom) scrollChat();
    }
    const metaChanged = order.quote !== fresh.quote || order.status !== fresh.status
      || fresh.start !== order.start || fresh.canMove !== order.canMove || JSON.stringify(fresh.move) !== JSON.stringify(order.move)
      || order.galleryVersion !== fresh.galleryVersion || JSON.stringify(order.review) !== JSON.stringify(fresh.review);
    const editing = Boolean($('.order-page form[data-busy="1"]')) || Array.from(document.querySelectorAll('#message-form input, #quote-form input, #review-form textarea, #gallery-upload input'))
      .some(input => input.type === 'file' ? input.files.length : input.value && (input.closest('#quote-form') ? input.value !== String(order.quote || '') : true))
      || Array.from(document.querySelectorAll('#selection-form input[type="checkbox"]')).some(input => input.checked !== input.defaultChecked);
    if (metaChanged && (!editing || fresh.status === 'expired')) paintOrder(fresh);
    else state.order = { ...order, messages: fresh.messages };
    if (!metaChanged || !editing) viewed(fresh);
  } catch (error) {
    if (state.order !== order || routeString() !== 'orders/' + order.id) return;
    if (error.status === 401 || error.status === 404) {
      state.order = null;
      if (error.status === 401) state.user = null;
      await renderRoute();
    }
  }
}

function formValues(form) {
  return Object.fromEntries(new FormData(form));
}
function commaList(value) {
  return String(value || '').split(',').map(item => item.trim()).filter(Boolean);
}
function setFormError(form, message) {
  const line = $('[data-form-error]', form);
  if (!line) return announce(message);
  line.textContent = message;
  line.hidden = !message;
}
async function submitForm(form) {
  if (form.dataset.busy) return;
  const values = formValues(form);
  const submitter = $('button[type="submit"]', form);
  setFormError(form, '');
  form.dataset.busy = '1';
  if (submitter) submitter.disabled = true;
  try {
    if (form.id === 'move-form') {
      await orderAction('propose', { slotId: values.slotId, original: Number(form.dataset.original) });
      closeDialog();
      announce('Предложение отправлено');
    } else if (form.id === 'compare-form') {
      const selected = state.profiles.filter(p => state.favorites.includes(p.id));
      state.filters = { ...values, type: '' };
      $('#comparison').innerHTML = compareOffers(selected, state.filters);
    } else if (form.id === 'budget') {
      Object.assign(state.filters, { name: values.name.trim(), budget: values.budget, frames: values.frames, free: Boolean(values.free) });
      renderCatalog();
      $('#catalog').scrollIntoView({ block: 'start' });
    } else if (form.id === 'search-form') {
      updateFilters(form);
      $('#catalog').scrollIntoView({ behavior: 'smooth' });
    } else if (form.id === 'auth-form') {
      const mode = form.dataset.mode;
      const result = await api('/auth/' + mode, 'POST', values);
      if (result.challenge) {
        if (!dialog.open || !form.isConnected) return;
        showDialog('Подтвердите почту', '');
        codeForm($('.modal-body', dialog), result, values.email,
          ({ user }) => afterAuth(user, false, true), () => authDialog('register', values.role));
      } else await afterAuth(result.user, false, mode === 'register');
    } else if (form.id === 'forgot-form') {
      const ticket = await api('/auth/forgot', 'POST', values);
      if (!dialog.open || !form.isConnected) return;
      showDialog('Новый пароль', '');
      codeForm($('.modal-body', dialog), ticket, values.email, () => {
        if (state.user?.email === values.email.trim().toLowerCase()) {
          state.user = state.order = state.studio = null;
          state.portfolio = [];
          renderRoute();
        }
        authDialog();
        const login = $('#auth-form', dialog);
        login.elements.email.value = values.email;
        login.insertAdjacentHTML('afterbegin', '<p class="notice" role="status">Пароль изменён. Войдите с новым паролем.</p>');
      }, () => forgotDialog(values.email));
    } else if (form.id === 'booking-form') {
      const booking = state.booking;
      if (!state.user || state.user.role !== 'client' || (state.user.demo && !booking.profile.demo)) {
        booking.draft = values;
        authDialog();
      } else {
        const item = booking.profile.packages.find(candidate => candidate.id === values.packageId);
        try {
          const order = await api('/orders', 'POST', {
            ...values, profileId: booking.profile.id, expectedPrice: item.price + Number(values.extra) * item.extra,
            expectedDuration: item.duration, expectedPhotos: item.photos, offerVersion: item.version,
          });
          state.booking = null;
          closeDialog();
          announce('Заявка отправлена');
          go('orders/' + order.id);
        } catch (error) {
          if (error.status !== 409) throw error;
          const fresh = await api('/profiles/' + booking.profile.id);
          state.profile = fresh;
          main.innerHTML = profileView(fresh, state);
          openBooking(fresh, booking.packageId, { ...values, slotId: '' });
          setFormError($('#booking-form'), error.message);
        }
      }
    } else if (form.id === 'quote-form') {
      await orderAction('quote', values);
      announce('Цена отправлена клиенту');
    } else if (form.id === 'message-form') {
      const id = state.order.id;
      const result = await api('/orders/' + id + '/messages', 'POST', values);
      // Keep draft quotes, selected files and unsaved photo choices intact.
      if (!form.isConnected || routeString() !== 'orders/' + id) return;
      if (form.elements.text.value === values.text) form.elements.text.value = '';
      if (result.messages.length >= state.order.messages.length) {
        state.order = { ...state.order, messages: result.messages };
        $('.chat-list').innerHTML = messageList(result.messages);
        scrollChat();
      }
    } else if (form.id === 'selection-form') {
      await orderAction('select', { ids: new FormData(form).getAll('photos') });
      announce('Выбор кадров сохранён');
    } else if (form.id === 'review-form') {
      await orderAction('review', values);
      announce('Отзыв сохранён');
    } else if (form.id === 'gallery-upload') {
      const id = state.order.id;
      const publish = $('[data-value="publish"]');
      if (publish) publish.disabled = true;
      let uploaded = 0;
      try {
        for (const file of form.elements.images.files) {
          await api('/orders/' + id + '/photos', 'POST', { ...await fileData(file), stage: values.stage });
          uploaded++;
        }
      } catch (error) {
        if (!uploaded) throw error;
        paintOrder(await api('/orders/' + id));
        announce(`Загружено: ${uploaded}. ${error.message}`);
        return;
      } finally {
        if (publish) publish.disabled = false;
      }
      paintOrder(await api('/orders/' + id));
      announce('Фотографии загружены');
    } else if (form.id === 'profile-form') {
      const packages = [...form.querySelectorAll('.package-edit')].map(row => {
        const read = name => $('[name="package' + name + '"]', row).value;
        return { name: read('Name'), price: read('Price'), duration: read('Duration'), photos: read('Photos'), extra: read('Extra') };
      });
      if ($('#portfolio-files').disabled) throw new Error('Дождитесь завершения загрузки фотографий.');
      await api('/studio/profile', 'PUT', {
        ...values, cities: commaList(values.cities), types: commaList(values.types),
        portfolio: state.portfolio.map(photo => photo.id), packages, published: Boolean(values.published),
      });
      await renderRoute({ keepScroll: true });
      announce('Профиль сохранён');
    } else if (form.id === 'slot-form') {
      const { count } = await api('/studio/slots', 'POST', values);
      state.month = values.localTime.slice(0, 7);
      await renderRoute({ keepScroll: true });
      announce(count > 1 ? 'Добавлено интервалов — ' + count : 'Свободное время добавлено');
    }
  } catch (error) {
    setFormError(form, error.message);
  } finally {
    form.dataset.busy = '';
    if (submitter) submitter.disabled = form.id === 'booking-form' && form.elements.slotId.options.length < 2;
  }
}

function installDialog() {
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (installed) {
    announce('Ракурс уже открыт как приложение');
    return;
  }
  showDialog('Установить Ракурс', `<div class="install-info"><span class="empty-icon">${icon('smartphone')}</span>
    <p>Добавьте Ракурс на главный экран, чтобы открывать его по иконке.</p>
    <h3>iPhone и iPad</h3><p>Откройте сайт в Safari. Нажмите «Поделиться», затем «На экран Домой» и «Добавить».</p>
    <h3>Android</h3><p>Откройте сайт в Chrome. В меню выберите «Установить приложение» или «Добавить на главный экран».</p>
  </div>`);
}

async function handleClick(button) {
  const { action, value, id, index, role, source, package: packageId } = button.dataset;
  if (action.startsWith('ref-')) return references.action(action,id);
  if (action === 'close') {
    state.booking = null;
    closeDialog();
  } else if (action === 'menu') {
    showDialog('Меню', `<nav class="menu-links"><a href="#catalog">${icon('search')} Фотографы</a><a href="#how">${icon('circle-help')} Как это работает</a>
      <a href="#favorites">${icon('heart')} Избранное</a><a href="#studio">${icon('camera')} Кабинет фотографа</a>
      <button class="text-button" data-action="install">${icon('smartphone')} Установить приложение</button></nav>`);
  } else if (action === 'city') {
    await cityDialog();
  } else if (action === 'choose-city') {
    state.filters.city = value;
    $('#search-city-label').textContent = value || 'Все города';
    closeDialog();
    updateFilters($('#search-form'));
  } else if (action === 'category') {
    const form = $('#search-form');
    form.elements.type.value = value;
    updateFilters(form);
    const active = $('#category-bar .selected');
    active?.focus({ preventScroll: true });
  } else if (action === 'reset') {
    state.filters = { city: '', type: '', date: '' };
    showHome();
  } else if (action === 'retry') {
    await renderRoute({ keepScroll: true });
  } else if (action === 'favorite') {
    const liked = state.favorites.includes(id);
    state.favorites = liked ? state.favorites.filter(item => item !== id) : [...state.favorites, id];
    store('kadr-favorites', state.favorites);
    button.classList.toggle('liked', !liked);
    button.setAttribute('aria-pressed', String(!liked));
    if (state.route === 'favorites') main.innerHTML = favoritesView(state);
    if (state.route.startsWith('p/')) button.innerHTML = icon('heart') + (liked ? ' В избранное' : ' В избранном');
    announce(liked ? 'Убрано из избранного' : 'Добавлено в избранное');
  } else if (action === 'card-photo') {
    const profile = state.profiles.find(item => item.id === id);
    if (!profile) return;
    if (state.matches && button.closest('#catalog-grid')) state.matchPages[id] = Number(index);
    else state.photoIndices[id] = Number(index);
    const container = button.closest('.card-visual');
    $('img', container).src = profile.portfolio[Number(index)];
    for (const item of container.querySelectorAll('.card-pages button')) {
      item.classList.toggle('current', item === button);
      item.setAttribute('aria-pressed', String(item === button));
    }
  } else if (action === 'lightbox') {
    showDialog('Фотография', `<img class="lightbox-photo" src="${e(source)}" alt="Фотография крупным планом">`, 'lightbox');
  } else if (action === 'all-slots') {
    state.filters.city = '';
    state.filters.date = state.filters.budget = state.filters.frames = '';
    main.innerHTML = profileView(state.profile, state);
  } else if (action === 'book') {
    const profile = state.profile?.id === id ? state.profile : await api('/profiles/' + id);
    const item = profile.packages.find(pkg => pkg.id === packageId);
    const extra = Math.max(0, Number(state.filters.frames || 0) - item.photos);
    openBooking(profile, packageId, { extra: Math.min(extra, extraLimit(item)) });
  } else if (action === 'forgot') {
    if (state.mailEnabled) forgotDialog($('#auth-form', dialog).elements.email.value);
    else showDialog('Восстановление пароля', '<p>Отправка писем пока не настроена. Обратитесь к администратору сайта.</p><button class="button button-outline full" data-action="login">Вернуться ко входу</button>');
  } else if (action === 'security') {
    accountSettings(state.user, state.mailEnabled, user => { state.user = user; });
  } else if (action === 'login' || action === 'register') {
    authDialog(action, role);
  } else if (action === 'demo-switch') {
    button.disabled = true;
    try {
      const { user } = await api('/auth/demo', 'POST', { role });
      await afterAuth(user, true);
    } finally { button.disabled = false; }
  } else if (action === 'propose') {
    const order = state.order;
    const times = await api('/orders/' + order.id + '/times');
    if (routeString() !== 'orders/' + order.id || !button.isConnected) return;
    if (!times.length) return showDialog('Перенос съёмки', '<p>Другого свободного времени для этого пакета в вашем городе пока нет. Обсудите варианты в переписке.</p>');
    showDialog('Перенос съёмки', `<form id="move-form" class="stack-form" data-original="${order.start}">
      <p>Текущая бронь · ${slotLabel(order)} · ${e(order.city)}</p>
      ${field('Новое время (местное)', `<select name="slotId" required><option value="">Выберите время</option>${times.map(slot =>
        `<option value="${e(slot.id)}">${slotLabel(slot)} · ${e(slot.timezone)}</option>`).join('')}</select>`)}
      <p class="form-hint">Цена и пакет сохранятся. Новое время останется свободным до согласия второй стороны. На ответ даётся до 24 часов, но не позднее начала любой из двух съёмок.</p>
      ${errorLine}
      <button type="submit" class="button button-primary">Предложить время</button>
    </form>`);
  } else if (action === 'move-answer') {
    button.disabled = true;
    try {
      await orderAction(value, { proposal: state.order.move.id });
      announce(value === 'approve' ? 'Съёмка перенесена' : 'Исходная бронь сохранена');
    } finally { button.disabled = false; }
  } else if (action === 'export-date') {
    saveCalendar(state.order);
  } else if (action === 'logout') {
    state.orders = [];
    await api('/auth/logout', 'POST');
    references.clear();
    state.user = null;
    state.order = state.studio = state.booking = null;
    state.portfolio = [];
    announce('Вы вышли из аккаунта');
    go('');
  } else if (action === 'install') {
    if (state.installPrompt) {
      const prompt = state.installPrompt;
      state.installPrompt = null;
      await prompt.prompt();
    } else installDialog();
  } else if (action === 'order-action' || action === 'cancel-order') {
    if (action === 'cancel-order') {
      showDialog('Отменить заказ?', '<p>Будущее время станет свободным. Клиент потеряет доступ к галерее заказа.</p><div class="cta-group"><button class="button button-outline" data-action="close">Вернуться</button><button class="button button-primary" data-action="order-action" data-value="cancel">Отменить заказ</button></div>');
      return;
    }
    button.disabled = true;
    try {
      await orderAction(value, value === 'accept' ? { quote: state.order.quote } : {});
      closeDialog();
      announce({ confirm: 'Заказ подтверждён', accept: 'Цена принята, заказ подтверждён', cancel: 'Заказ отменён', publish: 'Готовые фото доступны клиенту' }[value]);
    } finally {
      button.disabled = false;
    }
  } else if (action === 'refresh-order') {
    await renderRoute({ keepScroll: true });
  } else if (action === 'add-package') {
    const list = $('#package-edit-list');
    if (list.children.length >= 8) return announce('Можно добавить до восьми пакетов');
    list.insertAdjacentHTML('beforeend', packageRow());
    $('.package-edit:last-child input', list)?.focus();
  } else if (action === 'remove-package') {
    if ($('#package-edit-list').children.length <= 1) return announce('Оставьте хотя бы один пакет');
    button.closest('.package-edit').remove();
  } else if (action === 'remove-portfolio') {
    if ($('#portfolio-files').disabled) return announce('Дождитесь загрузки фотографий.');
    state.portfolio = state.portfolio.filter(photo => photo.id !== id);
    $('#portfolio-edit').innerHTML = portfolioEdit(state.portfolio);
  } else if (action === 'month') {
    const [year, month] = state.month.split('-').map(Number);
    state.month = new Date(Date.UTC(year, month - 1 + Number(value), 1)).toISOString().slice(0, 7);
    main.innerHTML = calendarView(state.studio, state.user, state.month);
  } else if (action === 'calendar-day') {
    const input = $('#slot-form [name="localTime"]');
    input.value = value + 'T11:00';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  } else if (action === 'delete-slot') {
    await api('/studio/slots/' + id, 'DELETE');
    await renderRoute({ keepScroll: true });
    announce('Интервал убран');
  }
}

async function addPortfolio(input) {
  const start = state.portfolio;
  const files = Array.from(input.files);
  const status = $('#upload-status');
  input.disabled = true;
  status.textContent = 'Загрузка фотографий…';
  let loaded = 0;
  try {
    if (start.length + files.length > 12) throw new Error('Можно добавить до 12 работ.');
    for (const file of files) {
      const photo = await api('/studio/portfolio', 'POST', await fileData(file));
      if (start !== state.portfolio) return;
      start.push(photo);
      loaded++;
    }
    status.textContent = 'Работы загружены. Сохраните профиль, чтобы применить изменения.';
  } catch (error) {
    status.textContent = error.message + (loaded ? ' Уже загружено: ' + loaded + '.' : '');
  } finally {
    input.disabled = false;
    input.value = '';
    const list = $('#portfolio-edit');
    if (list && start === state.portfolio) list.innerHTML = portfolioEdit(start);
  }
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (button && !button.disabled) {
    event.preventDefault();
    handleClick(button).catch(error => announce(error.message));
  } else if (dialog.open && event.target.closest('a[href^="#"]')) closeDialog();
});
document.addEventListener('submit', event => {
  event.preventDefault();
  submitForm(event.target);
});
document.addEventListener('reset', event => {
  if (event.target.id === 'order-search') $('.order-list').innerHTML = orderRows(state.orders, state.user);
});
document.addEventListener('input', event => {
  const input = event.target;
  if (input.closest('#order-search')) {
    $('.order-list').innerHTML = orderRows(searchOrders(state.orders, formValues(input.form)), state.user);
  }
  if (input.closest('#slot-form')) {
    const { localTime, count, step } = formValues(input.form);
    const date = Date.parse(localTime + ':00Z');
    const end = date + (count - 1) * Number(step) * 86400000;
    $('#series-range').textContent = Number.isFinite(date) && count > 1 && count <= 12
      ? 'Последний интервал — ' + formatDay(new Date(end).toISOString()) + '. При пересечении не добавится вся серия.' : '';
  }
  if (input.id === 'city-query') suggestCities(input.value);
  if (input.closest('#booking-form') && input.name === 'extra') bookingTotal(undefined, false);
  if (input.closest('#selection-form')) {
    $('[data-selection-count]').textContent = `${new FormData(input.form).getAll('photos').length} / ${state.order.package.photos + state.order.extra} кадров`;
  }
});
document.addEventListener('change', event => {
  const input = event.target;
  if (input.id === 'sort') {
    state.sort = input.value;
    renderCatalog();
  }
  if (input.closest('#search-form') && ['type', 'date'].includes(input.name)) updateFilters(input.form);
  if (input.closest('#booking-form') && input.name === 'packageId') bookingTotal(input.form.elements.slotId.value);
  if (input.id === 'portfolio-files') addPortfolio(input);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && event.target.id === 'city-query') {
    event.preventDefault();
    $('.city-option', dialog)?.click();
  }
});
dialog.addEventListener('close', () => { if (!dialog.open) dialog.replaceChildren(); });
dialog.addEventListener('cancel', () => { state.booking = null; });
$('.skip').addEventListener('click', event => {
  event.preventDefault();
  main.focus();
});
window.addEventListener('hashchange', () => {
  closeDialog();
  state.booking = null;
  renderRoute();
});
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  state.installPrompt = event;
});
window.addEventListener('appinstalled', () => {
  state.installPrompt = null;
  announce('Ракурс установлен');
});

$('#site-footer').innerHTML = footer();
const sessionReady = api('/session').then(({ user, demoEnabled, mailEnabled }) => {
  state.mailEnabled = mailEnabled;
  state.demoEnabled = demoEnabled;
  if (!user) return;
  state.user = user;
  renderHeader();
}).catch(() => {});
renderRoute();
window.setInterval(liveOrder, 5000);
window.setInterval(refreshUpdates, 15000);
document.addEventListener('visibilitychange', refreshUpdates);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

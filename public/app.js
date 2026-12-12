import { $, escape as e, icon, money, formatDay, slotLabel, noContent, field, errorLine, normalize, stored, store, api, fileData } from './ui.js';
import { header, footer, home, categoryBar, filteredProfiles, catalogCount, card, favoritesView, profileView, bookingFields } from './market.js';
import { invitePhotographer, inviteClient, orderList, orderView, messageList, editProfile, calendarView, packageRow, portfolioEdit } from './studio.js';

const main = $('#main');
const dialog = $('#dialog');
const toast = $('#toast');
const state = {
  user: null, route: '', profiles: [], categories: [], photoIndices: {}, filters: { city: '', type: '', date: '' },
  favorites: stored('kadr-favorites', []), sort: 'featured', month: new Date().toISOString().slice(0, 7),
  profile: null, order: null, studio: null, portfolio: [], booking: null, installPrompt: null,
};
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
function renderHeader() {
  $('#site-header').innerHTML = header(state.user, state.route);
}

async function loadCatalog() {
  try {
    const data = await api('/catalog');
    state.profiles = data.profiles;
    state.categories = data.categories;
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
      noContent('search', 'Фотографы не найдены', 'Попробуйте выбрать другой город, дату или вид съёмки.',
        '<button class="button button-outline" data-action="reset">Сбросить фильтры</button>');
}

function showHome() {
  main.innerHTML = home(state);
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
      if (route.startsWith('studio') && state.user?.role !== 'photographer') html = invitePhotographer(state.user);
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
        const orders = await api('/orders');
        html = orderList(orders, state.user);
      }
    } else {
      html = `<div class="wrap interior">${noContent('search', 'Страница не найдена', 'Вернитесь в каталог, чтобы найти фотографа.',
        '<a href="#catalog" class="button button-primary">В каталог</a>')}</div>`;
    }
    if (navigation !== current) return;
    main.innerHTML = html;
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

function authDialog(mode = 'login', role = 'client') {
  const register = mode === 'register';
  const keepRole = register ? role : state.booking ? 'client' : role;
  showDialog(register ? 'Создать аккаунт' : 'Войти в Ракурс', `
    <form class="stack-form" id="auth-form" data-mode="${mode}">
      ${register ? field('Вы регистрируетесь как', `<select name="role"><option value="client"${keepRole === 'client' ? ' selected' : ''}>Клиент</option><option value="photographer"${keepRole === 'photographer' ? ' selected' : ''}>Фотограф</option></select>`) : ''}
      ${register ? field('Имя', '<input name="name" autocomplete="name" maxlength="90" required>') : ''}
      ${field('Электронная почта', '<input type="email" name="email" autocomplete="email" maxlength="254" required>')}
      ${field('Пароль', `<input type="password" name="password" autocomplete="${register ? 'new-password' : 'current-password'}" ${register ? 'minlength="8"' : ''} maxlength="200" required>`)}
      ${errorLine}
      <button type="submit" class="button button-primary full">${register ? 'Зарегистрироваться' : 'Войти'} ${icon('arrow-right')}</button>
      <button type="button" class="text-button centered" data-action="${register ? 'login' : 'register'}" data-role="${keepRole}">${register ? 'Уже есть аккаунт? Войти' : 'Создать аккаунт'}</button>
    </form>
    ${state.booking && !state.booking.profile.demo ? '' : `<div class="demo-block"><p>Попробуйте сервис с демонстрационным аккаунтом.</p><div class="cta-group">
      <button type="button" class="button button-outline" data-action="demo-switch" data-role="client">Демо-клиент</button>
      ${state.booking ? '' : '<button type="button" class="button button-outline" data-action="demo-switch" data-role="photographer">Демо-фотограф</button>'}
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
  bookingTotal(draft.slotId);
}
function bookingTotal(chosen, refreshSlots = true) {
  const form = $('#booking-form', dialog);
  if (!form || !state.booking) return;
  const { profile } = state.booking;
  const item = profile.packages.find(candidate => candidate.id === form.elements.packageId.value) || profile.packages[0];
  const extra = Math.max(0, Number(form.elements.extra.value) || 0);
  $('#booking-total').textContent = money(item.price + extra * item.extra);
  $('#booking-breakdown').textContent = `${item.duration} мин · ${item.photos} фото включено${extra ? ' + ' + extra + ' доп. × ' + money(item.extra) : ''}`;
  if (!refreshSlots) return;
  const slots = profile.slots.filter(slot => slot.minutes >= item.duration);
  const ordered = [...slots].sort((a, b) => {
    const match = slot => (!state.filters.city || normalize(slot.city) === normalize(state.filters.city))
      && (!state.filters.date || slot.localTime.startsWith(state.filters.date));
    return Number(match(b)) - Number(match(a)) || a.start - b.start;
  });
  const control = form.elements.slotId;
  control.replaceChildren(new Option(slots.length ? 'Выберите дату и время' : 'Нет свободного времени', ''),
    ...ordered.map(slot => new Option(slotLabel(slot) + ' · ' + slot.city, slot.id)));
  control.value = ordered.some(slot => slot.id === chosen) ? chosen : '';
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
    const fresh = await api('/orders/' + order.id);
    if (state.order !== order || routeString() !== 'orders/' + order.id) return;
    const chat = $('.chat-list');
    const changed = JSON.stringify(order.messages) !== JSON.stringify(fresh.messages);
    if (changed && chat) {
      const bottom = chat.scrollHeight - chat.clientHeight - chat.scrollTop < 36;
      chat.innerHTML = messageList(fresh.messages);
      if (bottom) scrollChat();
    }
    const metaChanged = order.quote !== fresh.quote || order.status !== fresh.status
      || JSON.stringify(order.gallery) !== JSON.stringify(fresh.gallery) || JSON.stringify(order.review) !== JSON.stringify(fresh.review);
    const editing = Array.from(document.querySelectorAll('#message-form input, #quote-form input, #review-form textarea, #gallery-upload input'))
      .some(input => input.type === 'file' ? input.files.length : input.value && (input.closest('#quote-form') ? input.value !== String(order.quote || '') : true))
      || Array.from(document.querySelectorAll('#selection-form input[type="checkbox"]')).some(input => input.checked !== input.defaultChecked);
    if (metaChanged && !editing) paintOrder(fresh);
    else state.order = { ...order, messages: fresh.messages };
  } catch {}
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
    if (form.id === 'search-form') {
      updateFilters(form);
      $('#catalog').scrollIntoView({ behavior: 'smooth' });
    } else if (form.id === 'auth-form') {
      const mode = form.dataset.mode;
      const { user } = await api('/auth/' + mode, 'POST', values);
      await afterAuth(user, false, mode === 'register');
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
            expectedDuration: item.duration, expectedPhotos: item.photos,
          });
          state.booking = null;
          closeDialog();
          announce('Заявка отправлена');
          go('orders/' + order.id);
        } catch (error) {
          if (error.status !== 409) throw error;
          const fresh = await api('/profiles/' + booking.profile.id);
          state.profile = fresh;
          openBooking(fresh, booking.packageId, values);
          setFormError($('#booking-form'), error.message);
        }
      }
    } else if (form.id === 'quote-form') {
      await orderAction('quote', values);
      announce('Цена отправлена клиенту');
    } else if (form.id === 'message-form') {
      await orderAction('messages', values);
    } else if (form.id === 'selection-form') {
      await orderAction('select', { ids: new FormData(form).getAll('photos') });
      announce('Выбор кадров сохранён');
    } else if (form.id === 'review-form') {
      await orderAction('review', values);
      announce('Отзыв сохранён');
    } else if (form.id === 'gallery-upload') {
      const id = state.order.id;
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
      await api('/studio/slots', 'POST', values);
      state.month = values.localTime.slice(0, 7);
      await renderRoute({ keepScroll: true });
      announce('Свободное время добавлено');
    }
  } catch (error) {
    setFormError(form, error.message);
  } finally {
    form.dataset.busy = '';
    if (submitter) submitter.disabled = false;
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
    state.photoIndices[id] = Number(index);
    const container = button.closest('.card-visual');
    $('img', container).src = profile.portfolio[Number(index)];
    for (const item of container.querySelectorAll('.card-pages button')) {
      item.classList.toggle('current', item === button);
      item.setAttribute('aria-pressed', String(item === button));
    }
  } else if (action === 'lightbox') {
    showDialog('Фотография', `<img class="lightbox-photo" src="${e(source)}" alt="Фотография крупным планом">`, 'lightbox');
  } else if (action === 'book') {
    const profile = state.profile?.id === id ? state.profile : await api('/profiles/' + id);
    openBooking(profile, packageId);
  } else if (action === 'login' || action === 'register') {
    authDialog(action, role);
  } else if (action === 'demo-switch') {
    button.disabled = true;
    try {
      const { user } = await api('/auth/demo', 'POST', { role });
      await afterAuth(user, true);
    } finally { button.disabled = false; }
  } else if (action === 'logout') {
    await api('/auth/logout', 'POST');
    state.user = null;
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
      showDialog('Отменить заказ?', '<p>Забронированное время снова станет свободным.</p><div class="cta-group"><button class="button button-outline" data-action="close">Вернуться</button><button class="button button-primary" data-action="order-action" data-value="cancel">Отменить заказ</button></div>');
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
    state.portfolio = state.portfolio.filter(photo => photo.id !== id);
    $('#portfolio-edit').innerHTML = portfolioEdit(state.portfolio);
  } else if (action === 'month') {
    const [year, month] = state.month.split('-').map(Number);
    state.month = new Date(Date.UTC(year, month - 1 + Number(value), 1)).toISOString().slice(0, 7);
    main.innerHTML = calendarView(state.studio, state.user, state.month);
  } else if (action === 'calendar-day') {
    const input = $('#slot-form [name="localTime"]');
    input.value = value + 'T11:00';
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
document.addEventListener('input', event => {
  const input = event.target;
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
const sessionReady = api('/session').then(({ user }) => {
  if (!user) return;
  state.user = user;
  renderHeader();
}).catch(() => {});
renderRoute();
window.setInterval(liveOrder, 5000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

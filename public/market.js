import { escape as e, icon, money, formatDay, slotLabel, cityList, field, errorLine, noContent, normalize } from './ui.js';

const typeIcons = {
  'Портретная': 'user-round', 'Семейная': 'users', 'Свадебная': 'heart', 'Лавстори': 'sparkles',
  'Деловая': 'briefcase', 'Предметная': 'package', 'Репортажная': 'camera',
};
export const logo = () => `<a href="#/" class="brand" aria-label="Ракурс — главная"><span class="brand-icon">${icon('aperture')}</span>Ракурс<span class="brand-dot">.</span></a>`;

export function header(user, route) {
  const account = user ? (user.role === 'photographer' ? 'Кабинет' : 'Мои съёмки') : 'Войти';
  const accountLink = user ? `href="${user.role === 'photographer' ? '#studio' : '#orders'}"` : 'data-action="login"';
  return `<div class="topbar wrap">
    ${logo()}
    <nav class="primary-nav" aria-label="Основное меню">
      <a href="#catalog"${['', 'catalog'].includes(route) ? ' aria-current="page"' : ''}>Фотографы</a>
      <a href="#how">Как это работает</a>
    </nav>
    <div class="top-actions">
      <a class="button button-outline photographer-link" href="#studio">Для фотографов ${icon('arrow-up-right')}</a>
      <a class="icon-button header-heart" aria-label="Избранное" title="Избранное" href="#favorites">${icon('heart')}</a>
      <${user ? 'a' : 'button'} class="button button-dark account-button" ${accountLink}>${icon('user-round')} ${account}</${user ? 'a' : 'button'}>
      <button class="icon-button mobile-menu" data-action="menu" aria-label="Открыть меню">${icon('menu')}</button>
    </div>
  </div>`;
}

export function footer() {
  return `<div class="wrap footer-inner">
    <div>${logo()}<p>Сервис поиска фотографов<br>и бронирования съёмок</p></div>
    <nav aria-label="Ссылки"><a href="#catalog">Найти фотографа</a><a href="#studio">Кабинет фотографа</a><button class="text-button" data-action="install">${icon('smartphone')} Установить приложение</button></nav>
    <span class="footer-location">${icon('map-pin')} Все города России</span>
  </div>`;
}

function search(state) {
  const { filters, categories } = state;
  return `<form id="search-form" class="search-panel">
    <button type="button" class="search-field search-city" data-action="city">
      ${icon('map-pin')}
      <span><span class="search-label">Город</span><strong id="search-city-label">${e(filters.city || 'Все города')}</strong></span>
      ${icon('chevron-down')}
    </button>
    <label class="search-field search-kind">
      ${icon('camera')}
      <span><span class="search-label">Вид съёмки</span>
      <select aria-label="Вид съёмки" name="type">
        <option value="">Любой вид</option>
        ${categories.map(type => `<option value="${e(type)}"${filters.type === type ? ' selected' : ''}>${e(type)}</option>`).join('')}
      </select></span>${icon('chevron-down')}
    </label>
    <label class="search-field search-date">
      ${icon('calendar-days')}
      <span><span class="search-label">Дата</span>
      <span class="date-value" id="search-date-label">${filters.date ? formatDay(filters.date) : 'Любая дата'}</span>
      <input type="date" name="date" aria-label="Дата съёмки" value="${e(filters.date)}"></span>
      ${icon('chevron-down')}
    </label>
    <button class="button button-primary search-button" type="submit">${icon('search')} Найти фотографа</button>
  </form>`;
}

export function categoryBar(state) {
  const list = ['', ...state.categories];
  return list.map(type => `<button class="chip${state.filters.type === type ? ' selected' : ''}" type="button"
    data-action="category" data-value="${e(type)}" aria-pressed="${state.filters.type === type}">${icon(type ? (typeIcons[type] || 'camera') : 'layout-grid')}${e(type || 'Все съёмки')}</button>`).join('');
}

function guide() {
  return `<section class="guide" id="how">
    <h2>Как это работает</h2>
    <div class="guide-grid">
      <article>${icon('search')}<h3>Выберите фотографа</h3><p>Посмотрите работы, сравните стоимость и найдите свободное время.</p></article>
      <article>${icon('calendar-check')}<h3>Отправьте заявку</h3><p>Опишите съёмку и дождитесь подтверждения. Детали и способ оплаты обсудите в чате.</p></article>
      <article>${icon('images')}<h3>Получите фотографии</h3><p>Отметьте кадры для ретуши и скачайте готовые снимки из личной галереи.</p></article>
    </div>
  </section>`;
}

export function home(state) {
  return `<div class="wrap home">
    <section class="hero" aria-labelledby="hero-title">
      <img class="hero-image" src="/images/photohero.webp" alt="" fetchpriority="high">
      <div class="hero-content">
        <div class="hero-kicker"><span></span> ФОТОСЪЁМКИ ПО ВСЕЙ РОССИИ</div>
        <h1 id="hero-title">Найдите своего<br><em>фотографа.</em></h1>
        <p>Сравните работы, стоимость и свободные даты.<br class="desktop-break"> Договоритесь о съёмке напрямую.</p>
      </div>
    </section>
    ${search(state)}
    <div class="chips" id="category-bar" role="group" aria-label="Виды съёмок">${categoryBar(state)}</div>
    <section class="catalog" id="catalog" aria-labelledby="catalog-title">
      <div class="section-head">
        <div><h2 id="catalog-title">Фотографы</h2><p><span id="catalog-count" role="status"></span> <button class="text-button reset" id="catalog-reset" data-action="reset" hidden>Сбросить фильтры</button></p></div>
        <label class="sort-control">${icon('sliders-horizontal')}
          <select id="sort" aria-label="Сортировка">
            <option value="featured">Рекомендуем</option>
            <option value="price">Сначала дешевле</option>
            <option value="date">По ближайшей дате</option>
            <option value="rating">По рейтингу</option>
          </select>${icon('chevron-down')}
        </label>
      </div>
      <div id="catalog-grid" class="catalog-grid"></div>
    </section>
    ${guide()}
    <section class="join"><div><h2>Вы фотограф?</h2><p>Покажите свои работы и принимайте заявки на съёмки.</p></div><a href="#studio" class="button button-light">Кабинет фотографа ${icon('arrow-up-right')}</a></section>
  </div>`;
}

export function matchingSlot(profile, filters) {
  return profile.availability.find(slot => (!filters.city || normalize(slot.city) === normalize(filters.city))
    && (!filters.date || slot.localTime.startsWith(filters.date))) || null;
}
export function filteredProfiles(state) {
  const { profiles, filters } = state;
  const result = profiles.filter(profile =>
    (!filters.city || profile.cities.some(city => normalize(city) === normalize(filters.city))) &&
    (!filters.type || profile.types.includes(filters.type)) &&
    (!filters.date || matchingSlot(profile, filters)));
  if (state.sort === 'price') result.sort((a, b) => a.price - b.price);
  if (state.sort === 'date') result.sort((a, b) =>
    (matchingSlot(a, filters)?.start ?? Infinity) - (matchingSlot(b, filters)?.start ?? Infinity));
  if (state.sort === 'rating') result.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  return result;
}
export function catalogCount(count) {
  const last = count % 10, tens = count % 100;
  const noun = last === 1 && tens !== 11 ? 'фотограф' : last >= 2 && last <= 4 && (tens < 12 || tens > 14) ? 'фотографа' : 'фотографов';
  return `${count} ${noun}`;
}

export function card(profile, state, useFilters = true) {
  const index = state.photoIndices[profile.id] || 0;
  const images = profile.portfolio;
  const liked = state.favorites.includes(profile.id);
  const next = useFilters ? matchingSlot(profile, state.filters) : profile.next;
  return `<article class="card" data-profile="${e(profile.id)}">
    <div class="card-visual">
      <a href="#p/${e(profile.id)}" class="card-image-link" aria-label="Портфолио — ${e(profile.name)}">
        <img src="${e(images[index] || images[0])}" class="card-image card-img-${e(profile.id)}" alt="Работа фотографа ${e(profile.name)}" loading="lazy">
      </a>
      <span class="card-type">${e(profile.types[0])}</span>
      <button class="favorite ${liked ? 'liked' : ''}" type="button" aria-label="Избранное — ${e(profile.name)}" aria-pressed="${liked}" data-action="favorite" data-id="${e(profile.id)}">${icon('heart')}</button>
      ${images.length > 1 ? `<div class="card-pages" role="group" aria-label="Листать портфолио">${images.slice(0, 5).map((_, i) => `<button type="button" data-action="card-photo" data-id="${e(profile.id)}" data-index="${i}" aria-label="Работа ${i + 1}" aria-pressed="${i === index}" class="${i === index ? 'current' : ''}"></button>`).join('')}</div>` : ''}
    </div>
    <div class="card-body">
      <div class="card-name"><h3><a href="#p/${e(profile.id)}">${e(profile.name)}</a></h3>
        ${profile.rating ? `<span class="rating">${icon('star')} ${profile.rating.toFixed(1).replace('.', ',')} <small>(${profile.reviewCount})</small></span>` : ''}
      </div>
      <p class="card-city">${icon('map-pin')} ${e(useFilters && state.filters.city ? state.filters.city : profile.city)}</p>
      <p class="card-next${next ? '' : ' unavailable'}">${icon('calendar-days')} ${next ? 'Ближайшее: ' + slotLabel(next) : 'Свободных дат пока нет'}</p>
      <div class="card-bottom"><div><small>За съёмку от</small><strong>${money(profile.price)}</strong></div>
        <a class="card-link" href="#p/${e(profile.id)}">Профиль ${icon('arrow-up-right')}</a>
      </div>
    </div>
  </article>`;
}

export function favoritesView(state) {
  const selected = state.profiles.filter(profile => state.favorites.includes(profile.id));
  return `<div class="wrap interior">
    <a class="back-link" href="#catalog">${icon('arrow-left')} К фотографам</a>
    <h1>Избранное</h1>
    ${selected.length ? `<div class="catalog-grid">${selected.map(profile => card(profile, state, false)).join('')}</div>`
      : noContent('heart', 'Здесь будут избранные фотографы', 'Нажмите на сердечко в карточке, чтобы сохранить профиль.',
        '<a href="#catalog" class="button button-primary">Открыть каталог</a>')}
  </div>`;
}

export function profileView(profile, state) {
  const liked = state.favorites.includes(profile.id);
  const images = profile.portfolio;
  return `<div class="wrap interior profile-page">
    <a class="back-link" href="#catalog">${icon('arrow-left')} Все фотографы</a>
    <div class="profile-heading"><div><h1>${e(profile.name)}</h1><p>${icon('map-pin')} ${cityList(profile.cities)} ${profile.rating ? `<span class="rating">${icon('star')} ${profile.rating.toFixed(1).replace('.', ',')} <small>(${profile.reviewCount})</small></span>` : ''}</p></div>
      <button type="button" class="button button-outline" data-action="favorite" data-id="${e(profile.id)}" aria-pressed="${liked}">${icon('heart')} ${liked ? 'В избранном' : 'В избранное'}</button>
    </div>
    ${profile.demo ? '<p class="notice">Демонстрационный профиль. Можно попробовать бронирование с демо-аккаунтом.</p>' : ''}
    ${images.length ? `<section class="profile-portfolio${images.length === 1 ? ' single' : ''}" aria-label="Портфолио">${images.map((url, i) =>
      `<button type="button" data-action="lightbox" data-source="${e(url)}" aria-label="Открыть работу ${i + 1}"><img src="${e(url)}" alt="Работа ${i + 1}"></button>`).join('')}</section>` : ''}
    <div class="profile-content">
      <div class="profile-details">
        <section><h2>О фотографе</h2><p class="long-text">${e(profile.about || 'Фотограф пока не добавил описание.')}</p>
          <div class="chips simple">${profile.types.map(type => `<span class="chip">${icon(typeIcons[type] || 'camera')}${e(type)}</span>`).join('')}</div></section>
        <section id="packages"><h2>Пакеты съёмки</h2><div class="package-grid">${profile.packages.map(item => `
          <article class="panel package-card"><h3>${e(item.name)}</h3><strong>${money(item.price)}</strong>
            <p>${icon('clock')} ${item.duration} мин</p><p>${icon('images')} ${item.photos} фото в ретуши</p>
            <p>Доп. ретушь — ${money(item.extra)} за кадр</p>
            <button type="button" class="button button-outline" data-action="book" data-id="${e(profile.id)}" data-package="${e(item.id)}" ${profile.slots.some(slot => slot.minutes >= item.duration) ? '' : 'disabled'}>Выбрать время ${icon('arrow-right')}</button></article>`).join('')}</div></section>
        <section><h2>Условия</h2><p class="long-text">${e(profile.terms || 'Детали и способ оплаты можно согласовать с фотографом в чате.')}</p></section>
        <section><h2>Отзывы</h2>${profile.reviews.length ? profile.reviews.map(review => `<article class="panel review">
          <div><strong>${e(review.name)}</strong><span class="rating">${icon('star')} ${review.rating}</span></div><p class="long-text">${e(review.text)}</p></article>`).join('') : '<p class="muted">Отзывов пока нет.</p>'}</section>
      </div>
      <aside class="panel booking-summary">
        <small>Стоимость съёмки</small><strong>от ${money(profile.price)}</strong>
        <p>${icon('calendar-days')} ${profile.next ? 'Ближайшее время: ' + slotLabel(profile.next) : 'Свободных дат пока нет'}</p>
        <button type="button" class="button button-primary" data-action="book" data-id="${e(profile.id)}" ${profile.slots.length ? '' : 'disabled'}>Забронировать ${icon('arrow-right')}</button>
        <small>Фотограф вручную подтверждает заявку.</small>
      </aside>
    </div>
  </div>`;
}

export function bookingFields(profile, packageId, draft, filters) {
  const packageOptions = profile.packages.map(item => `<option value="${e(item.id)}" ${item.id === (draft.packageId || packageId) ? 'selected' : ''}>${e(item.name)} — ${money(item.price)}</option>`).join('');
  return `<form class="stack-form" id="booking-form">
    <p class="form-intro">${e(profile.name)} · ${cityList(profile.cities)}</p>
    <div class="form-grid">
      ${field('Пакет', `<select name="packageId">${packageOptions}</select>`)}
      ${field('Вид съёмки', `<select name="type">${profile.types.map(type => `<option${type === (draft.type || filters.type) ? ' selected' : ''}>${e(type)}</option>`).join('')}</select>`)}
      ${field('Дата и время (местное)', '<select name="slotId" required></select>', true)}
      ${field('Место съёмки', `<input name="location" maxlength="300" placeholder="Например, студия или парк" value="${e(draft.location)}">`, true)}
      ${field('Дополнительные кадры в ретуши', `<input type="number" name="extra" value="${e(draft.extra ?? 0)}" min="0" max="200" step="1" required>`, true)}
      ${field('Пожелания', `<textarea name="notes" rows="3" maxlength="2000" placeholder="Расскажите о съёмке">${e(draft.notes)}</textarea>`, true)}
    </div>
    <div class="total"><div><strong>Стоимость по выбранному пакету</strong><small id="booking-breakdown"></small></div><b id="booking-total"></b></div>
    <p class="form-hint">Заявка отправится фотографу. Способ оплаты можно согласовать в чате.</p>
    ${errorLine}
    <button class="button button-primary full" type="submit">Отправить заявку ${icon('arrow-right')}</button>
  </form>`;
}

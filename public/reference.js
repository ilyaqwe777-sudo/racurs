import { $, icon, escape as e } from './ui.js';
import { side, matches } from './vision/features.js';

export function referenceBar() {
  return `<section class="reference" aria-label="Поиск по референсу" id="reference">
    <input id="reference-file" type="file" accept="image/jpeg,image/png,image/webp" hidden>
    <div id="reference-tools"></div>
    <div id="reference-status" role="status"></div>
  </section>`;
}

async function decode(file) {
  if (!file || !['image/jpeg','image/webp','image/png'].includes(file.type)) throw new Error('Выберите фотографию в формате JPG, PNG или WebP.');
  if (file.size > 15 * 1024 * 1024) throw new Error('Выберите фотографию размером до 15 МБ.');
  if (typeof createImageBitmap !== 'function' || typeof Worker !== 'function') {
    throw new Error('В этом браузере нет поддержки поиска по фото. Откройте сайт в обновлённом браузере.');
  }
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) throw new Error('Не удалось прочитать фото. Попробуйте другое изображение.');
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 960 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const preview = canvas.getContext('2d');
    preview.fillStyle = '#fff';
    preview.fillRect(0,0,canvas.width,canvas.height);
    preview.drawImage(image, 0,0,canvas.width,canvas.height);
    const square = document.createElement('canvas');
    square.width = square.height = side;
    const ctx = square.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas,0,0,side,side);
    const { data } = ctx.getImageData(0,0,side,side);
    const pixels = new Uint8Array(side * side * 3);
    for (let i=0; i<side*side; i++) pixels.set(data.subarray(i*4,i*4+3), i*3);
    return { canvas, pixels };
  } finally { image.close(); }
}

function analyze(pixels, signal) {
  return new Promise((resolve,reject) => {
    const worker = new Worker('/vision/analyze.js');
    function end(data) {
      worker.terminate();
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (data) resolve(data);
      else reject(new Error('Не удалось запустить поиск. Проверьте подключение и повторите попытку.'));
    }
    const timer = setTimeout(() => end(null), 45000);
    const cancel = () => end(null);
    signal.addEventListener('abort', cancel, { once:true });
    worker.onerror = cancel;
    worker.onmessage = ({ data }) => end(data);
    worker.postMessage(pixels, [pixels.buffer]);
  });
}

// Keep the preview and embedding only in RAM for this tab. The only application
// request made by the search is an identical GET for all users and all photos.
export function referenceSearch(state, render, showDialog) {
  let job, active, status = '', mode = 'balanced', previousSort = 'featured';
  function paint() {
    const tools = $('#reference-tools');
    if (!tools) return;
    const sort = $('#sort');
    const option = sort.querySelector('[value="similar"]');
    if (active && !option) sort.add(new Option('По сходству', 'similar'),0);
    if (!active && option) option.remove();
    sort.value = state.sort;
    tools.innerHTML = job ? `
      <span class="ref-icon working">${icon('refresh-cw')}</span>
      <strong>Сравниваем с портфолио…</strong>
      <button class="text-button" data-action="ref-cancel">Отменить</button>` : active ? `
      <button class="ref-thumb" aria-label="Посмотреть референс" data-action="ref-view"></button>
      <div class="ref-copy"><strong>Ваш референс</strong><small>Фото осталось на устройстве</small></div>
      <select aria-label="Что важнее при подборе" id="ref-mode">
        <option value="balanced">Сюжет и стиль</option>
        <option value="light">Цвет и свет</option>
        <option value="subject">Сюжет</option>
      </select>
      <button class="text-button" data-action="ref-file">Заменить</button>
      <button class="icon-button" aria-label="Убрать референс" data-action="ref-remove">${icon('x')}</button>` : `
      <span class="ref-icon">${icon('image-up')}</span>
      <div class="ref-copy"><strong>Найти по референсу</strong>
        <small>Подберём похожие работы. Фото останется на устройстве. JPG, PNG или WebP до 15 МБ.</small></div>
      <button class="button button-outline" data-action="ref-file">Добавить фото</button>`;
    if (active && !job) {
      $('.ref-thumb').append(active.canvas);
      $('#ref-mode').value = mode;
    }
    $('#reference-status').textContent = status;
    $('#reference').classList.toggle('ref-active', Boolean(active && !job));
  }

  function rank() {
    if (!active) return;
    state.matches = matches(state.profiles, active.reference, active.vectors, mode);
    state.matchPages = {};
  }
  function cancel() {
    job?.abort();
    job = null;
    status = '';
  }
  function clear() {
    cancel();
    if (state.sort === 'similar') state.sort = previousSort;
    active = state.matches = null;
    state.matchPages = {};
    mode = 'balanced';
  }
  async function search(file) {
    cancel();
    const task = job = new AbortController();
    const { signal } = task;
    paint();
    try {
      const { pixels, canvas } = await decode(file);
      if (signal.aborted) return;
      const reference = await analyze(pixels, signal);
      let result;
      for (let attempt=0; attempt<12; attempt++) {
        const url = attempt === 11 ? '/api/visual-index' : '/api/visual-index?wait';
        const response = await fetch(url, { signal, cache:'no-store' });
        if (!response.ok) throw new Error('Каталог временно недоступен. Повторите поиск позже.');
        result = await response.json();
        if (!result.pending || result.unavailable || attempt === 11) break;
        if ($('#reference-status')) $('#reference-status').textContent = 'Готовим новые работы, осталось — ' + result.pending;
        await new Promise(resolve => setTimeout(resolve, 850));
      }
      if (signal.aborted) return;
      const vectors = new Map(Object.entries(result.vectors).map(([url, encoded]) =>
        [url, Uint8Array.from(atob(encoded), c => c.charCodeAt(0))]));
      if (!vectors.size) throw new Error(result.pending ? 'Портфолио ещё обрабатываются. Повторите поиск чуть позже.' : 'Пока нет доступных работ для сравнения.');
      active = { reference, vectors, canvas };
      rank();
      if (state.sort !== 'similar') previousSort = state.sort;
      state.sort = 'similar';
      status = result.skipped || result.pending ? 'Некоторые работы пока недоступны для сравнения. Повторите поиск позже.' : '';
    } catch (error) {
      if (signal.aborted) return;
      status = error instanceof TypeError ? 'Проверьте интернет и повторите поиск.' : error.message;
    } finally {
      if (job === task) {
        job = null;
        paint();
        render();
      }
    }
  }
  function action(name, id) {
    if (name === 'ref-file') return $('#reference-file').click();
    if (name === 'ref-cancel') cancel();
    if (name === 'ref-remove') clear();
    if (name === 'ref-view' || name === 'ref-compare') {
      const match = state.matches?.get(id);
      if (!active) return;
      const profile = state.profiles.find(p => p.id === id);
      showDialog(match ? 'Сравнить фотографии' : 'Ваш референс', `<div class="ref-pair">
        <figure><div id="ref-full"></div><figcaption>Ваш референс</figcaption></figure>
        ${match ? `<figure><img src="${e(profile.portfolio[state.matchPages[id] ?? match.index])}" alt="Похожая работа"><figcaption>${e(profile.name)}</figcaption></figure>` : ''}
      </div>${match ? `<a class="button button-dark full" href="#p/${e(id)}">К фотографу ${icon('arrow-right')}</a>` : ''}`, 'ref-dialog');
      const copy = active.canvas.cloneNode();
      copy.getContext('2d').drawImage(active.canvas,0,0);
      $('#ref-full').append(copy);
      return;
    }
    paint();
    render();
  }

  document.addEventListener('change', event => {
    const input = event.target;
    if (input.id === 'reference-file' && input.files.length) {
      const file = input.files[0];
      input.value = '';
      search(file);
    }
    if (input.id === 'ref-mode') {
      mode = input.value;
      state.sort = 'similar';
      rank();
      $('#sort').value = state.sort;
      render();
    }
  });
  for (const name of ['dragover','dragleave','drop']) {
    document.addEventListener(name, event => {
      const area = event.target.closest?.('#reference');
      if (!area) return;
      event.preventDefault();
      area.classList.toggle('dragging', name === 'dragover');
      if (name === 'drop' && event.dataTransfer.files.length) search(event.dataTransfer.files[0]);
    });
  }
  return { action, clear, paint, rank };
}

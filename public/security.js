import { $, escape as e, icon, api, field, errorLine } from './ui.js';

const newPassword = () => field('Новый пароль', '<input name="password" type="password" minlength="8" maxlength="200" autocomplete="new-password" required>') +
  field('Повторите пароль', '<input name="repeat" type="password" minlength="8" maxlength="200" autocomplete="new-password" required>');

function error(form, message) {
  const line = $('[data-form-error]', form);
  line.hidden = !message;
  line.textContent = message;
}

// Events stay local so the public and admin pages can share the same forms.
function submitLocally(form, action) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    event.stopPropagation();
    if (form.dataset.busy) return;
    form.dataset.busy = '1';
    error(form, '');
    const values = Object.fromEntries(new FormData(form));
    const button = $('button[type="submit"]', form);
    button.disabled = true;
    try {
      if ('repeat' in values && values.password !== values.repeat) throw new Error('Введённые пароли не совпадают.');
      delete values.repeat;
      await action(values);
    } catch (reason) {
      error(form, reason.message);
    } finally {
      button.disabled = false;
      delete form.dataset.busy;
    }
  });
}

export function codeForm(root, ticket, email, done, back) {
  const { purpose } = ticket;
  const reset = purpose === 'reset';
  const action = { signup: 'Завершить регистрацию', verify: 'Подтвердить почту', reset: 'Сохранить пароль', admin: 'Подтвердить вход' }[purpose];
  root.innerHTML = `<form class="stack-form security-form" id="code-form">
    <p class="security-target">${reset ? 'Если для этого адреса есть аккаунт, код придёт на' : 'Код отправлен на'} <strong>${e(email)}</strong></p>
    ${field('Код из письма', '<input class="otp" name="code" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" autocomplete="one-time-code" placeholder="00000000" required>')}
    <p class="form-hint">Код действует 10 минут. Если письма нет, проверьте папку «Спам».</p>
    ${reset ? newPassword() : ''}
    ${errorLine}
    <button class="button button-primary full" type="submit">${action} ${icon('arrow-right')}</button>
    <button class="text-button centered" type="button" data-resend disabled>Выслать код ещё раз</button>
    <button class="text-button centered" type="button" data-back>Назад</button>
  </form>`;
  const form = $('#code-form', root);
  const resend = $('[data-resend]', form);
  const input = form.elements.code;
  input.focus({ preventScroll: true });
  function countdown() {
    if (!form.isConnected) return;
    const seconds = Math.ceil((ticket.resendAt - Date.now()) / 1000);
    resend.disabled = seconds > 0;
    resend.textContent = seconds > 0 ? 'Выслать код повторно через ' + seconds + ' с' : 'Выслать код ещё раз';
    if (seconds > 0) setTimeout(countdown, 1000);
  }
  countdown();
  $('[data-back]', form).onclick = () => back();
  resend.onclick = async () => {
    if (form.dataset.busy) return;
    form.dataset.busy = '1';
    resend.disabled = true;
    error(form, '');
    try {
      ticket = await api('/auth/resend', 'POST', { challenge: ticket.challenge });
      input.value = '';
      input.focus();
      countdown();
    } catch (reason) {
      resend.disabled = false;
      error(form, reason.message);
    } finally {
      delete form.dataset.busy;
    }
  };
  submitLocally(form, async values => {
    const path = reset ? '/auth/reset' : purpose === 'admin' ? '/admin/confirm' : '/auth/confirm';
    const result = await api(path, 'POST', { ...values, purpose, challenge: ticket.challenge });
    form.reset();
    await done(result);
  });
}

export function accountSettings(user, mailEnabled, changed) {
  const popup = document.createElement('dialog');
  popup.setAttribute('aria-labelledby', 'security-title');
  popup.innerHTML = `<div class="modal-head"><h2 id="security-title">Безопасность</h2>
    <button class="icon-button" aria-label="Закрыть" type="button">${icon('x')}</button></div><div class="modal-body"></div>`;
  document.body.append(popup);
  const root = $('.modal-body', popup);
  $('.modal-head button', popup).onclick = () => popup.close();
  popup.onclose = () => popup.remove();
  function update(account, message) {
    user = account;
    changed(account);
    settings(message);
  }
  function settings(success = '') {
    root.innerHTML = `<div class="stack-form security-form">
      ${success ? `<p class="notice" role="status">${e(success)}</p>` : ''}
      <div class="security-id">${icon('shield-check')}<div><strong>${e(user.email)}</strong>
        <p class="form-hint">${user.emailVerified ? 'Почта подтверждена' : 'Почта не подтверждена'}</p></div></div>
      ${!user.emailVerified && mailEnabled ? '<button class="button button-primary full" type="button" data-verify>Подтвердить почту</button>' : ''}
      <button class="button button-outline full" data-password>${icon('square-pen')} Изменить пароль</button>
      <button class="button button-outline full" data-revoke>${icon('log-out')} Выйти на всех устройствах</button>
      ${errorLine}
    </div>`;
    $('[data-password]', root).onclick = passwordForm;
    $('[data-revoke]', root).onclick = () => {
      root.innerHTML = `<form class="stack-form" id="logout-all-form">
        <p>Все сеансы, включая текущий, завершатся. Для входа снова потребуется пароль.</p>
        ${errorLine}<button type="submit" class="button button-dark full">Выйти на всех устройствах</button>
        <button class="text-button centered" type="button" data-back>Отмена</button></form>`;
      $('[data-back]', root).onclick = () => settings();
      submitLocally($('form', root), async () => {
        await api('/auth/logout-all', 'POST');
        location.reload();
      });
    };
    const verify = $('[data-verify]', root);
    if (verify) verify.onclick = async () => {
      verify.disabled = true;
      try {
        const ticket = await api('/auth/verify', 'POST');
        if (verify.isConnected) codeForm(root, ticket, user.email, result => update(result.user, 'Почта подтверждена.'), settings);
      } catch (reason) {
        if (verify.isConnected) error(root, reason.message);
      } finally { verify.disabled = false; }
    };
  }
  function passwordForm() {
    root.innerHTML = `<form class="stack-form" id="change-password-form">
      ${field('Текущий пароль', '<input name="currentPassword" type="password" maxlength="200" autocomplete="current-password" required>')}
      ${newPassword()}
      <p class="form-hint">Минимум 8 символов. После изменения пароля на других устройствах потребуется повторный вход.</p>
      ${errorLine}<button class="button button-primary full" type="submit">Сохранить пароль</button>
      <button class="text-button centered" type="button" data-back>Назад</button></form>`;
    $('[data-back]', root).onclick = () => settings();
    submitLocally($('form', root), async values => {
      const result = await api('/auth/change-password', 'POST', values);
      update(result.user, 'Пароль изменён. Остальные сеансы завершены.');
    });
  }
  settings();
  popup.showModal();
}

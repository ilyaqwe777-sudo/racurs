import owner from './owner.json' with { type: 'json' };
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { escape } from './public/ui.js';

const labels = {
  fullName:'ФИО предпринимателя', inn:'ИНН', ogrnip:'ОГРНИП',
  postalAddress:'адрес для обращений', supportEmail:'почта поддержки',
  privacyEmail:'почта для запросов о данных', edition:'дата и номер редакции',
  providers:'исполнители, адреса, страны и порученные операции',
  retention:'сроки хранения и уничтожения по целям, включая резервные копии',
  consentPurpose:'одна конкретная цель согласия', consentData:'данные для указанной цели',
  consentTerm:'срок и условие прекращения согласия',
};
export function renderLegal(html, config = owner) {
  const ready = config.approved === true && Object.keys(labels).every(key =>
    typeof config[key] === 'string' && config[key].trim());
  return html.replace(/{{(\w+)}}/g, (_, key) => {
    if (key === 'draft') return ready ? '' : '<p><strong>Проект документа. Условия и реквизиты требуют проверки владельцем.</strong></p>';
    if (!Object.hasOwn(labels,key)) throw Error('Неизвестное поле документа');
    return escape(config[key]?.trim() || '[' + labels[key] + ']');
  });
}
export function documents(dir) {
  return new Map(['contacts','privacy','terms','consent','photos'].map(name => {
    const file = resolve(dir,name + '.html');
    return [file,renderLegal(readFileSync(file,'utf8'))];
  }));
}

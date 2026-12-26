// Приглашения в окне участников и на панели документа.
import { api, confirmAction, element, formatDate, ROLE_NAMES } from './shared.js';

export function mountInvitations(container) {
  const field = element('select', {'aria-label': 'Роль по приглашению'},
    element('option', {value: 'suggester'}, 'Предложения и комментарии'),
    element('option', {value: 'editor'}, 'Редактор'),
    element('option', {value: 'viewer'}, 'Чтение'));
  const create = element('button', {type: 'submit'}, 'Создать ссылку');
  const form = element('form', {class: 'row'}, field, create);
  const status = element('p', {class: 'note invite-status', role: 'status'});
  const list = element('ul', {class: 'plain invitation-list', 'aria-label': 'Действующие приглашения'});
  container.replaceChildren(element('h3', {text: 'Приглашения'}), form, status, list);
  let context;

  function close() {
    context?.request.abort();
    context = null;
    container.hidden = true;
  }

  async function refresh(view) {
    const revision = ++view.revision;
    try {
      const invitations = await api(view.path, {signal: view.request.signal});
      if (context !== view || revision !== view.revision) return;
      list.replaceChildren(...invitations.map(invite => invitationRow(view, invite)));
      if (!invitations.length) list.append(element('li', {class: 'note', text: 'Действующих приглашений нет.'}));
    } catch (error) {
      if (context === view && revision === view.revision) status.textContent = error.message;
    }
  }

  function invitationRow(view, invite) {
    const role = ROLE_NAMES[invite.role];
    const fallback = element('input', {readonly: '', hidden: '', value: invite.url ?? '', 'aria-label': 'Ссылка на приглашение'});
    const copy = invite.url ? element('button', {type: 'button', class: 'link', onclick: async () => {
      try {
        await navigator.clipboard.writeText(invite.url);
        if (context === view) status.textContent = 'Ссылка скопирована.';
      } catch {
        if (context !== view) return;
        fallback.hidden = false;
        fallback.focus();
        fallback.select();
        status.textContent = 'Ссылка выделена. Скопируйте её вручную.';
      }
    }}, 'Копировать') : null;
    return element('li', {},
      element('div', {class: 'invitation-meta'},
        element('span', {class: 'pill', text: role}),
        element('time', {class: 'note', datetime: new Date(invite.expiresAt).toISOString(),
          text: 'до ' + formatDate(invite.expiresAt)}),
        invite.url ? null : element('span', {class: 'note', text: 'Ссылка из прежней версии'})),
      element('div', {class: 'invitation-actions'}, copy,
        element('button', {type: 'button', class: 'link danger', onclick: async event => {
          const button = event.currentTarget;
          if (!await confirmAction({title: 'Отозвать приглашение?', action: 'Отозвать',
            message: 'По этой ссылке больше нельзя будет войти.'}) || context !== view) return;
          button.disabled = true;
          try {
            await api(view.path + '/' + encodeURIComponent(invite.id), {method: 'DELETE'});
            if (context !== view) return;
            status.textContent = 'Приглашение отозвано.';
            await refresh(view);
            if (context === view) create.focus();
          } catch (error) {
            if (context === view) status.textContent = error.message;
          } finally {
            button.disabled = false;
          }
        }}, 'Отозвать')),
      fallback);
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const view = context;
    if (!view || create.disabled) return;
    create.disabled = true;
    try {
      await api(view.path, {method: 'POST', body: {role: field.value}});
      if (context !== view) return;
      status.textContent = 'Приглашение создано.';
      await refresh(view);
    } catch (error) {
      if (context === view) status.textContent = error.message;
    } finally {
      if (context === view) create.disabled = false;
    }
  };

  return {
    close,
    open(id) {
      if (context?.id === id) return;
      close();
      const view = {id, path: `/api/documents/${encodeURIComponent(id)}/invites`, request: new AbortController(), revision: 0};
      context = view;
      field.value = 'suggester';
      create.disabled = false;
      status.textContent = '';
      container.hidden = false;
      list.replaceChildren(element('li', {class: 'note', text: 'Загружаем приглашения…'}));
      void refresh(view);
    },
  };
}

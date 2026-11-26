import { esc } from './util.js';

const toastRoot = () => document.getElementById('toasts');

/** Show a short message. type: info | success | warn | error */
export function toast(message, { type = 'info', timeout = 3500, action = null } = {}) {
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `<span>${esc(message)}</span>`;
  if (action) {
    const b = document.createElement('button');
    b.className = 'toast-action';
    b.textContent = action.label;
    b.onclick = () => { action.onClick(); remove(); };
    el.appendChild(b);
  }
  const close = document.createElement('button');
  close.className = 'toast-close'; close.setAttribute('aria-label', 'Tutup'); close.textContent = '×';
  close.onclick = () => remove();
  el.appendChild(close);
  toastRoot().appendChild(el);
  let timer = timeout ? setTimeout(remove, timeout) : null;
  function remove() { clearTimeout(timer); el.classList.add('out'); setTimeout(() => el.remove(), 200); }
  return remove;
}

/**
 * Modal dialog. buttons: [{label, value, kind:'primary'|'danger'|'ghost'}]
 * Resolves with the chosen value (or null on dismiss).
 */
export function dialog({ title, body = '', html = null, buttons = [{ label: 'OK', value: true, kind: 'primary' }], dismissable = true, input = null }) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="mdl-title">
        <h2 id="mdl-title">${esc(title)}</h2>
        <div class="modal-body">${html ?? `<p>${esc(body)}</p>`}</div>
        ${input ? `<input class="input modal-input" type="text" value="${esc(input.value || '')}" placeholder="${esc(input.placeholder || '')}" maxlength="300">` : ''}
        <div class="modal-actions">${buttons.map((b, i) => `<button class="btn btn-${b.kind || 'ghost'}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div>
      </div>`;
    root.appendChild(wrap);
    const inp = wrap.querySelector('.modal-input');
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => {
      if (e.key === 'Escape' && dismissable) done(null);
      if (e.key === 'Enter' && inp && document.activeElement === inp) { const b = buttons.find((x) => x.kind === 'primary'); if (b) done({ value: b.value, input: inp.value }); }
    };
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-i]');
      if (btn) { const b = buttons[+btn.dataset.i]; done(inp ? { value: b.value, input: inp.value } : b.value); }
      else if (e.target === wrap && dismissable) done(null);
    });
    setTimeout(() => (inp || wrap.querySelector('.btn-primary') || wrap.querySelector('button'))?.focus(), 30);
    if (inp) setTimeout(() => inp.select(), 40);
  });
}

export const confirmDialog = (title, body, okLabel = 'OK', kind = 'primary') =>
  dialog({ title, body, buttons: [{ label: 'Batal', value: false }, { label: okLabel, value: true, kind }] }).then((v) => v === true);

export async function promptDialog(title, value = '', placeholder = '') {
  const r = await dialog({ title, input: { value, placeholder }, buttons: [{ label: 'Batal', value: false }, { label: 'Simpan', value: true, kind: 'primary' }] });
  return r && r.value ? r.input : null;
}

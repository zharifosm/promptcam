import { listScripts, createScript, duplicateScript, deleteScript, saveScript, searchScripts } from '../store.js';
import { esc, debounce, fmtDate, on } from '../util.js';
import { dialog, confirmDialog, promptDialog, toast } from '../ui.js';
import { go } from '../app.js';

export async function mount(view) {
  let scripts = [], filterIds = null, category = '', query = '';
  view.innerHTML = `
    <header class="topbar"><h1>Script Library</h1><button class="btn btn-primary btn-sm" id="new">＋ Baharu</button></header>
    <div class="search-row"><input class="input" type="search" id="q" placeholder="Cari tajuk, kategori atau isi skrip…" autocomplete="off" enterkeyhint="search"></div>
    <div class="chips" id="cats"></div>
    <div class="list" id="list"></div>
    <p class="muted small" id="count"></p>`;
  const listEl = view.querySelector('#list');

  async function load() { scripts = await listScripts(); render(); }

  function render() {
    const cats = [...new Set(scripts.map((s) => s.category).filter(Boolean))].sort();
    view.querySelector('#cats').innerHTML = cats.length ? ['', ...cats].map((c) => `<button class="chip ${c === category ? 'active' : ''}" data-cat="${esc(c)}">${c ? esc(c) : 'Semua'}</button>`).join('') : '';
    let shown = scripts;
    if (category) shown = shown.filter((s) => s.category === category);
    if (filterIds) shown = shown.filter((s) => filterIds.has(s.id));
    listEl.innerHTML = shown.map((s) => `
      <div class="item" data-id="${s.id}">
        <a class="item-main" href="#/editor/${s.id}"><strong>${esc(s.title)}</strong>
          <div class="muted small">${s.words.toLocaleString()} perkataan · ${fmtDate(s.updatedAt)}${s.category ? ` · <span class="chip-inline">${esc(s.category)}</span>` : ''}</div>
          <div class="snippet">${highlight(s.preview || '')}</div></a>
        <div class="item-actions">
          <a class="btn btn-sm btn-primary" href="#/studio/${s.id}" aria-label="Start Teleprompter">▶</a>
          <button class="btn btn-sm btn-ghost" data-menu="${s.id}" aria-label="Lagi tindakan">⋯</button>
        </div>
      </div>`).join('') || `<div class="empty">${query ? 'Tiada skrip sepadan dengan carian.' : 'Belum ada skrip. Tekan ＋ Baharu.'}</div>`;
    view.querySelector('#count').textContent = `${shown.length} daripada ${scripts.length} skrip`;
  }

  function highlight(text) {
    if (!query) return esc(text);
    const i = text.toLowerCase().indexOf(query.toLowerCase());
    if (i < 0) return esc(text);
    return esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + query.length)) + '</mark>' + esc(text.slice(i + query.length));
  }

  const doSearch = debounce(async () => {
    query = view.querySelector('#q').value.trim();
    filterIds = query ? await searchScripts(query) : null;
    render();
  }, 200);
  view.querySelector('#q').addEventListener('input', doSearch);
  view.querySelector('#new').onclick = async () => { const s = await createScript({ title: 'Skrip baharu', category }); go('#/editor/' + s.id); };
  on(view, 'click', '[data-cat]', (e, b) => { category = b.dataset.cat; render(); });
  on(view, 'click', '[data-menu]', async (e, b) => {
    const s = scripts.find((x) => x.id === b.dataset.menu);
    const act = await dialog({
      title: s.title,
      body: 'Pilih tindakan:',
      buttons: [
        { label: 'Namakan semula', value: 'rename' },
        { label: 'Kategori', value: 'cat' },
        { label: 'Duplikasi', value: 'dup' },
        { label: 'Padam', value: 'del', kind: 'danger' },
      ],
    });
    if (act === 'rename') {
      const t = await promptDialog('Namakan semula', s.title);
      if (t != null) { await saveScript(s.id, { title: t }); toast('Nama dikemas kini.', { type: 'success' }); load(); }
    } else if (act === 'cat') {
      const c = await promptDialog('Kategori (kosongkan untuk buang)', s.category || '', 'cth. YouTube, Kelas, Iklan');
      if (c != null) { await saveScript(s.id, { category: c }); load(); }
    } else if (act === 'dup') {
      await duplicateScript(s.id); toast('Skrip diduplikasi.', { type: 'success' }); load();
    } else if (act === 'del') {
      if (await confirmDialog('Padam skrip?', `“${s.title}” akan dipadam secara kekal daripada peranti ini.`, 'Padam', 'danger')) {
        await deleteScript(s.id); toast('Skrip dipadam.'); load();
      }
    }
  });
  await load();
}

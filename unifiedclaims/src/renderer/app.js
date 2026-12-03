if (!window.__unifiedClaimsAppLoaded) {
  window.__unifiedClaimsAppLoaded = true;

  (() => {
    'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const uc = window.uc;

// ---------- утилиты ----------
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
const money = (n) => Number(n || 0).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (s) => { if (!s) return ''; const d = new Date(String(s).replace(' ', 'T') + 'Z'); return isNaN(d) ? s : d.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }); };
const letters = (i) => { let s = '', n = i; do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0); return s; };
let toastTimer;
function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => e.classList.remove('show'), 3200); }
async function run(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r === undefined ? null : r; }
  catch (e) { toast(e.message || String(e)); console.error(e); return undefined; }
}
const ok = (r) => r !== undefined; // run() возвращает undefined только при ошибке
const STATUS = { draft: 'Черновик', generated: 'Документ создан', previewed: 'Просмотрена', approved: 'Подтверждена', sent: 'Отправлена' };
const statusPill = (s) => `<span class="pill-status ${esc(s)}">${esc(STATUS[s] || s)}</span>`;
// Стандартный текст письма (тот же, что в src/core/mailText.js)
const DEFAULT_MAIL_BODY = 'Здравствуйте!\n\nНаправляем претензию по договору {contract_number}, КП {kp_number}.\nСумма задолженности: {total} руб. (основной долг {debt} руб., пени {penalty} руб.).\n\nПретензия во вложении.';
const MAIL_FIELDS_HELP = ['consumer_name', 'supplier_name', 'contract_number', 'kp_number', 'claim_ref', 'premises_address', 'debt', 'penalty', 'total'];
function debounce(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// модальные окна
let modalOnClose = null;
function modal(title, html, size = '') {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal-card').className = 'modal-card ' + size;
  $('#modal').classList.remove('hidden');
}
function closeModal() { $('#modal').classList.add('hidden'); $('#modal-body').innerHTML = ''; if (modalOnClose) { const f = modalOnClose; modalOnClose = null; f(); } }
$('#modal-close').onclick = closeModal;
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#confirm-layer') && !$('#modal').classList.contains('hidden')) closeModal(); });

// слой поверх модального окна: confirm и мини-формы
function layerOpen(html, width = 480) {
  const layer = document.createElement('div');
  layer.id = 'confirm-layer'; layer.className = 'modal'; layer.style.zIndex = 20;
  layer.innerHTML = `<div class="modal-card" style="width:min(${width}px,100%)">${html}</div>`;
  document.body.appendChild(layer);
  return layer;
}
// Возвращает слой при согласии (вызывающий обязан сделать layer.remove()) или false
function ask({ title = 'Подтверждение', text = '', ok: okLabel = 'Подтвердить', danger = false, body = '' }) {
  return new Promise((resolve) => {
    const layer = layerOpen(`<div class="modal-head"><h3>${esc(title)}</h3></div><p style="font-size:13px;line-height:1.5;margin:0 0 6px">${text}</p>${body}<div class="modal-actions"><button class="secondary" data-no>Отмена</button><button class="${danger ? 'danger solid' : 'primary'}" data-yes>${esc(okLabel)}</button></div>`);
    layer.querySelector('[data-no]').onclick = () => { layer.remove(); resolve(false); };
    layer.querySelector('[data-yes]').onclick = () => resolve(layer);
    layer.addEventListener('mousedown', (e) => { if (e.target === layer) { layer.remove(); resolve(false); } });
  });
}
// Информационное окно вместо alert(): нативный alert в Electron на Windows «замораживает» поля ввода
function infoBox(title, html) {
  const layer = layerOpen(`<div class="modal-head"><h3>${esc(title)}</h3></div><p style="font-size:13px;line-height:1.5;margin:0 0 6px">${html}</p><div class="modal-actions"><button class="primary" data-ok>Понятно</button></div>`);
  layer.querySelector('[data-ok]').onclick = () => layer.remove();
}
async function confirmBox(opts) { const l = await ask(opts); if (l) l.remove(); return !!l; }

// удаление с повторным подтверждением, если есть отправленные претензии
async function withForce(fn) {
  try { await fn(false); return true; }
  catch (e) {
    if (e.code === 'HAS_SENT' && await confirmBox({ title: 'Есть отправленные претензии', text: esc(e.message) + ' Продолжить?', ok: 'Да, удалить', danger: true })) {
      try { await fn(true); return true; } catch (e2) { toast(e2.message); return false; }
    }
    toast(e.message); return false;
  }
}

// ---------- навигация ----------
const TITLES = { home: 'Обзор', import: 'Импорт', suppliers: 'Поставщики', consumers: 'Потребители', claims: 'Претензии', templates: 'Бланки', mail: 'Outlook', history: 'История и копии' };
function go(v) {
  $$('.view').forEach((x) => x.classList.add('hidden'));
  $('#view-' + v).classList.remove('hidden');
  $$('.nav[data-view]').forEach((x) => x.classList.toggle('active', x.dataset.view === v));
  $('#page-title').textContent = TITLES[v] || 'UnifiedClaims';
  ({ home: refreshStats, import: renderImport, suppliers: loadSuppliers, consumers: loadConsumers, claims: loadClaims, templates: loadTemplates, mail: loadSends, history: loadHistory }[v] || (() => {}))();
}
$$('[data-view]').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));
$$('[data-goto]').forEach((b) => b.addEventListener('click', () => go(b.dataset.goto)));
$('#quick-import').onclick = () => go('import');
$('#open-folder').onclick = () => run(() => uc.openDataFolder());

async function refreshStats() {
  const d = await run(() => uc.dashboard()); if (!d) return;
  $('#stat-suppliers').textContent = d.suppliers; $('#stat-consumers').textContent = d.consumers;
  $('#stat-debt').textContent = money(d.debtTotal + d.penaltyTotal) + ' ₽'; $('#stat-contracts').textContent = `Договоров: ${d.contracts}`;
  $('#stat-missing').textContent = d.missingEmail;
  const cs = d.claimsByStatus || {};
  $('#claim-stats').innerHTML = d.claims ? Object.keys(STATUS).filter((k) => cs[k]).map((k) => `${statusPill(k)} <b>${cs[k]}</b>`).join(' &nbsp; ') : 'Претензий пока нет. Загрузите реестр и создайте их по должникам.';
}

function field(name, label, { full = false, value = '', type = 'text', placeholder = '', required = false } = {}) {
  return `<div class="field ${full ? 'full' : ''}"><label>${label}</label><input name="${name}" type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}" ${required ? 'required' : ''}></div>`;
}

// ===================== ПОСТАВЩИКИ =====================
let suppliersList = [], selectedSuppliers = new Set();
async function loadSuppliers() {
  const list = await run(() => uc.listSuppliers($('#supplier-search').value)); if (!list) return;
  suppliersList = list;
  selectedSuppliers = new Set([...selectedSuppliers].filter((id) => list.some((s) => s.id === id)));
  $('#supplier-list').innerHTML = list.map((s) => `<article class="supplier-card ${selectedSuppliers.has(s.id) ? 'selected' : ''}">
    <h3><input type="checkbox" data-ssel="${s.id}" ${selectedSuppliers.has(s.id) ? 'checked' : ''} style="margin-right:8px">${esc(s.name)}</h3>
    <div>${s.ao ? `<span class="tag">${esc(s.ao)}</span>` : ''}${(s.districts || '').split(', ').filter(Boolean).map((d) => `<span class="tag">р-н ${esc(d)}</span>`).join('')}</div>
    <div class="supplier-meta">
     <div class="meta"><label>ИНН / КПП</label><b>${esc(s.inn || '—')} / ${esc(s.kpp || '—')}</b></div>
     <div class="meta"><label>Расчётный счёт</label><b>${esc(s.payment_account || '—')}</b></div>
     <div class="meta"><label>Потребителей / договоров</label><b>${s.consumers_count} / ${s.contracts_count}</b></div>
     <div class="meta"><label>Долг + пени</label><b>${money(s.debt_total)} ₽</b></div>
    </div>
    <div class="muted">Подписантов: ${s.signatories_count} · Бланк: ${s.template_name ? esc(s.template_name) : 'по умолчанию'} · Отправка с: ${s.outlook_account ? esc(s.outlook_account) : 'почта Outlook по умолчанию'}${s.legal_address ? '<br>' + esc(s.legal_address) : ''}</div>
    <div class="card-actions"><button class="secondary small" data-edit="${s.id}">Изменить</button><button class="secondary small" data-cons="${s.id}">Потребители</button><button class="danger small" data-del="${s.id}">Удалить</button></div>
  </article>`).join('') || '<div class="panel empty-state">Поставщиков пока нет. Добавьте карточку или загрузите файл — поставщики создадутся из листа «Справочник».</div>';
  $$('[data-ssel]').forEach((b) => (b.onchange = () => { b.checked ? selectedSuppliers.add(Number(b.dataset.ssel)) : selectedSuppliers.delete(Number(b.dataset.ssel)); loadSuppliers(); }));
  const n = selectedSuppliers.size;
  $('#supplier-bulk').innerHTML = list.length ? `<div class="bulkbar"><label style="font-size:12px"><input type="checkbox" id="sup-all" ${n === list.length ? 'checked' : ''}> Выбрать все (${list.length})</label><b>${n ? 'Выбрано: ' + n : ''}</b><span class="grow"></span>${n ? '<button class="danger small" id="sup-del-sel" style="background:#fff;color:#b13a3a">Удалить выбранных</button><button class="secondary small" id="sup-clear">Снять выбор</button>' : ''}</div>` : '';
  $('#sup-all') && ($('#sup-all').onchange = (e) => { list.forEach((s) => (e.target.checked ? selectedSuppliers.add(s.id) : selectedSuppliers.delete(s.id))); loadSuppliers(); });
  if (n) { $('#sup-clear').onclick = () => { selectedSuppliers.clear(); loadSuppliers(); }; $('#sup-del-sel').onclick = () => deleteSuppliersFlow([...selectedSuppliers]); }
  $$('[data-edit]', $('#supplier-list')).forEach((b) => (b.onclick = () => supplierForm(Number(b.dataset.edit))));
  $$('[data-del]', $('#supplier-list')).forEach((b) => (b.onclick = () => deleteSupplierFlow(Number(b.dataset.del), list)));
  $$('[data-cons]', $('#supplier-list')).forEach((b) => (b.onclick = async () => { go('consumers'); await loadConsumers(); $('#supplier-filter').value = b.dataset.cons; loadConsumers(); }));
}
$('#supplier-search').addEventListener('input', debounce(loadSuppliers));
$('#add-supplier').onclick = () => supplierForm();

async function supplierForm(id) {
  const s = id ? await run(() => uc.getSupplier(id)) : { signatories: [], districts: [] };
  if (!s) return;
  modal(id ? 'Поставщик' : 'Новый поставщик', `<form id="supplier-form"><div class="form-grid">
    ${field('name', 'Название *', { full: true, value: s.name, required: true })}
    ${field('ao', 'Округ (АО)', { value: s.ao })}${field('inn', 'ИНН', { value: s.inn })}${field('kpp', 'КПП', { value: s.kpp })}${field('ogrn', 'ОГРН', { value: s.ogrn })}
    ${field('legal_address', 'Юридический адрес', { full: true, value: s.legal_address })}
    ${field('bank_name', 'Банк', { value: s.bank_name })}${field('bik', 'БИК', { value: s.bik })}${field('corr_account', 'Корреспондентский счёт', { value: s.corr_account })}${field('payment_account', 'Расчётный / транзитный счёт', { value: s.payment_account })}
    ${field('email', 'Email', { value: s.email })}${field('phone', 'Телефон', { value: s.phone })}
    ${field('districts', 'Районы (через запятую) — по ним поставщик определяется при импорте', { full: true, value: (s.districts || []).join(', ') })}
    ${field('outlook_account', 'Почта для отправки претензий в Outlook', { full: true, value: s.outlook_account, placeholder: 'claims@company.ru — письма уйдут с этой учётной записи Outlook (пусто — учётная запись по умолчанию)' })}
    <div class="field full"><label>Текст письма в Outlook <button type="button" class="secondary small" id="mail-reset" style="margin-left:8px">Стандартный текст</button></label><textarea name="mail_body" rows="8">${esc(s.mail_body || DEFAULT_MAIL_BODY)}</textarea><div class="hint" style="margin:2px 0 0">Подставляются поля: ${MAIL_FIELDS_HELP.map((f) => '{' + f + '}').join(' ')}. Претензия (PDF) прикладывается автоматически.</div></div>
   </div><div class="modal-actions"><button type="button" class="secondary" id="cancel">Отмена</button><button class="primary">Сохранить</button></div></form>
   ${id ? '<div id="tpl-box"></div><div id="sig-box"></div>' : '<p class="hint">Бланк и подписантов можно добавить после сохранения карточки.</p>'}`, 'wide');
  $('#cancel').onclick = closeModal;
  $('#mail-reset').onclick = () => { $('#supplier-form [name=mail_body]').value = DEFAULT_MAIL_BODY; };
  $('#supplier-form').onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    d.id = id; d.districts = String(d.districts || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (ok(await run(() => uc.saveSupplier(d), 'Поставщик сохранён'))) { closeModal(); loadSuppliers(); refreshStats(); }
  };
  if (id) { renderSupplierTemplate(id); renderSignatories(id); }
}

// Бланк поставщика: загрузить свой, выбрать из загруженных, проверить поля, открыть, сбросить
async function renderSupplierTemplate(supplierId) {
  const box = $('#tpl-box'); if (!box) return;
  const [s, all] = await Promise.all([run(() => uc.getSupplier(supplierId)), run(() => uc.listTemplates())]);
  if (!s || !all) return;
  const own = all.find((t) => t.id === s.template_id);
  const def = all.find((t) => t.is_default);
  box.innerHTML = `<h4>Бланк претензии</h4>${own ? `<div class="tpl-card"><div class="grow"><b>${esc(own.name)}</b> <span class="tag ok">бланк этого поставщика</span>${own.exists ? '' : '<span class="tag err">файл не найден</span>'}</div><button type="button" class="secondary small" id="st-inspect">Проверить поля</button><button type="button" class="secondary small" id="st-open">Открыть в Word</button><button type="button" class="danger small" id="st-reset">Убрать</button></div>` : `<div class="alertbox info">Свой бланк не загружен — используется бланк по умолчанию${def ? ': «' + esc(def.name) + '»' : ' (не задан!)'}.</div>`}<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button type="button" class="primary small" id="st-upload">${own ? 'Заменить бланк…' : '⇧ Загрузить бланк для этого поставщика…'}</button><span class="muted" style="display:inline">.docx или .doc</span><select id="st-pick" style="margin-left:auto"><option value="">Или выбрать из загруженных…</option>${all.filter((t) => t.id !== s.template_id).map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></div>`;
  $('#st-upload', box).onclick = async () => { const r = await run(() => uc.addTemplate({ supplierId })); if (r) { toast('Бланк загружен и привязан к поставщику'); await renderSupplierTemplate(supplierId); loadSuppliers(); showInspect(r.check); } };
  $('#st-pick', box).onchange = async (e) => { if (e.target.value && ok(await run(() => uc.setSupplierTemplate({ supplierId, templateId: Number(e.target.value) }), 'Бланк назначен'))) { renderSupplierTemplate(supplierId); loadSuppliers(); } };
  if (own) {
    $('#st-inspect', box).onclick = async () => { const r = await run(() => uc.inspectTemplate(own.id)); if (r) showInspect(r); };
    $('#st-open', box).onclick = () => run(() => uc.openTemplate(own.id));
    $('#st-reset', box).onclick = async () => { if (await confirmBox({ text: 'Убрать бланк поставщика? Будет использоваться бланк по умолчанию.', ok: 'Убрать', danger: true }) && ok(await run(() => uc.setSupplierTemplate({ supplierId, templateId: null }), 'Бланк убран'))) { renderSupplierTemplate(supplierId); loadSuppliers(); } };
  }
}

async function renderSignatories(supplierId, editing) {
  const list = (await run(() => uc.listSignatories(supplierId))) || [];
  const box = $('#sig-box'); if (!box) return;
  const x = editing !== undefined ? (list.find((y) => y.id === editing) || {}) : null;
  const form = x ? `<form id="sig-form" class="form-grid" style="margin-top:10px">${field('full_name', 'ФИО подписанта *', { value: x.full_name, required: true })}${field('position', 'Должность', { value: x.position })}${field('authority', 'Основание полномочий', { value: x.authority })}${field('signature_text', 'Подпись в документе', { value: x.signature_text })}<div class="field"><label><input type="checkbox" name="is_default" ${x.is_default ? 'checked' : ''}> Подписант по умолчанию</label></div><div class="modal-actions" style="grid-column:1/-1;margin:0"><button type="button" class="secondary small" id="sig-cancel">Отмена</button><button class="primary small">Сохранить подписанта</button></div></form>` : '';
  box.innerHTML = `<h4>Подписанты</h4>${list.map((s) => `<div class="sig-row"><div class="grow"><b>${esc(s.full_name)}</b>${s.is_default ? ' <span class="tag ok">по умолчанию</span>' : ''}<div class="muted">${esc(s.position)}${s.authority ? ' · ' + esc(s.authority) : ''}</div></div><button class="secondary small" data-sedit="${s.id}">Изменить</button><button class="danger small" data-sdel="${s.id}">Удалить</button></div>`).join('') || '<p class="hint">Подписантов нет — поля подписи в бланке останутся пустыми.</p>'}${x ? form : '<button class="secondary small" id="sig-add" style="margin-top:8px">＋ Добавить подписанта</button>'}`;
  $$('[data-sedit]', box).forEach((b) => (b.onclick = () => renderSignatories(supplierId, Number(b.dataset.sedit))));
  $$('[data-sdel]', box).forEach((b) => (b.onclick = async () => { if (await confirmBox({ text: 'Удалить подписанта?', ok: 'Удалить', danger: true })) { await run(() => uc.deleteSignatory(Number(b.dataset.sdel))); renderSignatories(supplierId); } }));
  const add = $('#sig-add', box); if (add) add.onclick = () => renderSignatories(supplierId, 0);
  const f = $('#sig-form', box);
  if (f) {
    $('#sig-cancel', box).onclick = () => renderSignatories(supplierId);
    f.onsubmit = async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(f)); d.id = editing || undefined; d.supplier_id = supplierId; d.is_default = !!d.is_default; if (ok(await run(() => uc.saveSignatory(d), 'Подписант сохранён'))) renderSignatories(supplierId); };
  }
}

async function deleteSuppliersFlow(ids) {
  const usages = await Promise.all(ids.map((id) => run(() => uc.supplierUsage(id))));
  if (usages.some((u) => !u)) return;
  const used = usages.filter((u) => u.contracts).length;
  const contracts = usages.reduce((a, u) => a + u.contracts, 0), claims = usages.reduce((a, u) => a + u.claims, 0);
  const others = suppliersList.filter((s) => !ids.includes(s.id));
  let mode = 'unused', targetId = null;
  if (!used) {
    if (!(await confirmBox({ title: `Удалить поставщиков (${ids.length})?`, text: 'У выбранных нет договоров. Перед удалением создаётся резервная копия базы.', ok: 'Удалить', danger: true }))) return;
  } else {
    const body = `<div style="margin:12px 0;font-size:12px;line-height:1.7"><label><input type="radio" name="mode" value="unused" checked> Удалить только поставщиков без договоров (${ids.length - used}), остальных оставить</label><br><label><input type="radio" name="mode" value="reassign" ${others.length ? '' : 'disabled'}> Перенести договоры (${contracts}) другому поставщику и удалить всех выбранных</label><br><select id="reassign-target" style="margin:4px 0 8px 22px">${others.map((o) => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}</select><br><label><input type="radio" name="mode" value="cascade"> Удалить всех вместе с договорами (${contracts}) и претензиями (${claims})</label></div>`;
    const layer = await ask({ title: `Удалить поставщиков (${ids.length})?`, text: `У ${used} из выбранных есть договоры. Перед удалением создаётся резервная копия базы.`, body, ok: 'Удалить', danger: true });
    if (!layer) return;
    mode = layer.querySelector('input[name=mode]:checked').value; targetId = Number(layer.querySelector('#reassign-target').value) || null; layer.remove();
  }
  let res = null;
  if (await withForce(async (force) => { res = await uc.deleteSuppliers({ ids, mode, targetId, force }); })) {
    toast(`Удалено поставщиков: ${res.deleted}${res.skipped ? '; оставлено (есть договоры): ' + res.skipped : ''}`);
    selectedSuppliers.clear(); loadSuppliers(); refreshStats();
  }
}

async function deleteSupplierFlow(id, all) {
  const s = all.find((x) => x.id === id);
  const u = await run(() => uc.supplierUsage(id)); if (!u) return;
  if (!u.contracts) {
    if (!(await confirmBox({ title: 'Удалить поставщика?', text: `«${esc(s.name)}» будет удалён.`, ok: 'Удалить', danger: true }))) return;
    if (ok(await run(() => uc.deleteSupplier({ id }), 'Поставщик удалён'))) { loadSuppliers(); refreshStats(); }
    return;
  }
  const others = all.filter((x) => x.id !== id);
  const body = `<div style="margin:12px 0;font-size:12px;line-height:1.6"><label><input type="radio" name="mode" value="reassign" ${others.length ? 'checked' : 'disabled'}> Перенести договоры другому поставщику</label><br><select id="reassign-target" style="margin:4px 0 10px 22px">${others.map((o) => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}</select><br><label><input type="radio" name="mode" value="cascade" ${others.length ? '' : 'checked'}> Удалить вместе с договорами (${u.contracts}) и претензиями (${u.claims})</label></div>`;
  const layer = await ask({ title: `Удалить «${s.name}»?`, text: `У поставщика ${u.consumers} потребителей и ${u.contracts} договоров. Перед удалением создаётся резервная копия.`, body, ok: 'Удалить', danger: true });
  if (!layer) return;
  const mode = layer.querySelector('input[name=mode]:checked').value, targetId = Number(layer.querySelector('#reassign-target').value) || null;
  layer.remove();
  if (await withForce((force) => uc.deleteSupplier({ id, mode, targetId, force }))) { toast('Поставщик удалён'); loadSuppliers(); refreshStats(); }
}

// ===================== ПОТРЕБИТЕЛИ =====================
let consumers = [], selectedConsumers = new Set();
async function loadConsumers() {
  const sups = (await run(() => uc.listSuppliers())) || [];
  const cur = $('#supplier-filter').value;
  $('#supplier-filter').innerHTML = '<option value="">Все поставщики</option>' + sups.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  $('#supplier-filter').value = cur;
  const opts = { search: $('#consumer-search').value, email: $('#email-filter').value, withDebt: $('#debt-filter').value === 'debt', supplierId: Number($('#supplier-filter').value) || undefined };
  consumers = (await run(() => uc.listConsumers(opts))) || [];
  selectedConsumers = new Set([...selectedConsumers].filter((id) => consumers.some((c) => c.id === id)));
  renderConsumers();
}
// Таймер 30 дней: отсчёт идёт от даты последней отправки претензии потребителю
const CLAIM_DAYS = 30;
function sentTimer(sentAt) {
  if (!sentAt) return '<span class="muted">—</span>';
  const d = new Date(String(sentAt).replace(' ', 'T') + 'Z');
  if (isNaN(d)) return '<span class="muted">—</span>';
  const days = Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
  const left = CLAIM_DAYS - days;
  const cls = left <= 0 ? 'err' : left <= 7 ? 'warn' : 'ok';
  const pct = Math.min(100, Math.round((days / CLAIM_DAYS) * 100));
  return `<div class="timer ${cls}"><b>${days} из ${CLAIM_DAYS}</b><small>${left > 0 ? 'осталось ' + left + ' дн.' : 'срок истёк'}</small><div class="timer-bar"><i style="width:${pct}%"></i></div></div><small>отправлено ${esc(fmtDate(sentAt))}</small>`;
}
function renderConsumers() {
  $('#consumer-rows').innerHTML = consumers.map((c) => `<tr class="${selectedConsumers.has(c.id) ? 'selected' : ''}"><td><input type="checkbox" data-sel="${c.id}" ${selectedConsumers.has(c.id) ? 'checked' : ''}></td>
    <td><b>${esc(c.full_name)}</b>${c.inn ? `<small>ИНН ${esc(c.inn)}</small>` : ''}</td>
    <td>${c.email ? esc(c.email) : '<span class="tag warn">Нет Email</span>'}</td><td>${esc((c.suppliers || '—').split(',').join(', '))}</td><td>${c.contracts_count}</td>
    <td class="num">${c.debt + c.penalty > 0 ? money(c.debt + c.penalty) + ' ₽' : '—'}${c.penalty > 0 ? `<small>в т. ч. пени ${money(c.penalty)}</small>` : ''}</td>
    <td>${sentTimer(c.last_sent_at)}</td>
    <td><div class="row-actions"><button class="secondary small" data-edit="${c.id}">Открыть</button><button class="danger small" data-del="${c.id}">Удалить</button></div></td></tr>`).join('') || '<tr><td colspan="8" class="empty-state">Нет записей по выбранным условиям</td></tr>';
  $('#consumer-count').textContent = consumers.length ? `Показано: ${consumers.length}` : '';
  $('#consumer-all').checked = consumers.length > 0 && consumers.every((c) => selectedConsumers.has(c.id));
  $$('[data-sel]').forEach((b) => (b.onchange = () => { b.checked ? selectedConsumers.add(Number(b.dataset.sel)) : selectedConsumers.delete(Number(b.dataset.sel)); renderConsumers(); }));
  $$('#consumer-rows [data-edit]').forEach((b) => (b.onclick = () => consumerForm(consumers.find((x) => x.id === Number(b.dataset.edit)))));
  $$('#consumer-rows [data-del]').forEach((b) => (b.onclick = () => deleteConsumersFlow([Number(b.dataset.del)])));
  const n = selectedConsumers.size;
  $('#consumer-bulk').innerHTML = n ? `<div class="bulkbar"><b>Выбрано: ${n}</b><span class="grow"></span>${n > 1 ? '<button class="secondary small" id="bulk-merge">Объединить дубли</button>' : ''}<button class="secondary small" id="bulk-claim">Создать претензии</button><button class="danger small" id="bulk-del" style="background:#fff;color:#b13a3a">Удалить</button><button class="secondary small" id="bulk-clear">Снять выбор</button></div>` : '';
  if (n) {
    $('#bulk-clear').onclick = () => { selectedConsumers.clear(); renderConsumers(); };
    $('#bulk-del').onclick = () => deleteConsumersFlow([...selectedConsumers]);
    const m = $('#bulk-merge'); if (m) m.onclick = () => mergeFlow([...selectedConsumers]);
    $('#bulk-claim').onclick = async () => {
      const all = (await run(() => uc.listAllContracts())) || [];
      const r = await run(() => uc.createClaimsBulk(all.filter((c) => selectedConsumers.has(c.consumer_id)).map((c) => c.id)));
      if (r) { toast(`Создано претензий: ${r.created.length}; пропущено: ${r.skipped.length}`); go('claims'); }
    };
  }
}
$('#consumer-all').onchange = (e) => { consumers.forEach((c) => (e.target.checked ? selectedConsumers.add(c.id) : selectedConsumers.delete(c.id))); renderConsumers(); };
$('#consumer-search').addEventListener('input', debounce(loadConsumers));
['#email-filter', '#supplier-filter', '#debt-filter'].forEach((s) => ($(s).onchange = loadConsumers));
$('#add-consumer').onclick = () => consumerForm();
$('#export-debts').onclick = () => run(async () => { if (await uc.exportExcel('debts')) toast('Файл сохранён'); });

async function deleteConsumersFlow(ids) {
  const names = ids.map((id) => (consumers.find((c) => c.id === id) || {}).full_name).filter(Boolean);
  const yes = await confirmBox({ title: ids.length > 1 ? `Удалить потребителей (${ids.length})?` : 'Удалить потребителя?', text: `${ids.length > 1 ? 'Будут удалены выбранные карточки' : '«' + esc(names[0] || '') + '»'} вместе с договорами и претензиями. Перед удалением создаётся резервная копия базы.`, ok: 'Удалить', danger: true });
  if (!yes) return;
  if (await withForce((force) => uc.deleteConsumers({ ids, force }))) { ids.forEach((i) => selectedConsumers.delete(i)); toast('Удалено'); closeModal(); loadConsumers(); refreshStats(); }
}

async function mergeFlow(ids) {
  const items = consumers.filter((c) => ids.includes(c.id));
  const body = `<div style="margin:10px 0;font-size:12px">Какую карточку оставить (в неё перенесутся договоры, пустые Email и телефон заполнятся):${items.map((c, i) => `<label style="display:block;margin:6px 0"><input type="radio" name="keep" value="${c.id}" ${i === 0 ? 'checked' : ''}> ${esc(c.full_name)} <span class="muted" style="display:inline">· договоров ${c.contracts_count}</span></label>`).join('')}</div>`;
  const layer = await ask({ title: 'Объединить карточки', text: 'Выбранные карточки будут объединены в одну.', body, ok: 'Объединить' });
  if (!layer) return;
  const keepId = Number(layer.querySelector('input[name=keep]:checked').value); layer.remove();
  if (ok(await run(() => uc.mergeConsumers({ keepId, dropIds: ids.filter((i) => i !== keepId) }), 'Карточки объединены'))) { selectedConsumers.clear(); loadConsumers(); refreshStats(); }
}

function consumerForm(c = {}) {
  modal(c.id ? 'Карточка потребителя' : 'Новый потребитель', `<form id="consumer-form"><div class="form-grid">
    ${field('full_name', 'ФИО / Наименование *', { full: true, value: c.full_name, required: true })}${field('email', 'Email (несколько — через « ; »)', { value: c.email })}${field('phone', 'Телефон', { value: c.phone })}${field('inn', 'ИНН', { value: c.inn })}${field('notes', 'Примечание', { value: c.notes })}</div>
    <div class="modal-actions">${c.id ? '<button type="button" class="danger" id="del-consumer" style="margin-right:auto">Удалить</button>' : ''}<button type="button" class="secondary" id="cancel">Отмена</button><button class="primary">Сохранить</button></div></form>${c.id ? '<div id="contracts-box"></div>' : ''}`, 'wide');
  $('#cancel').onclick = closeModal;
  $('#consumer-form').onsubmit = async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); d.id = c.id; if (ok(await run(() => uc.saveConsumer(d), 'Карточка сохранена'))) { closeModal(); loadConsumers(); refreshStats(); } };
  if (c.id) { $('#del-consumer').onclick = () => deleteConsumersFlow([c.id]); renderContracts(c.id); }
}

function serviceLinesTable(lines, x) {
  if (!lines.length) return x.debt + x.penalty > 0 ? '<div class="hint" style="margin:4px 0 12px">Детализации по услугам нет: при загрузке реестра не были выбраны столбцы «Услуга» и «Период».</div>' : '';
  const sd = lines.reduce((a, l) => a + l.debt, 0), sp = lines.reduce((a, l) => a + l.penalty, 0);
  return `<div class="scroll-x"><table><thead><tr><th>Услуга (NAME_USL)</th><th>Период образования задолженности (PERIODS)</th><th class="num">Сумма долга</th><th class="num">Сумма пеней</th></tr></thead><tbody>${lines.map((l) => `<tr><td>${esc(l.service_name) || '—'}</td><td>${esc(l.period) || '—'}</td><td class="num">${money(l.debt)}</td><td class="num">${money(l.penalty)}</td></tr>`).join('')}<tr class="total"><td colspan="2">Итого по договору</td><td class="num">${money(sd)}</td><td class="num">${money(sp)}</td></tr></tbody></table></div>`;
}

async function renderContracts(consumerId) {
  const rows = (await run(() => uc.listContracts(consumerId))) || [];
  const box = $('#contracts-box'); if (!box) return;
  const lines = await Promise.all(rows.map(async (x) => (await run(() => uc.contractLines(x.id))) || []));
  box.innerHTML = `<h4>Договоры и КП</h4>${rows.map((x, i) => `<div class="contract-block"><div class="sig-row"><div class="grow"><b>${esc(x.supplier_name)}</b><div class="muted">Договор ${esc(x.contract_number || '—')} · КП ${esc(x.kp_number || '—')}${x.external_id ? ' · ID ' + esc(x.external_id) : ''}<br>${esc(x.premises_address || '')}</div></div><div class="num">${x.debt + x.penalty > 0 ? `<b>${money(x.debt + x.penalty)} ₽</b><small>долг ${money(x.debt)} · пени ${money(x.penalty)}</small>` : '<span class="muted">нет долга</span>'}</div><button class="secondary small" data-cedit="${x.id}">Изменить</button><button class="danger small" data-cdel="${x.id}">Удалить</button></div>${serviceLinesTable(lines[i], x)}</div>`).join('') || '<p class="hint">Договоров пока нет.</p>'}<button class="secondary small" id="add-contract" style="margin-top:8px">＋ Добавить договор / КП</button>`;
  $('#add-contract', box).onclick = () => contractForm(consumerId);
  $$('[data-cedit]', box).forEach((b) => (b.onclick = () => contractForm(consumerId, rows.find((r) => r.id === Number(b.dataset.cedit)))));
  $$('[data-cdel]', box).forEach((b) => (b.onclick = async () => {
    if (!(await confirmBox({ text: 'Удалить договор вместе с долгом и претензиями?', ok: 'Удалить', danger: true }))) return;
    if (await withForce((force) => uc.deleteContract({ id: Number(b.dataset.cdel), force }))) { renderContracts(consumerId); loadConsumers(); refreshStats(); }
  }));
}

async function contractForm(consumerId, c = {}) {
  const sups = (await run(() => uc.listSuppliers())) || [];
  if (!sups.length) return toast('Сначала добавьте поставщика');
  const layer = layerOpen(`<div class="modal-head"><h3>${c.id ? 'Договор' : 'Новый договор'}</h3></div><form id="contract-form"><div class="form-grid"><div class="field full"><label>Поставщик *</label><select name="supplier_id">${sups.map((s) => `<option value="${s.id}" ${c.supplier_id === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>${field('contract_number', 'Номер договора', { value: c.contract_number })}${field('kp_number', 'КП (код плательщика)', { value: c.kp_number })}${field('premises_address', 'Адрес помещения', { full: true, value: c.premises_address })}${field('external_id', 'ID договора', { value: c.external_id })}</div><div class="modal-actions"><button type="button" class="secondary" id="cancel2">Отмена</button><button class="primary">Сохранить</button></div></form>`, 560);
  $('#cancel2', layer).onclick = () => layer.remove();
  $('#contract-form', layer).onsubmit = async (e) => {
    e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); d.id = c.id; d.consumer_id = consumerId; d.supplier_id = Number(d.supplier_id);
    if (ok(await run(() => uc.saveContract(d), 'Договор сохранён'))) { layer.remove(); renderContracts(consumerId); loadConsumers(); refreshStats(); }
  };
}

// ===================== ИМПОРТ =====================
const imp = { step: 1, file: null, sheets: [], suppliers: [], analysis: null, options: {}, plan: null, error: '', loading: false, tab: 'contracts', ack: false, result: null };
const REG_FIELDS = [['consumer', 'Потребитель (название организации / ФИО)', true], ['contract', 'Номер договора'], ['kp', 'КП (код плательщика)'], ['address', 'Адрес помещения'], ['supplier', 'Поставщик (если есть в реестре)'], ['district', 'Район'], ['email', 'Email'], ['external_id', 'ID договора'], ['service', 'Услуга'], ['period', 'Период'], ['debt', 'Сумма долга'], ['penalty', 'Пени'], ['status', 'Открыт/Закрыт']];
const colOpts = (headers, sel) => '<option value="-1">— не использовать —</option>' + headers.map((h, i) => `<option value="${i}" ${sel !== undefined && Number(sel) === i ? 'selected' : ''}>${letters(i)} · ${esc(h || '(без названия)')}</option>`).join('');

function importSteps() {
  const steps = ['Файл', 'Столбцы и поставщики', 'Предпросмотр и запись', 'Готово'];
  const cur = imp.step === 1 ? 1 : imp.step === 4 ? 4 : 2;
  return `<div class="toolbar"><div><h2>Импорт данных</h2><p>Excel любого формата (.xlsx, .xls, .xlsm, .xlsb, .ods) и CSV. Данные записываются только после вашего подтверждения</p></div></div><div class="steps">${steps.map((s, i) => `<div class="step ${cur === i + 1 || (cur === 2 && i === 2) ? 'on' : cur > i + 1 ? 'done' : ''}"><b>${cur > i + 1 ? '✓' : i + 1}</b>${s}</div>`).join('')}</div>`;
}

function renderImport() {
  const root = $('#import-root');
  const head = importSteps();
  if (imp.step === 1) {
    root.innerHTML = head + `<div class="import-card"><div class="upload-symbol">⇧</div><h3>Выберите файл с реестром</h3><p>Программа сама найдёт лист с реестром и лист «Справочник» (район → поставщик), распознает столбцы и покажет, что будет создано.</p><button class="primary" id="choose-file">Выбрать файл</button>${imp.error ? `<div class="alertbox error" style="text-align:left">${esc(imp.error)}</div>` : ''}</div>`;
    $('#choose-file').onclick = importPick; return;
  }
  if (imp.step === 4) {
    const r = imp.result;
    root.innerHTML = head + `<div class="panel"><div class="alertbox ok"><b>Импорт завершён.</b> Файл «${esc(imp.file)}».</div><div class="kpis"><div class="kpi"><b>${r.suppliersNew}</b><span>новых поставщиков</span></div><div class="kpi"><b>${r.consumersNew}</b><span>новых потребителей</span></div><div class="kpi"><b>${r.contractsNew}</b><span>новых договоров</span></div><div class="kpi"><b>${r.contractsUpdated}</b><span>договоров обновлено</span></div><div class="kpi"><b>${r.skipped}</b><span>строк пропущено</span></div>${r.zeroedConsumers ? `<div class="kpi"><b>${r.zeroedConsumers}</b><span>потребителей с обнулённым долгом (договоров: ${r.zeroedContracts})</span></div>` : ''}</div>
      <div class="modal-actions" style="justify-content:flex-start"><button class="primary" id="to-claims">Создать претензии →</button><button class="secondary" id="to-cons">Потребители</button><button class="secondary" id="to-sup">Поставщики</button><button class="secondary" id="again">Загрузить ещё файл</button></div><p class="hint">Ошибочную загрузку можно отменить в разделе «История и копии».</p></div>`;
    $('#to-claims').onclick = () => go('claims'); $('#to-cons').onclick = () => go('consumers'); $('#to-sup').onclick = () => go('suppliers');
    $('#again').onclick = () => { Object.assign(imp, { step: 1, plan: null, options: {}, error: '' }); renderImport(); };
    return;
  }
  const p = imp.plan;
  const regName = imp.options.registrySheet || (p && p.registrySheet) || (imp.analysis && imp.analysis.registrySheet) || imp.sheets[0].name;
  const regSheet = imp.sheets.find((s) => s.name === regName) || imp.sheets[0];
  const refName = imp.options.referenceSheet === null ? '' : (imp.options.referenceSheet || (p && p.referenceSheet) || (imp.analysis && imp.analysis.referenceSheet) || '');
  const refSheet = imp.sheets.find((s) => s.name === refName);
  const curMap = imp.options.mapping || (p && p.mapping) || regSheet.registryMapping || {};
  const refMap = imp.options.refMapping || (p && p.refInfo && p.refInfo.mapping) || (refSheet && refSheet.referenceMapping) || {};
  const unresolved = p ? p.unresolvedDistricts : [];
  const noSupplierSource = !refSheet && curMap.supplier === undefined;
  const sheetTabs = `<div class="sheet-tabs">${imp.sheets.map((s) => `<button data-sheet="${esc(s.name)}" class="${s.name === regSheet.name ? 'on' : ''}">${esc(s.name)} <span style="opacity:.7">· ${s.role === 'registry' ? 'реестр' : s.role === 'reference' ? 'справочник' : 'не распознан'} · ${s.rowCount} стр.</span></button>`).join('')}</div>`;

  const mapPanel = `<div class="panel"><h3>Лист реестра и столбцы</h3>${sheetTabs}
    <div class="map-grid">${REG_FIELDS.map(([k, label, req]) => `<label>${label}${req ? ' <i>*</i>' : ''}</label><select data-map="${k}">${colOpts(regSheet.registryHeaders, curMap[k])}</select>`).join('')}</div>
    <h4>Образец данных</h4><div class="scroll-x"><table><thead><tr>${regSheet.registryHeaders.map((h, i) => `<th>${letters(i)} · ${esc(h)}</th>`).join('')}</tr></thead><tbody>${regSheet.sample.map((r) => `<tr>${regSheet.registryHeaders.map((_, i) => `<td>${esc(r[i] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`;

  const supplierPanel = `<div class="panel" style="margin-top:14px"><h3>Поставщики</h3>
    <div class="map-grid"><label>Лист «Справочник» (район → поставщик)</label><select id="ref-sheet"><option value="">— нет —</option>${imp.sheets.map((s) => `<option value="${esc(s.name)}" ${s.name === refName ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
    ${refSheet ? `<label>Столбец «Район»</label><select data-ref="district">${colOpts(refSheet.referenceHeaders, refMap.district)}</select><label>Столбец «Поставщик» (NAME_GBU)</label><select data-ref="supplier">${colOpts(refSheet.referenceHeaders, refMap.supplier)}</select><label>Столбец «Округ (АО)»</label><select data-ref="ao">${colOpts(refSheet.referenceHeaders, refMap.ao)}</select>` : ''}</div>
    ${p && p.refInfo ? `<div class="alertbox info">Справочник: найдено поставщиков — ${p.refInfo.rows}.</div>` : ''}
    ${noSupplierSource ? '<div class="alertbox warn">В файле нет листа «Справочник» и столбца поставщика. Укажите поставщика вручную — по районам ниже или одним для всех строк.</div>' : ''}
    ${unresolved.length ? `<h4>Поставщик не определён для районов</h4><div class="map-grid">${unresolved.map((u) => `<label>${esc(u.district)} <span class="muted" style="display:inline">· строк: ${u.rows}</span></label><input class="dist-sup" data-district="${esc(u.district === '(район не указан)' ? '' : u.district)}" list="sup-list" value="${esc((imp.options.districtSupplier || {})[u.district] || '')}" placeholder="Название поставщика (из списка или новое)">`).join('')}</div>` : ''}
    <datalist id="sup-list">${imp.suppliers.map((s) => `<option value="${esc(s.name)}">`).join('')}</datalist>
    ${noSupplierSource || unresolved.length ? `<div class="map-grid" style="margin-top:10px"><label>Один поставщик для всех строк</label><input id="default-supplier" list="sup-list" value="${esc(imp.options.defaultSupplier || '')}" placeholder="Например: ГБУ «Жилищник района …»"></div>` : ''}
    <div class="modal-actions" style="justify-content:flex-start"><button class="secondary small" id="recalc">Обновить предпросмотр</button></div></div>`;

  let preview = '';
  if (imp.loading) preview = '<div class="panel" style="margin-top:14px"><p class="hint">Строю предпросмотр…</p></div>';
  else if (imp.error) preview = `<div class="alertbox error" style="margin-top:14px">${esc(imp.error)}</div>`;
  else if (p) {
    const hasErr = p.warnings.some((w) => w.level === 'error');
    const tabs = [['contracts', `Договоры (${p.rowsTotal})`], ['consumers', `Потребители (${p.stats.consumers})`], ['suppliers', `Поставщики (${p.stats.suppliers})`], ['skipped', `Пропущено (${p.skippedTotal})`]];
    const tbl = (h, rows) => `<div class="scroll-x"><table><thead><tr>${h}</tr></thead><tbody>${rows}</tbody></table></div>`;
    const body = imp.tab === 'contracts' ? tbl('<th></th><th>Потребитель</th><th>Поставщик</th><th>Договор / КП</th><th>Адрес</th><th class="num">Долг</th><th class="num">Пени</th>', p.rows.map((r) => `<tr><td>${r.state === 'new' ? '<span class="tag new">новый</span>' : '<span class="tag">обновится</span>'}</td><td>${esc(r.consumer)}${r.consumer_new ? ' <span class="tag new">нов.</span>' : ''}</td><td>${esc(r.supplier)}</td><td>${esc(r.contract_number)} / ${esc(r.kp_number)}</td><td>${esc(r.address)}</td><td class="num">${money(r.debt)}</td><td class="num">${money(r.penalty)}</td></tr>`).join('')) + (p.rowsTotal > p.rows.length ? `<p class="hint">Показаны первые ${p.rows.length} из ${p.rowsTotal}.</p>` : '')
      : imp.tab === 'consumers' ? tbl('<th>Наименование</th><th>Email</th>', p.consumersPreview.map((c) => `<tr><td>${esc(c.name)}</td><td>${c.email ? esc(c.email) : '<span class="muted">—</span>'}</td></tr>`).join(''))
        : imp.tab === 'suppliers' ? tbl('<th>Поставщик</th><th>Районы</th><th>Источник</th><th></th>', p.diff.supplierNames.map((s) => `<tr><td><b>${esc(s.name)}</b></td><td>${esc((s.districts || []).join(', '))}</td><td>${{ reference: 'справочник', column: 'столбец реестра', manual: 'указан вручную' }[s.source] || ''}</td><td>${s.isNew ? '<span class="tag new">новый</span>' : '<span class="tag">уже есть</span>'}</td></tr>`).join(''))
          : tbl('<th>Строка</th><th>Причина</th>', p.skipped.map((s) => `<tr><td>${s.row}</td><td>${esc(s.reason)}</td></tr>`).join('') || '<tr><td colspan="2">Все строки распознаны</td></tr>');
    const blocked = p.stats.contracts === 0 || (hasErr && !imp.ack);
    preview = `<div class="panel" style="margin-top:14px"><h3>Предпросмотр: что будет записано</h3>
      <div class="kpis"><div class="kpi"><b>${p.diff.suppliersNew}</b><span>новых поставщиков (${p.diff.suppliersExisting} уже есть)</span></div><div class="kpi"><b>${p.diff.consumersNew}</b><span>новых потребителей (${p.diff.consumersExisting} уже есть)</span></div><div class="kpi"><b>${p.diff.contractsNew}</b><span>новых договоров (${p.diff.contractsExisting} обновятся)</span></div><div class="kpi"><b>${money(p.stats.debtTotal)}</b><span>долг, ₽</span></div><div class="kpi"><b>${money(p.stats.penaltyTotal)}</b><span>пени, ₽</span></div><div class="kpi"><b>${p.stats.consumersWithoutEmail}</b><span>потребителей без Email</span></div></div>
      ${p.diff.zeroed && p.diff.zeroed.contracts ? `<div class="alertbox warn"><b>Долг будет обнулён.</b> В новом реестре нет потребителей: ${p.diff.zeroed.consumers} (договоров: ${p.diff.zeroed.contracts}). Их долг и пени станут 0 — считается, что задолженность закрыта. Перед загрузкой автоматически создаётся резервная копия базы.</div>` : ''}
      ${p.warnings.map((w) => `<div class="alertbox ${w.level === 'error' ? 'error' : w.level === 'warn' ? 'warn' : 'info'}">${esc(w.text)}</div>`).join('')}
      <div class="sheet-tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${imp.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>${body}
      <div class="modal-actions" style="align-items:center">${hasErr ? `<label style="font-size:12px;margin-right:auto"><input type="checkbox" id="ack" ${imp.ack ? 'checked' : ''}> Понимаю замечания, импортировать распознанные строки</label>` : '<span style="margin-right:auto"></span>'}<button class="secondary" id="imp-back">← Другой файл</button><button class="primary" id="imp-commit" ${blocked ? 'disabled style="opacity:.5"' : ''}>Импортировать ${p.stats.contracts} договоров</button></div></div>`;
  }
  root.innerHTML = head + `<div class="alertbox info" style="margin-top:0">Файл: <b>${esc(imp.file)}</b> · листов: ${imp.sheets.length}</div>` + mapPanel + supplierPanel + preview;
  bindImport();
}

function collectImportOptions() {
  const o = { ...imp.options };
  const mapping = {}; $$('[data-map]').forEach((s) => (mapping[s.dataset.map] = Number(s.value))); if (Object.keys(mapping).length) o.mapping = mapping;
  const ref = {}; $$('[data-ref]').forEach((s) => (ref[s.dataset.ref] = Number(s.value))); if (Object.keys(ref).length) o.refMapping = ref;
  const rs = $('#ref-sheet'); if (rs) o.referenceSheet = rs.value || null;
  const ds = {}; $$('.dist-sup').forEach((i) => { if (i.value.trim()) ds[i.dataset.district] = i.value.trim(); }); o.districtSupplier = { ...(o.districtSupplier || {}), ...ds };
  const def = $('#default-supplier'); if (def) o.defaultSupplier = def.value.trim();
  return o;
}
async function importRecalc() {
  imp.options = collectImportOptions(); imp.loading = true; imp.error = ''; imp.ack = false; renderImport();
  try { imp.plan = await uc.importPlan(imp.options); } catch (e) { imp.plan = null; imp.error = e.message; }
  imp.loading = false; renderImport();
}
function bindImport() {
  $$('[data-sheet]').forEach((b) => (b.onclick = () => { imp.options = { registrySheet: b.dataset.sheet, referenceSheet: imp.options.referenceSheet, districtSupplier: imp.options.districtSupplier, defaultSupplier: imp.options.defaultSupplier }; imp.plan = null; imp.loading = true; importRecalcFresh(); }));
  $$('[data-map],[data-ref],#ref-sheet').forEach((s) => (s.onchange = () => importRecalc()));
  $$('.dist-sup,#default-supplier').forEach((i) => (i.onchange = () => importRecalc()));
  const r = $('#recalc'); if (r) r.onclick = () => importRecalc();
  $$('[data-tab]').forEach((b) => (b.onclick = () => { imp.tab = b.dataset.tab; renderImport(); }));
  const ack = $('#ack'); if (ack) ack.onchange = () => { imp.ack = ack.checked; renderImport(); };
  const back = $('#imp-back'); if (back) back.onclick = () => { Object.assign(imp, { step: 1, plan: null, options: {}, error: '' }); renderImport(); };
  const commit = $('#imp-commit');
  if (commit) commit.onclick = async () => {
    if (commit.disabled) return;
    imp.options = collectImportOptions();
    commit.disabled = true; commit.textContent = 'Записываю…';
    try { imp.result = await uc.importCommit(imp.options); imp.step = 4; refreshStats(); } catch (e) { toast(e.message); }
    renderImport();
  };
}
// смена листа реестра: столбцы берутся заново с выбранного листа (без старых переопределений)
async function importRecalcFresh() {
  renderImport();
  try { imp.plan = await uc.importPlan(imp.options); imp.error = ''; } catch (e) { imp.plan = null; imp.error = e.message; }
  imp.loading = false; renderImport();
}
async function importPick() {
  const r = await run(() => uc.importPick());
  if (r === undefined) { imp.error = ''; return; }
  if (!r) return;
  Object.assign(imp, { step: 2, file: r.fileName, sheets: r.sheets, analysis: r.analysis, suppliers: r.suppliers, options: {}, plan: null, error: '', tab: 'contracts', ack: false, loading: true });
  renderImport();
  try { imp.plan = await uc.importPlan({}); } catch (e) { imp.error = e.message; }
  imp.loading = false; renderImport();
}

// ===================== ПРЕТЕНЗИИ =====================
let claimRows = [], selectedClaims = new Set();
async function loadClaims() {
  claimRows = (await run(() => uc.listClaims({ search: $('#claim-search').value, status: $('#claim-status').value || undefined }))) || [];
  selectedClaims = new Set([...selectedClaims].filter((id) => claimRows.some((c) => c.id === id)));
  renderClaims();
}
// Почему кнопка «Отправить» недоступна (пусто — можно отправлять)
function sendBlockReason(c) {
  if (c.status === 'sent') return 'Уже отправлена';
  if (c.status !== 'approved') return 'Сначала откройте «Просмотр» и подтвердите претензию';
  if (!c.docs_ready) return 'Дождитесь формирования Word/PDF';
  if (!c.consumer_email) return 'У потребителя нет Email';
  return '';
}
function renderClaims() {
  $('#claim-rows').innerHTML = claimRows.map((c) => {
    const reason = sendBlockReason(c);
    const sendCell = c.status === 'sent'
      ? `<button class="small sent-btn" disabled title="${esc(c.sent_at ? 'Отправлено ' + fmtDate(c.sent_at) : 'Отправлено')}">✓ Отправлено</button>`
      : `<button class="primary small" data-send="${c.id}" ${reason ? `disabled style="opacity:.4" title="${esc(reason)}"` : ''}>Отправить</button>`;
    const genBtn = `<button class="secondary small ${c.docs_ready ? 'is-green' : ''}" data-gen="${c.id}" title="${c.docs_ready ? 'Word и PDF сформированы. Нажмите, чтобы сформировать заново' : 'Создать Word и PDF'}">${c.docs_ready ? '✓ ' : ''}Word/PDF</button>`;
    return `<tr class="${selectedClaims.has(c.id) ? 'selected' : ''}"><td><input type="checkbox" data-csel="${c.id}" ${selectedClaims.has(c.id) ? 'checked' : ''}></td><td>${esc(c.claim_ref || c.id)}</td>
    <td><b>${esc(c.consumer_name)}</b>${c.consumer_email ? `<small>${esc(c.consumer_email)}</small>` : '<span class="tag warn">Нет Email</span>'}</td><td>${esc(c.supplier_name)}</td>
    <td>${esc(c.contract_number || '—')} / ${esc(c.kp_number || '—')}<small>${esc(c.premises_address || '')}</small></td><td class="num">${money(c.total)} ₽<small>долг ${money(c.debt)} · пени ${money(c.penalty)}</small></td><td>${statusPill(c.status)}</td>
    <td><div class="row-actions"><button class="primary small" data-view-claim="${c.id}">Просмотр</button>${genBtn}${c.status !== 'sent' ? `<button class="secondary small" data-cedit="${c.id}">Править</button>` : ''}${sendCell}</div></td></tr>`;
  }).join('') || '<tr><td colspan="8" class="empty-state">Претензий нет. Нажмите «Создать по должникам».</td></tr>';
  $('#claim-all').checked = claimRows.length > 0 && claimRows.every((c) => selectedClaims.has(c.id));
  $$('[data-csel]').forEach((b) => (b.onchange = () => { b.checked ? selectedClaims.add(Number(b.dataset.csel)) : selectedClaims.delete(Number(b.dataset.csel)); renderClaims(); }));
  $$('[data-view-claim]').forEach((b) => (b.onclick = () => claimPreview(Number(b.dataset.viewClaim))));
  $$('#claim-rows [data-gen]').forEach((b) => (b.onclick = () => queueGenerate([Number(b.dataset.gen)])));
  $$('#claim-rows [data-cedit]').forEach((b) => (b.onclick = () => claimEditForm(claimRows.find((x) => x.id === Number(b.dataset.cedit)))));
  $$('#claim-rows [data-send]').forEach((b) => (b.onclick = () => sendClaims([Number(b.dataset.send)])));
  const n = selectedClaims.size;
  const approvableN = claimRows.filter((c) => selectedClaims.has(c.id) && ['draft', 'generated', 'previewed'].includes(c.status)).length;
  const readyN = claimRows.filter((c) => selectedClaims.has(c.id) && !sendBlockReason(c)).length;
  $('#claim-bulk').innerHTML = n ? `<div class="bulkbar"><b>Выбрано: ${n}</b><span class="muted" style="display:inline;color:#c9d3e8;margin:0">готово к отправке: ${readyN}</span><span class="grow"></span><button class="primary small" id="cb-approve" ${approvableN ? '' : 'disabled style="opacity:.5"'} title="Подтверждает выбранные претензии и запускает формирование Word/PDF">✓ Всё верно — подтвердить к отправке (${approvableN})</button><button class="secondary small" id="cb-gen">Создать Word/PDF</button><button class="secondary small" id="cb-send" ${readyN ? '' : 'disabled style="opacity:.5"'}>✉ Отправить выбранные (${readyN})</button><button class="danger small" id="cb-del" style="background:#fff;color:#b13a3a">Удалить</button><button class="secondary small" id="cb-clear">Снять выбор</button></div>` : '';
  if (n) {
    $('#cb-clear').onclick = () => { selectedClaims.clear(); renderClaims(); };
    $('#cb-gen').onclick = () => queueGenerate(claimRows.filter((c) => selectedClaims.has(c.id) && c.status !== 'sent').map((c) => c.id));
    $('#cb-send').onclick = () => sendClaims([...selectedClaims]);
    $('#cb-approve').onclick = async () => {
      const ids = claimRows.filter((c) => selectedClaims.has(c.id) && ['draft', 'generated', 'previewed'].includes(c.status)).map((c) => c.id);
      if (!ids.length) return toast('Нет претензий, которые можно подтвердить');
      if (!(await confirmBox({ title: `Подтвердить претензии (${ids.length})?`, text: 'Вы подтверждаете, что в выбранных претензиях всё верно. Отдельный просмотр каждой претензии не требуется. После подтверждения автоматически сформируются Word/PDF, затем станет доступна отправка.', ok: 'Всё верно — подтвердить' }))) return;
      const r = await run(() => uc.approveClaimsBulk(ids));
      if (r) { toast(`Подтверждено: ${r.approved.length}${r.skipped ? '; пропущено: ' + r.skipped : ''} — формируются Word/PDF`); loadClaims(); refreshStats(); }
    };
    $('#cb-del').onclick = async () => {
      if (!(await confirmBox({ title: 'Удалить претензии?', text: `Будет удалено претензий: ${n}.`, ok: 'Удалить', danger: true }))) return;
      if (await withForce((force) => uc.deleteClaims({ ids: [...selectedClaims], force }))) { selectedClaims.clear(); loadClaims(); refreshStats(); }
    };
  }
}
// Формирование Word/PDF идёт в фоне: ход виден на панели внизу, там же кнопка паузы
async function queueGenerate(ids) {
  if (!ids.length) return toast('Нет претензий для формирования документов');
  const r = await run(() => uc.generateMany(ids));
  if (r) toast(r.added ? `Формирование Word/PDF запущено: ${r.added}` : 'Эти претензии уже в очереди');
}
$('#claim-all').onchange = (e) => { claimRows.forEach((c) => (e.target.checked ? selectedClaims.add(c.id) : selectedClaims.delete(c.id))); renderClaims(); };
$('#claim-search').addEventListener('input', debounce(loadClaims)); $('#claim-status').onchange = loadClaims;
$('#export-claims').onclick = () => run(async () => { if (await uc.exportExcel('claims')) toast('Файл сохранён'); });

// Письма отправляются в фоне: Outlook не открывается, ход виден на панели внизу
async function sendClaims(ids) {
  const rows = ids.map((id) => claimRows.find((c) => c.id === id)).filter(Boolean);
  const ready = rows.filter((c) => !sendBlockReason(c));
  const skipped = rows.length - ready.length;
  if (!ready.length) return toast(rows.length === 1 ? sendBlockReason(rows[0]) : 'Среди выбранных нет претензий, готовых к отправке');
  const text = ready.length === 1
    ? `Письмо уйдёт сразу, окно Outlook не откроется. Получатель: ${esc(ready[0].consumer_email)}.`
    : `Писем к отправке: <b>${ready.length}</b>${skipped ? ` (пропущено ${skipped}: не подтверждены, нет Word/PDF, нет Email или уже отправлены)` : ''}. Письма уйдут сразу и в фоне, окно Outlook не откроется. Отменить отправку после запуска нельзя.`;
  if (!(await confirmBox({ title: ready.length === 1 ? 'Отправить письмо?' : `Отправить письма (${ready.length})?`, text, ok: 'Отправить' }))) return;
  const r = await run(() => uc.sendMany(ready.map((c) => c.id)));
  if (r) toast(`Отправка запущена: ${r.added}`);
}

// предпросмотр претензии внутри приложения (Word не нужен)
async function claimPreview(id) {
  const r = await run(() => uc.previewClaimHtml(id)); if (!r) return;
  const full = await run(() => uc.getClaim(id)); if (!full) return;
  const c = full.claim;
  const sigSel = full.signatories.length ? `<select id="pv-sig"><option value="">По умолчанию</option>${full.signatories.map((s) => `<option value="${s.id}" ${c.signatory_id === s.id ? 'selected' : ''}>${esc(s.full_name)}</option>`).join('')}</select>` : '<span class="tag warn">нет подписантов — добавьте в карточке поставщика</span>';
  modal(`Претензия № ${c.claim_ref || c.id} — предпросмотр`, `
    <div class="kpis" style="margin-top:0"><div class="kpi"><b style="font-size:14px">${esc(c.consumer_name)}</b><span>${c.consumer_email ? esc(c.consumer_email) : 'Email не указан'}</span></div><div class="kpi"><b style="font-size:14px">${esc(c.supplier_name)}</b><span>Бланк: ${esc(r.template)}</span></div><div class="kpi"><b style="font-size:14px">${esc(c.contract_number || '—')} / ${esc(c.kp_number || '—')}</b><span>${esc(c.premises_address || '')}</span></div><div class="kpi"><b style="font-size:14px">${money(c.total)} ₽</b><span>долг ${money(c.debt)} · пени ${money(c.penalty)}</span></div></div>
    ${r.missing.length ? `<div class="alertbox warn">В бланке есть неизвестные поля, они оставлены пустыми: ${r.missing.map((m) => '{' + esc(m) + '}').join(', ')}</div>` : ''}
    ${!c.consumer_email ? '<div class="alertbox warn">У потребителя нет Email — отправить письмо из программы не получится.</div>' : ''}
    <div class="paper-wrap"><div class="paper">${r.html}</div></div>
    <div class="modal-actions" style="align-items:center;flex-wrap:wrap"><span style="margin-right:auto;font-size:12px">Подписант: ${sigSel}</span><button class="secondary" id="pv-word">Открыть в Word</button><button class="secondary" id="pv-gen">Создать Word/PDF</button><button class="secondary" id="pv-close">Закрыть</button>${c.status === 'approved' || c.status === 'sent' ? `<span class="tag ok">${STATUS[c.status]}</span>` : '<button class="primary" id="pv-approve">✓ Всё верно — подтвердить к отправке</button>'}</div>`, 'xwide');
  const sel = $('#pv-sig'); if (sel) sel.onchange = async () => { await run(() => uc.setClaimSignatory({ claim_id: id, signatory_id: sel.value ? Number(sel.value) : null })); claimPreview(id); };
  $('#pv-close').onclick = closeModal;
  $('#pv-word').onclick = () => run(() => uc.openClaimInWord(id));
  $('#pv-gen').onclick = () => queueGenerate([id]);
  const ap = $('#pv-approve'); if (ap) ap.onclick = async () => { if (ok(await run(() => uc.approveClaim(id), 'Претензия подтверждена — формируются Word/PDF'))) { closeModal(); refreshStats(); } };
  modalOnClose = loadClaims;
}

function claimEditForm(c) {
  modal(`Претензия № ${c.claim_ref || c.id}`, `<form id="claim-edit"><div class="form-grid">${field('claim_ref', 'Номер претензии', { value: c.claim_ref })}${field('period', 'Период', { value: c.period })}${field('debt', 'Основной долг, ₽', { value: c.debt })}${field('penalty', 'Пени, ₽', { value: c.penalty })}</div><div class="alertbox warn" style="margin-top:12px">После изменения требуется повторный предпросмотр и подтверждение.</div><div class="modal-actions"><button type="button" class="danger" id="ce-del" style="margin-right:auto">Удалить претензию</button><button type="button" class="secondary" id="cancel">Отмена</button><button class="primary">Сохранить</button></div></form>`);
  $('#cancel').onclick = closeModal;
  $('#claim-edit').onsubmit = async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); d.id = c.id; if (ok(await run(() => uc.updateClaim(d), 'Сохранено'))) { closeModal(); loadClaims(); } };
  $('#ce-del').onclick = async () => { if (await confirmBox({ text: 'Удалить претензию?', ok: 'Удалить', danger: true }) && ok(await run(() => uc.deleteClaims({ ids: [c.id] })))) { closeModal(); loadClaims(); refreshStats(); } };
}

$('#bulk-claims').onclick = async () => {
  const all = (await run(() => uc.listAllContracts())) || [];
  const cand = all.filter((c) => c.debt + c.penalty > 0 && !c.open_claims);
  if (!cand.length) return toast(all.length ? 'Нет договоров с долгом без претензий в работе' : 'Сначала загрузите реестр');
  modal('Создать претензии по должникам', `<div class="filters"><label style="font-size:12px;align-self:center">Показать должников по:</label><select id="bc-metric"><option value="total">Долг + пени</option><option value="debt">Долг</option><option value="penalty">Пени</option></select><input id="bc-min" type="number" min="0" step="1" placeholder="Сумма не менее, ₽" value="0" style="width:180px"><label style="font-size:12px;align-self:center"><input type="checkbox" id="bc-email"> только с Email</label></div><div class="scroll-x" style="max-height:380px"><table><thead><tr><th><input type="checkbox" id="bc-all" checked></th><th>Потребитель</th><th>Поставщик</th><th>Договор / КП</th><th class="num">Долг</th><th class="num">Пени</th><th class="num">Долг + пени</th><th>Email</th></tr></thead><tbody id="bc-rows"></tbody></table></div><p class="hint" id="bc-sum"></p><div class="modal-actions"><button class="secondary" id="cancel">Отмена</button><button class="primary" id="bc-go">Создать черновики</button></div>`, 'xwide');
  const checked = new Set(cand.map((c) => c.id));
  const metric = (c) => { const m = $('#bc-metric').value; return m === 'debt' ? c.debt : m === 'penalty' ? c.penalty : c.debt + c.penalty; };
  const visible = () => cand.filter((c) => metric(c) > 0 && metric(c) >= (Number($('#bc-min').value) || 0) && (!$('#bc-email').checked || c.consumer_email));
  const draw = () => {
    const v = visible();
    $('#bc-rows').innerHTML = v.map((c) => `<tr><td><input type="checkbox" data-bc="${c.id}" ${checked.has(c.id) ? 'checked' : ''}></td><td>${esc(c.consumer_name)}</td><td>${esc(c.supplier_name)}</td><td>${esc(c.contract_number)} / ${esc(c.kp_number)}</td><td class="num">${money(c.debt)}</td><td class="num">${money(c.penalty)}</td><td class="num">${money(c.debt + c.penalty)}</td><td>${c.consumer_email ? esc(c.consumer_email) : '<span class="tag warn">нет</span>'}</td></tr>`).join('') || '<tr><td colspan="8" class="empty-state">Нет договоров по выбранным условиям</td></tr>';
    const sel = v.filter((c) => checked.has(c.id));
    const sd = sel.reduce((a, c) => a + c.debt, 0), sp = sel.reduce((a, c) => a + c.penalty, 0);
    $('#bc-sum').textContent = `Выбрано: ${sel.length} из ${v.length} · долг ${money(sd)} ₽ · пени ${money(sp)} ₽ · итого ${money(sd + sp)} ₽`;
    $('#bc-all').checked = v.length > 0 && v.every((c) => checked.has(c.id));
    $$('[data-bc]').forEach((b) => (b.onchange = () => { b.checked ? checked.add(Number(b.dataset.bc)) : checked.delete(Number(b.dataset.bc)); draw(); }));
  };
  $('#bc-metric').onchange = draw; $('#bc-min').oninput = draw; $('#bc-email').onchange = draw; $('#bc-all').onchange = (e) => { visible().forEach((c) => (e.target.checked ? checked.add(c.id) : checked.delete(c.id))); draw(); };
  $('#cancel').onclick = closeModal; draw();
  $('#bc-go').onclick = async () => {
    const ids = visible().filter((c) => checked.has(c.id)).map((c) => c.id); if (!ids.length) return toast('Ничего не выбрано');
    const r = await run(() => uc.createClaimsBulk(ids));
    if (r) { closeModal(); toast(`Создано черновиков: ${r.created.length}${r.skipped.length ? '; пропущено: ' + r.skipped.length : ''}`); loadClaims(); refreshStats(); }
  };
};

$('#new-claim').onclick = async () => {
  const contracts = (await run(() => uc.listAllContracts())) || [];
  if (!contracts.length) return toast('Сначала импортируйте файл или добавьте договор');
  modal('Новая претензия вручную', `<form id="claim-form"><div class="form-grid"><div class="field full"><label>Потребитель — поставщик — договор — КП *</label><select name="contract_id" id="nc-contract">${contracts.map((c) => `<option value="${c.id}" data-debt="${c.debt}" data-pen="${c.penalty}">${esc(c.consumer_name)} — ${esc(c.supplier_name)} — договор ${esc(c.contract_number || '—')} — КП ${esc(c.kp_number || '—')}</option>`).join('')}</select></div>${field('claim_ref', 'Номер претензии (пусто — автоматически)')}${field('period', 'Период (пусто — из реестра)')}${field('debt', 'Основной долг (пусто — из реестра)')}${field('penalty', 'Пени (пусто — из реестра)')}</div><p class="hint" id="nc-hint"></p><div class="modal-actions"><button type="button" class="secondary" id="cancel">Отмена</button><button class="primary">Создать черновик</button></div></form>`);
  const hint = () => { const o = $('#nc-contract').selectedOptions[0]; $('#nc-hint').textContent = `По реестру: долг ${money(o.dataset.debt)} ₽, пени ${money(o.dataset.pen)} ₽`; };
  $('#nc-contract').onchange = hint; hint();
  $('#cancel').onclick = closeModal;
  $('#claim-form').onsubmit = async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); d.contract_id = Number(d.contract_id); if (ok(await run(() => uc.createClaim(d), 'Черновик создан'))) { closeModal(); loadClaims(); refreshStats(); } };
};

// ===================== БЛАНКИ =====================
const FIELD_HELP = ['PRET_DATE', 'PRET_NOM', 'NAME_POTREB', 'DOG_NAB', 'TERR_NAME', 'KP_NOM', 'NAME_GBU', 'SUMM_ALLDOLG_NAME', 'SUMM_DOLG_NAME', 'SUMM_PENI_NAME', 'NAME_USL', 'PERIODS', 'REST1', 'итого пени1', 'claim_ref', 'claim_date', 'consumer_name', 'supplier_name', 'contract_number', 'kp_number', 'premises_address', 'period', 'debt_amount', 'penalty_amount', 'total_amount', 'inn', 'kpp', 'legal_address', 'bank_name', 'bik', 'corr_account', 'payment_account', 'signatory_name', 'signatory_position'];
async function loadTemplates() {
  $('#fields-help').innerHTML = FIELD_HELP.map((f) => `<span class="tag">{${esc(f)}}</span>`).join('');
  const list = (await run(() => uc.listTemplates())) || [];
  $('#template-list').innerHTML = list.map((t) => `<div class="tpl-card"><div class="grow"><b>${esc(t.name)}</b> ${t.is_default ? '<span class="tag ok">по умолчанию</span>' : ''}${t.exists ? '' : '<span class="tag err">файл не найден</span>'}<div class="muted">${esc(t.file_path)} · привязан к поставщикам: ${t.suppliers_count}</div></div><button class="secondary small" data-tinspect="${t.id}">Проверить поля</button><button class="secondary small" data-topen="${t.id}">Открыть в Word</button>${t.is_default ? '' : `<button class="secondary small" data-tdef="${t.id}">Сделать основным</button>`}<button class="secondary small" data-trename="${t.id}">Переименовать</button><button class="danger small" data-tdel="${t.id}">Удалить</button></div>`).join('') || '<div class="panel empty-state">Бланков нет. Добавьте Word-файл (.docx или .doc).</div>';
  $$('[data-tinspect]').forEach((b) => (b.onclick = async () => { const r = await run(() => uc.inspectTemplate(Number(b.dataset.tinspect))); if (r) showInspect(r); }));
  $$('[data-topen]').forEach((b) => (b.onclick = () => run(() => uc.openTemplate(Number(b.dataset.topen)))));
  $$('[data-tdef]').forEach((b) => (b.onclick = async () => { await run(() => uc.setDefaultTemplate(Number(b.dataset.tdef)), 'Бланк назначен основным'); loadTemplates(); }));
  $$('[data-trename]').forEach((b) => (b.onclick = () => {
    const t = list.find((x) => x.id === Number(b.dataset.trename));
    modal('Переименовать бланк', `<form id="rn"><div class="form-grid">${field('name', 'Название', { full: true, value: t.name, required: true })}</div><div class="modal-actions"><button type="button" class="secondary" id="cancel">Отмена</button><button class="primary">Сохранить</button></div></form>`);
    $('#cancel').onclick = closeModal;
    $('#rn').onsubmit = async (e) => { e.preventDefault(); await run(() => uc.renameTemplate({ id: t.id, name: new FormData(e.target).get('name') })); closeModal(); loadTemplates(); };
  }));
  $$('[data-tdel]').forEach((b) => (b.onclick = async () => { if (await confirmBox({ text: 'Удалить бланк? Поставщики с этим бланком перейдут на бланк по умолчанию.', ok: 'Удалить', danger: true })) { await run(() => uc.deleteTemplate(Number(b.dataset.tdel))); loadTemplates(); } }));
}
function showInspect(r) {
  const layer = layerOpen(`<div class="modal-head"><h3>Поля бланка</h3></div><h4 style="margin-top:0">Распознаны (${r.known.length})</h4><div class="checklist">${r.known.map((f) => `<span class="tag ok">{${esc(f)}}</span>`).join('') || '<span class="muted">нет</span>'}</div><h4>Неизвестные (${r.unknown.length})</h4>${r.unknown.length ? `<div class="alertbox warn">Эти поля программа не знает — в документе они будут пустыми. Проверьте написание.</div><div class="checklist">${r.unknown.map((f) => `<span class="tag err">{${esc(f)}}</span>`).join('')}</div>` : '<div class="alertbox ok">Все поля бланка распознаны.</div>'}<div class="modal-actions"><button class="primary" id="insp-close">Закрыть</button></div>`, 640);
  $('#insp-close', layer).onclick = () => layer.remove();
}
$('#add-template').onclick = async () => { const r = await run(() => uc.addTemplate()); if (r) { toast('Бланк добавлен'); loadTemplates(); showInspect(r.check); } };
$('#open-templates-folder').onclick = () => run(() => uc.openTemplatesFolder());

// ===================== OUTLOOK =====================
async function loadSends() {
  const rows = (await run(() => uc.listSends())) || [];
  const SEND_STATUS = { sent: 'Отправлено', queued: 'В очереди Outlook (Исходящие)', delivered: 'Доставлено', failed: 'Ошибка' };
  $('#send-rows').innerHTML = rows.map((x) => `<tr><td>${esc(fmtDate(x.created_at))}</td><td>${esc(x.consumer_name)}</td><td>${esc(x.supplier_name)}</td><td>${x.sender ? esc(x.sender) : '<span class="muted">по умолчанию</span>'}</td><td>${esc(x.recipient)}</td><td>${esc(SEND_STATUS[x.status] || x.status)}${x.error ? `<small>${esc(x.error)}</small>` : ''}</td></tr>`).join('') || '<tr><td colspan="6">Отправок пока нет</td></tr>';
}
$('#check-mail').onclick = async () => { const r = await run(() => uc.checkMail()); if (r) { $('#mail-check-result').textContent = r.message; loadSends(); } };

// ===================== ИСТОРИЯ =====================
async function loadHistory() {
  const [batches, audit] = await Promise.all([run(() => uc.importBatches()), run(() => uc.auditList())]);
  $('#batch-rows').innerHTML = (batches || []).map((b) => `<tr><td>${esc(fmtDate(b.imported_at))}</td><td>${esc(b.file_name)}</td><td>${b.rows_total}</td><td>${b.suppliers_new}</td><td>${b.consumers_new}</td><td>${b.contracts_new}</td><td>${b.contracts_updated || 0}</td><td>${b.state === 'rolled_back' ? '<span class="tag warn">отменена</span>' : '<span class="tag ok">применена</span>'}</td><td>${b.state === 'rolled_back' ? '' : `<button class="danger small" data-rb="${b.id}">Отменить загрузку</button>`}</td></tr>`).join('') || '<tr><td colspan="9">Загрузок пока нет</td></tr>';
  $$('[data-rb]').forEach((b) => (b.onclick = async () => {
    if (!(await confirmBox({ title: 'Отменить загрузку?', text: 'Будут удалены договоры, потребители и поставщики, созданные этой загрузкой (и их претензии). Ранее существовавшие данные останутся. Перед отменой создаётся резервная копия.', ok: 'Отменить загрузку', danger: true }))) return;
    let res = null;
    if (await withForce(async (force) => { res = await uc.importRollback({ id: Number(b.dataset.rb), force }); })) { toast(`Удалено договоров: ${res.contracts}`); loadHistory(); refreshStats(); }
  }));
  $('#audit-rows').innerHTML = (audit || []).map((a) => `<tr><td>${esc(fmtDate(a.created_at))}</td><td>${esc(a.entity_type)} #${a.entity_id}</td><td>${esc(a.action)}</td><td>${esc(a.details)}</td></tr>`).join('') || '<tr><td colspan="4">Журнал пуст</td></tr>';
}
$('#backup-now').onclick = async () => { if (await run(() => uc.backupNow())) toast('Копия создана'); };
$('#restore-backup').onclick = async () => { const r = await run(() => uc.restoreBackup()); if (r) infoBox('Резервная копия', esc(r.message) + '<br><br>' + esc(r.file)); };
$('#wipe-data').onclick = async () => {
  if (!(await confirmBox({ title: 'Очистить все данные?', text: 'Будут удалены поставщики, потребители, договоры, претензии и история загрузок. Бланки сохранятся. Перед очисткой создаётся резервная копия.', ok: 'Очистить всё', danger: true }))) return;
  if (ok(await run(() => uc.wipeData(), 'Данные очищены'))) { loadHistory(); refreshStats(); }
};

// ===================== ПАНЕЛЬ ФОНОВЫХ ПРОЦЕССОВ =====================
let jobsNow = null, lastJobsSig = '', dockHidden = { gen: null, send: null };
function barRow(title, text, pct, cls, buttons) {
  return `<div class="dock-row"><b>${title}</b><span>${text}</span>${buttons || ''}</div>${pct === null ? '' : `<div class="bar ${cls || ''}"><i style="width:${pct}%"></i></div>`}`;
}
function renderDock(st) {
  jobsNow = st;
  const s = st.send, g = st.gen;
  // отправка: всегда виден общий счётчик, во время рассылки — ход
  const sProc = s.done + s.failed, sActive = s.running || s.pending > 0;
  const sShow = s.total && (sActive || dockHidden.send !== `${s.total}:${s.failed}`);
  $('#dock-send').innerHTML = barRow('✉ Отправка в Outlook',
    `${sShow ? `отправлено ${s.done} из ${s.total}${s.failed ? ` · ошибок: ${s.failed}` : ''}${sActive ? '…' : ' — готово'} · ` : ''}всего отправлено писем: <b>${s.sentTotal}</b>`,
    sShow ? Math.round((sProc / s.total) * 100) : null, !sActive ? 'done' : '',
    `${s.errors.length ? '<button class="secondary small" data-dock="send-errors">Ошибки</button>' : ''}${sShow && !sActive ? '<button class="secondary small" data-dock="send-close">✕</button>' : ''}`);
  // формирование Word/PDF
  const gProc = g.done + g.failed, gActive = g.running || g.pending > 0;
  const gShow = g.total > 0 && (gActive || dockHidden.gen !== `${g.total}:${g.failed}`);
  $('#dock-gen').classList.toggle('hidden', !gShow);
  if (gShow) {
    const label = g.paused ? (g.running ? 'приостанавливаю…' : `приостановлено, в очереди ещё ${g.pending}`) : gActive ? '' : ' — готово';
    const btns = g.paused
      ? `<button class="primary small" data-dock="gen-resume">▶ Продолжить</button>${g.running ? '' : '<button class="secondary small" data-dock="gen-cancel">Отменить очередь</button>'}`
      : gActive ? '<button class="secondary small" data-dock="gen-pause">⏸ Приостановить формирование Word/PDF</button>' : '<button class="secondary small" data-dock="gen-close">✕</button>';
    $('#dock-gen').innerHTML = barRow('▧ Word/PDF', `сформировано ${g.done} из ${g.total}${g.failed ? ` · ошибок: ${g.failed}` : ''} ${label}`,
      Math.round((gProc / g.total) * 100), g.paused ? 'paused' : !gActive ? 'done' : '',
      `${g.errors.length ? '<button class="secondary small" data-dock="gen-errors">Ошибки</button>' : ''}${btns}`);
  }
  $$('[data-dock]').forEach((b) => (b.onclick = async () => {
    const a = b.dataset.dock;
    if (a === 'gen-pause') await run(() => uc.pauseGenerate());
    else if (a === 'gen-resume') await run(() => uc.resumeGenerate());
    else if (a === 'gen-cancel') await run(() => uc.cancelGenerate());
    else if (a === 'gen-close') { dockHidden.gen = `${jobsNow.gen.total}:${jobsNow.gen.failed}`; renderDock(jobsNow); }
    else if (a === 'send-close') { dockHidden.send = `${jobsNow.send.total}:${jobsNow.send.failed}`; renderDock(jobsNow); }
    else if (a === 'gen-errors' || a === 'send-errors') {
      const list = (a === 'gen-errors' ? jobsNow.gen : jobsNow.send).errors;
      infoBox(a === 'gen-errors' ? 'Ошибки формирования Word/PDF' : 'Ошибки отправки', list.map((x) => esc(x)).join('<br><br>'));
    }
  }));
  // обновить открытые таблицы, когда в фоне что-то изменилось
  const sig = `${g.done}/${g.failed}/${g.running}|${s.done}/${s.failed}/${s.running}|${s.sentTotal}`;
  if (sig !== lastJobsSig) {
    const first = lastJobsSig === '';
    lastJobsSig = sig;
    if (!first) {
      if (!$('#view-claims').classList.contains('hidden')) loadClaimsSoon();
      if (!$('#view-consumers').classList.contains('hidden')) loadConsumersSoon();
      if (!$('#view-mail').classList.contains('hidden')) loadSends();
    }
  }
}
const loadClaimsSoon = debounce(() => loadClaims(), 400);
const loadConsumersSoon = debounce(() => loadConsumers(), 600);
uc.onJobs(renderDock);
run(() => uc.jobsState()).then((st) => { if (st) renderDock(st); });

refreshStats();
})();
}

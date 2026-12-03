'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const PizZip = require('pizzip');
const { AppDatabase, AppError } = require('../db/appDatabase');
const { buildPlan, analyzeWorkbook } = require('../core/importer');
const { readTable, SUPPORTED } = require('./excelReader');
const { renderDocx, inspectDocx, docxToHtml } = require('../core/docxFill');
const { renderMailBody } = require('../core/mailText');
const os = require('node:os');

let db, dataDir, win;
let importSession = null; // { id, file, sheets }

// ---------- вспомогательное ----------
function ps(script, args = []) {
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(err || out || `PowerShell завершился с кодом ${code}`))));
  });
}
// PowerShell не умеет читать файлы внутри app.asar, поэтому скрипты копируются в папку данных и запускаются оттуда
function scriptPath(name) {
  const dir = path.join(dataDir, 'scripts');
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(__dirname, '../../scripts', name);
  const dst = path.join(dir, name);
  // всегда свежая версия из установленного приложения; BOM нужен, чтобы Windows PowerShell 5 читал кириллицу
  fs.writeFileSync(dst, '\uFEFF' + fs.readFileSync(src, 'utf8').replace(/^\uFEFF/, ''), 'utf8');
  return dst;
}

// Запасной вариант для PDF без Word: LibreOffice, если установлен
function sofficePath() {
  const c = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)'], process.env['LOCALAPPDATA']].filter(Boolean).map((b) => path.join(b, 'LibreOffice', 'program', 'soffice.exe'));
  return c.find((x) => fs.existsSync(x)) || '';
}
function libreOfficePdf(docx, pdf) {
  const exe = sofficePath();
  if (!exe) return Promise.reject(new Error('LibreOffice не найден'));
  return new Promise((resolve, reject) => {
    const outDir = path.dirname(pdf);
    const p = spawn(exe, ['--headless', '--convert-to', 'pdf', '--outdir', outDir, docx], { windowsHide: true });
    p.on('error', reject);
    p.on('close', () => { const made = path.join(outDir, path.basename(docx, '.docx') + '.pdf'); if (fs.existsSync(made)) { if (made !== pdf) fs.renameSync(made, pdf); resolve(pdf); } else reject(new Error('LibreOffice не создал PDF')); });
  });
}
const safeName = (s) => String(s || 'claim').replace(/[<>:"/\\|?*]/g, '_').slice(0, 100);

// Обёртка IPC: ошибки возвращаются как данные, чтобы интерфейс видел текст и код
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; }
    catch (e) { return { ok: false, error: e.message, code: e.code || '', usage: e.usage || null, sent: e.sent || 0 }; }
  });
}

async function makeBackup(label = '') {
  try {
    const dir = path.join(dataDir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const name = label ? `unifiedclaims-${day}-${label}-${now.toTimeString().slice(0, 8).replace(/:/g, '')}.sqlite` : `unifiedclaims-${day}.sqlite`;
    const target = path.join(dir, name);
    if (!fs.existsSync(target)) await db.backup(target);
    const files = fs.readdirSync(dir).filter((x) => x.endsWith('.sqlite')).sort();
    for (const f of files.slice(0, -60)) fs.unlinkSync(path.join(dir, f));
    return target;
  } catch (e) { console.error('Backup error', e); return ''; }
}

function readTemplateBuffer(t) {
  if (!t || !fs.existsSync(t.file_path)) throw new Error('Файл бланка не найден. Добавьте бланк на вкладке «Бланки».');
  return fs.readFileSync(t.file_path);
}

function pickSignatory(c) {
  const sigs = db.getSupplierSignatories(c.supplier_id);
  return sigs.find((x) => x.id === c.signatory_id) || sigs.find((x) => x.is_default) || sigs[0] || null;
}

function buildClaimDocx(id) {
  const c = db.getClaim(id);
  if (!c) throw new Error('Претензия не найдена');
  const tpl = db.resolveTemplate(c.supplier_id);
  if (!tpl) throw new Error('Не выбран бланк претензии. Добавьте его на вкладке «Бланки».');
  const res = renderDocx(readTemplateBuffer(tpl), c, db.claimLines(id), pickSignatory(c), PizZip);
  return { claim: c, template: tpl, ...res };
}

// ---------- окно ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1480, height: 940, minWidth: 1100, minHeight: 700, backgroundColor: '#f5f6fa', title: 'UnifiedClaims',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

// ---------- сводка ----------
handle('dashboard', () => db.dashboard());
handle('data:folder', () => shell.openPath(dataDir));
handle('audit:list', () => db.auditList());

// ---------- поставщики ----------
handle('suppliers:list', (q) => db.listSuppliers(q || ''));
handle('suppliers:get', (id) => db.getSupplier(id));
handle('suppliers:save', (v) => db.saveSupplier(v));
handle('suppliers:usage', (id) => db.supplierUsage(id));
handle('suppliers:delete', async (v) => { await makeBackup('before-delete'); return db.deleteSupplier(v.id, v); });
handle('signatories:save', (v) => db.saveSignatory(v));
handle('signatories:delete', (id) => db.deleteSignatory(id));

// ---------- потребители и договоры ----------
handle('consumers:list', (opts) => db.listConsumers(opts || {}));
handle('consumers:save', (v) => db.saveConsumer(v));
handle('consumers:usage', (id) => db.consumerUsage(id));
handle('consumers:delete', async (v) => { await makeBackup('before-delete'); return db.deleteConsumers(v.ids, v); });
handle('consumers:merge', async (v) => { await makeBackup('before-merge'); return db.mergeConsumers(v.keepId, v.dropIds); });
handle('contracts:list', (id) => db.listContracts(id));
handle('contracts:all', () => db.listAllContracts());
handle('contracts:save', (v) => db.saveContract(v));
handle('contracts:delete', async (v) => { await makeBackup('before-delete'); return db.deleteContract(v.id, v); });
handle('contracts:lines', (id) => db.debtLines(id));

// ---------- импорт: выбор файла → предпросмотр → запись ----------
function sheetSummaries(sheets, analysis) {
  return analysis.sheets.map((a) => {
    const rows = sheets.find((s) => s.name === a.name).rows;
    const start = a.headerRow + 1;
    return {
      name: a.name, role: a.role, rowCount: a.rowCount, dataRows: a.dataRows, headerRow: a.headerRow, headers: a.headers,
      mapping: a.mapping, registryMapping: a.registryMapping, referenceMapping: a.referenceMapping,
      registryHeaders: (rows[a.registryHeaderRow] || []).map((x) => String(x ?? '')),
      referenceHeaders: (rows[a.referenceHeaderRow] || []).map((x) => String(x ?? '')),
      sample: rows.slice(start, start + 6).map((r) => r.map((v) => (v instanceof Date ? v.toLocaleDateString('ru-RU') : String(v ?? '')))),
    };
  });
}

handle('import:pick', async (filePath) => {
  let file = filePath;
  if (!file) {
    const picked = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Таблицы (Excel, CSV, ODS)', extensions: SUPPORTED.map((x) => x.slice(1)) }, { name: 'Все файлы', extensions: ['*'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    file = picked.filePaths[0];
  }
  const sheets = readTable(file);
  const analysis = analyzeWorkbook(sheets);
  importSession = { file, fileName: path.basename(file), sheets };
  return { fileName: importSession.fileName, analysis: { registrySheet: analysis.registrySheet, referenceSheet: analysis.referenceSheet }, sheets: sheetSummaries(sheets, analysis), suppliers: db.listSuppliers().map((s) => ({ id: s.id, name: s.name })) };
});

function planView(plan, options) {
  const diff = db.diffPlan(plan);
  return {
    stats: plan.stats, warnings: plan.warnings, unresolvedDistricts: plan.unresolvedDistricts,
    registrySheet: plan.registrySheet, referenceSheet: plan.referenceSheet, mapping: plan.mapping, headers: plan.headers, refInfo: plan.refInfo ? { sheet: plan.refInfo.sheet, rows: plan.refInfo.rows, headers: plan.refInfo.headers, mapping: plan.refInfo.mapping } : null,
    diff: { zeroed: diff.zeroed, suppliersNew: diff.suppliersNew, suppliersExisting: diff.suppliersExisting, consumersNew: diff.consumersNew, consumersExisting: diff.consumersExisting, contractsNew: diff.contractsNew, contractsExisting: diff.contractsExisting, supplierNames: diff.supplierNames },
    rows: diff.rows.slice(0, 400), rowsTotal: diff.rows.length, skipped: plan.skipped.slice(0, 200), skippedTotal: plan.skipped.length,
    consumersPreview: plan.consumers.slice(0, 200).map((c) => ({ name: c.name, email: c.email })),
  };
}
handle('import:plan', (options) => {
  if (!importSession) throw new Error('Сначала выберите файл');
  return planView(buildPlan(importSession.sheets, options || {}), options);
});
handle('import:commit', async (options) => {
  if (!importSession) throw new Error('Сначала выберите файл');
  const plan = buildPlan(importSession.sheets, options || {});
  if (!plan.contracts.length) throw new Error('Нет данных для импорта: проверьте поставщика и столбцы.');
  await makeBackup('before-import');
  const r = db.applyPlan(plan, importSession.fileName);
  importSession = null;
  return r;
});
handle('import:batches', () => db.listBatches());
handle('import:rollback', async (v) => { await makeBackup('before-rollback'); return db.rollbackBatch(v.id, v); });
handle('data:wipe', async () => { await makeBackup('before-wipe'); db.wipeData(); return true; });

// ---------- претензии ----------
handle('claims:list', (f) => db.listClaims(f || {}).map((c) => ({ ...c, docs_ready: claimDocsReady(c) })));
handle('claims:get', (id) => ({ claim: db.getClaim(id), lines: db.claimLines(id), events: db.claimEvents(id), signatories: db.getSupplierSignatories(db.getClaim(id).supplier_id) }));
handle('claims:create', (v) => db.createClaim(v));
handle('claims:bulk', (ids) => db.createClaimsBulk(ids));
handle('claims:update', (v) => db.updateClaim(v));
handle('claims:delete', (v) => db.deleteClaims(v.ids, v));
handle('claims:set-signatory', (v) => db.setClaimSignatory(v.claim_id, v.signatory_id));
handle('claims:signatories', (id) => db.getSupplierSignatories(id));

// Формирование Word/PDF одной претензии (используется очередью и прямым вызовом)
async function generateClaimFiles(id) {
  const { claim, buffer, missing } = buildClaimDocx(id);
  const dir = path.join(dataDir, 'claims', String(id));
  fs.mkdirSync(dir, { recursive: true });
  const base = `${safeName(claim.consumer_name)}-${id}`;
  const docx = path.join(dir, base + '.docx');
  fs.writeFileSync(docx, buffer);
  let pdf = path.join(dir, base + '.pdf'), warning = '';
  try { await ps(scriptPath('word-to-pdf.ps1'), [docx, pdf]); }
  catch (e1) {
    try { await libreOfficePdf(docx, pdf); }
    catch (e2) {
      pdf = '';
      warning = 'Word-документ создан, PDF не создан. Причина (Word): ' + String(e1.message).trim().split('\n')[0] + '. ' + (sofficePath() ? 'LibreOffice тоже не справился.' : 'Для PDF нужен установленный Microsoft Word (или LibreOffice).');
    }
  }
  db.setClaimFiles(id, docx, pdf);
  return { docx, pdf, warning, missing };
}
handle('claims:generate', (id) => generateClaimFiles(id));

// ---------- фоновые очереди: формирование Word/PDF и отправка в Outlook ----------
const jobs = {
  gen: { total: 0, done: 0, failed: 0, paused: false, running: false, current: null, queue: [], errors: [] },
  send: { total: 0, done: 0, failed: 0, running: false, current: null, queue: [], errors: [] },
};
function jobsView() {
  const v = (j) => ({ total: j.total, done: j.done, failed: j.failed, paused: !!j.paused, running: j.running, pending: j.queue.length, errors: j.errors.slice(-30) });
  return { gen: v(jobs.gen), send: { ...v(jobs.send), sentTotal: db ? db.sentCount() : 0 } };
}
function emitJobs() { if (win && !win.isDestroyed()) win.webContents.send('jobs:progress', jobsView()); }
const claimLabel = (id) => { const c = db.getClaim(id); return c ? `${c.consumer_name} (№ ${c.claim_ref || id})` : `претензия ${id}`; };
const firstLine = (e) => String((e && e.message) || e).trim().split('\n')[0];

function enqueueGenerate(ids) {
  const g = jobs.gen;
  if (!g.running && !g.queue.length) Object.assign(g, { total: 0, done: 0, failed: 0, errors: [], paused: false });
  let added = 0;
  for (const id of [...new Set(ids.map(Number))]) if (id !== g.current && !g.queue.includes(id)) { g.queue.push(id); g.total++; added++; }
  emitJobs(); runGenerate();
  return { added };
}
async function runGenerate() {
  const g = jobs.gen;
  if (g.running) return;
  g.running = true; emitJobs();
  try {
    while (g.queue.length && !g.paused) {
      const id = g.queue.shift(); g.current = id;
      try {
        const r = await generateClaimFiles(id);
        if (r.warning) { g.failed++; g.errors.push(`${claimLabel(id)}: ${r.warning}`); } else g.done++;
      } catch (e) { g.failed++; g.errors.push(`${claimLabel(id)}: ${firstLine(e)}`); }
      g.current = null; emitJobs();
    }
  } finally { g.running = false; g.current = null; emitJobs(); }
}

function claimDocsReady(c) {
  return !!(c && c.document_docx && c.document_pdf && fs.existsSync(c.document_docx) && fs.existsSync(c.document_pdf));
}

// Одно письмо: Outlook работает в фоне, окно письма не открывается
async function sendOne(id) {
  const c = db.getClaim(id);
  if (!c) throw new Error('претензия не найдена');
  if (c.status === 'sent') throw new Error('уже отправлена');
  if (c.status !== 'approved') throw new Error('сначала откройте предпросмотр и подтвердите претензию');
  const emails = String(c.consumer_email || '').split(/[;,\s]+/).filter(Boolean);
  if (!emails.length || emails.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) throw new Error('Email потребителя отсутствует или некорректен');
  if (!claimDocsReady(c)) throw new Error('Word/PDF ещё не сформированы');
  const subject = `Претензия ${c.claim_ref || id} — ${c.supplier_name}`;
  const body = renderMailBody(c.supplier_mail_body, c);
  const account = String(c.supplier_outlook_account || '').trim();
  const jobFile = path.join(os.tmpdir(), `uc-mail-${process.pid}-${id}-${Date.now()}.json`);
  fs.writeFileSync(jobFile, JSON.stringify({ to: emails.join(';'), subject, body, attachments: [c.document_pdf], account }), 'utf8');
  let out;
  try { out = await ps(scriptPath('outlook-send.ps1'), [jobFile]); }
  finally { try { fs.unlinkSync(jobFile); } catch { /* временный файл */ } }
  const queued = /QUEUED/.test(out);
  db.recordSend(id, emails.join('; '), '', queued ? 'queued' : 'sent', queued ? 'Письмо в «Исходящих» Outlook: не передано за 60 секунд' : '', account);
}
function enqueueSend(ids) {
  const s = jobs.send;
  if (!s.running && !s.queue.length) Object.assign(s, { total: 0, done: 0, failed: 0, errors: [] });
  let added = 0;
  for (const id of [...new Set(ids.map(Number))]) if (id !== s.current && !s.queue.includes(id)) { s.queue.push(id); s.total++; added++; }
  emitJobs(); runSend();
  return { added };
}
async function runSend() {
  const s = jobs.send;
  if (s.running) return;
  s.running = true; emitJobs();
  try {
    while (s.queue.length) {
      const id = s.queue.shift(); s.current = id;
      try { await sendOne(id); s.done++; } catch (e) { s.failed++; s.errors.push(`${claimLabel(id)}: ${firstLine(e)}`); }
      s.current = null; emitJobs();
    }
  } finally { s.running = false; s.current = null; emitJobs(); }
}
handle('jobs:state', () => jobsView());
handle('jobs:generate', (ids) => enqueueGenerate(ids || []));
handle('jobs:gen-pause', () => { jobs.gen.paused = true; emitJobs(); return true; });
handle('jobs:gen-resume', () => { jobs.gen.paused = false; emitJobs(); runGenerate(); return true; });
handle('jobs:gen-cancel', () => { const g = jobs.gen; g.queue = []; g.paused = false; g.total = g.done + g.failed + (g.current ? 1 : 0); emitJobs(); return true; });
handle('jobs:send', (ids) => enqueueSend(ids || []));

// Предпросмотр внутри приложения: документ собирается из бланка и показывается как HTML, Word не нужен
handle('claims:preview-html', (id) => {
  const { claim, template, buffer, missing } = buildClaimDocx(id);
  const xml = new PizZip(buffer).file('word/document.xml').asText();
  db.markPreviewed(id);
  return { html: docxToHtml(xml), template: template.name, missing, claim: db.getClaim(id) };
});
handle('claims:open-word', async (id) => {
  const c = db.getClaim(id);
  if (!c) throw new Error('Претензия не найдена');
  let file = c.document_docx;
  if (!file || !fs.existsSync(file)) {
    const { claim, buffer } = buildClaimDocx(id);
    const dir = path.join(dataDir, 'claims', String(id)); fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, `${safeName(claim.consumer_name)}-${id}.docx`); fs.writeFileSync(file, buffer);
    db.setClaimFiles(id, file, '');
  }
  const err = await shell.openPath(file);
  if (err) throw new Error(err);
  return true;
});
// Подтверждение к отправке сразу запускает формирование Word/PDF (в фоне, с индикатором прогресса)
handle('claims:approve', (id) => { db.approveClaim(id); enqueueGenerate([id]); return true; });
// Массовое подтверждение: подтверждённые претензии сразу идут в очередь формирования Word/PDF
handle('claims:approve-bulk', (ids) => { const r = db.approveClaimsBulk(ids || []); if (r.approved.length) enqueueGenerate(r.approved); return r; });
handle('claims:open-file', async (file) => { const e = await shell.openPath(file); if (e) throw new Error(e); return true; });

// Отправка одной претензии идёт через ту же фоновую очередь, что и массовая
handle('claims:send', (id) => enqueueSend([id]));
// Пользователь сам отправил письмо (резервный путь) и отмечает претензию отправленной
handle('claims:mark-sent-manual', (id) => { const c = db.getClaim(id); return db.recordSend(id, String(c.consumer_email || ''), '', 'sent', 'вручную'); });
handle('suppliers:delete-many', async (v) => { await makeBackup('before-delete'); return db.deleteSuppliers(v.ids, v); });
handle('mail:sends', () => db.listSends());
handle('mail:check', async () => ({ message: (await ps(scriptPath('outlook-check.ps1'))) || 'Проверка завершена. В Outlook пока нет новых отчётов.' }));

// ---------- бланки ----------
handle('templates:list', () => db.listTemplates().map((t) => ({ ...t, exists: fs.existsSync(t.file_path) })));
handle('templates:add', async (opts = {}) => {
  const supplier = opts.supplierId ? db.getSupplier(opts.supplierId) : null;
  if (opts.supplierId && !supplier) throw new Error('Поставщик не найден');
  const picked = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Бланк Word', extensions: ['docx', 'doc'] }] });
  if (picked.canceled || !picked.filePaths[0]) return null;
  const src = picked.filePaths[0];
  const dir = path.join(dataDir, 'templates'); fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(src, path.extname(src));
  let target = path.join(dir, base + '.docx');
  for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${base} (${i}).docx`);
  if (path.extname(src).toLowerCase() === '.doc') {
    try { await ps(scriptPath('word-convert.ps1'), [src, target]); }
    catch (e) { throw new Error('Формат .doc конвертируется через Microsoft Word, но конвертация не удалась: ' + e.message + '. Сохраните бланк в Word как .docx и добавьте его снова.'); }
  } else fs.copyFileSync(src, target);
  const id = db.addTemplate(supplier ? `${supplier.name} — бланк` : base, target);
  if (supplier) dropOrphan(db.setSupplierTemplate(supplier.id, id));
  return { id, check: inspectDocx(fs.readFileSync(target), PizZip) };
});
function dropOrphan(t) {
  if (!t) return;
  db.deleteTemplate(t.id);
  if (t.file_path.startsWith(path.join(dataDir, 'templates')) && fs.existsSync(t.file_path)) fs.unlinkSync(t.file_path);
}
handle('suppliers:set-template', (v) => { dropOrphan(db.setSupplierTemplate(v.supplierId, v.templateId || null)); return true; });
handle('templates:inspect', (id) => { const t = db.getTemplate(id); if (!t) throw new Error('Бланк не найден'); return inspectDocx(readTemplateBuffer(t), PizZip); });
handle('templates:default', (id) => db.setDefaultTemplate(id));
handle('templates:rename', (v) => db.renameTemplate(v.id, v.name));
handle('templates:delete', (id) => { const t = db.getTemplate(id); db.deleteTemplate(id); if (t && t.file_path.startsWith(path.join(dataDir, 'templates')) && fs.existsSync(t.file_path)) fs.unlinkSync(t.file_path); return true; });
handle('templates:open', async (id) => { const t = db.getTemplate(id); if (!t) throw new Error('Бланк не найден'); const e = await shell.openPath(t.file_path); if (e) throw new Error(e); return true; });
handle('templates:folder', async () => { const dir = path.join(dataDir, 'templates'); fs.mkdirSync(dir, { recursive: true }); await shell.openPath(dir); return dir; });

// ---------- выгрузка и резервные копии ----------
handle('export:excel', async (kind) => {
  const XLSX = require('xlsx');
  let aoa, name;
  if (kind === 'claims') {
    name = 'Претензии';
    aoa = [['№', 'Потребитель', 'Поставщик', 'Договор', 'КП', 'Адрес', 'Долг', 'Пени', 'Итого', 'Статус', 'Email']].concat(db.listClaims({}).map((c) => [c.claim_ref, c.consumer_name, c.supplier_name, c.contract_number, c.kp_number, c.premises_address, c.debt, c.penalty, c.total, c.status, c.consumer_email]));
  } else {
    name = 'Задолженность';
    aoa = [['Потребитель', 'Поставщик', 'Договор', 'КП', 'Адрес', 'Долг', 'Пени', 'Email']].concat(db.listAllContracts().map((c) => [c.consumer_name, c.supplier_name, c.contract_number, c.kp_number, c.premises_address, c.debt, c.penalty, c.consumer_email]));
  }
  const picked = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), `${name}-${new Date().toISOString().slice(0, 10)}.xlsx`), filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
  if (picked.canceled || !picked.filePath) return null;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name);
  XLSX.writeFile(wb, picked.filePath);
  shell.showItemInFolder(picked.filePath);
  return picked.filePath;
});
handle('data:restore', async () => {
  const picked = await dialog.showOpenDialog(win, { properties: ['openFile'], defaultPath: path.join(dataDir, 'backups'), filters: [{ name: 'SQLite backup', extensions: ['sqlite', 'db'] }] });
  if (picked.canceled) return null;
  const target = path.join(dataDir, 'restore-preview.sqlite');
  fs.copyFileSync(picked.filePaths[0], target);
  return { file: target, message: 'Резервная копия скопирована для проверки. Для восстановления закройте приложение и замените основной файл базы после создания дополнительной копии.' };
});
handle('data:backups', () => { const dir = path.join(dataDir, 'backups'); return fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => x.endsWith('.sqlite')).sort().reverse().slice(0, 30) : []; });
handle('data:backup-now', () => makeBackup('manual'));

// ---------- запуск ----------
function seedTemplates() {
  const dir = path.join(dataDir, 'templates');
  fs.mkdirSync(dir, { recursive: true });
  if (db.listTemplates().length) return;
  const bundled = [['claim-kurkino.docx', 'Бланк «Жилищник района Куркино»', true], ['claim-template.docx', 'Универсальный бланк', false]];
  for (const [file, name, def] of bundled) {
    const src = path.join(__dirname, '../../assets', file);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(dir, file);
    if (!fs.existsSync(dst)) fs.copyFileSync(src, dst);
    db.addTemplate(name, dst, def);
  }
}

app.whenReady().then(() => {
  dataDir = path.join(app.getPath('documents'), 'UnifiedClaims');
  fs.mkdirSync(dataDir, { recursive: true });
  db = new AppDatabase(path.join(dataDir, 'unifiedclaims.sqlite'));
  seedTemplates();
  makeBackup();
  setInterval(makeBackup, 24 * 60 * 60 * 1000);
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('before-quit', () => { if (db) db.close(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

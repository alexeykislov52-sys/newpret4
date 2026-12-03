'use strict';
require('./helpers/sqlite-shim');
const test = require('node:test');
const assert = require('node:assert/strict');
const { AppDatabase } = require('../src/db/appDatabase');
const { buildPlan } = require('../src/core/importer');
const { renderMailBody, DEFAULT_MAIL_BODY } = require('../src/core/mailText');
const rows = require('./fixtures/kurkino-sheet1.json');

const SUP = 'ГБУ «Жилищник района Куркино»';
const plan = (data) => buildPlan([{ name: 'Sheet1', rows: data }], { defaultSupplier: SUP });
const NAME_COL = rows[0].indexOf('Название организации');

test('поставщик: текст письма и почта отправки сохраняются, адрес проверяется', () => {
  const db = new AppDatabase(':memory:');
  const id = db.saveSupplier({ name: 'ГБУ А', outlook_account: 'claims@gbu.ru', mail_body: 'Добрый день, {consumer_name}!' });
  const s = db.getSupplier(id);
  assert.equal(s.outlook_account, 'claims@gbu.ru');
  assert.equal(s.mail_body, 'Добрый день, {consumer_name}!');
  db.saveSupplier({ id, name: 'ГБУ А', outlook_account: '', mail_body: '' });
  assert.equal(db.getSupplier(id).outlook_account, '');
  assert.throws(() => db.saveSupplier({ id, name: 'ГБУ А', outlook_account: 'не почта' }), /Почта для отправки/);
  assert.throws(() => db.saveSupplier({ id, name: 'ГБУ А', outlook_account: 'a@b.ru; c@d.ru' }), /Почта для отправки/);
});

test('претензия получает текст письма и почту поставщика', () => {
  const db = new AppDatabase(':memory:');
  db.applyPlan(plan(rows), 'f.xlsx');
  const sup = db.listSuppliers()[0];
  db.saveSupplier({ ...sup, outlook_account: 'out@gbu.ru', mail_body: 'Текст {total}' });
  const id = db.createClaimsBulk([db.listAllContracts()[0].id]).created[0];
  const c = db.getClaim(id);
  assert.equal(c.supplier_outlook_account, 'out@gbu.ru');
  assert.equal(c.supplier_mail_body, 'Текст {total}');
});

test('текст письма: подстановка полей, стандартный текст, неизвестные поля не теряются', () => {
  const claim = { id: 5, claim_ref: '12', consumer_name: 'ООО Ромашка', supplier_name: 'ГБУ', contract_number: 'Д-1', kp_number: '77', debt: 1000, penalty: 50.5, total: 1050.5 };
  const t = renderMailBody('Договор {contract_number}, КП {kp_number}, итого {total} — {опечатка}', claim);
  assert.match(t, /Договор Д-1, КП 77, итого 1\s?050,50/);
  assert.match(t, /\{опечатка\}/);
  assert.equal(renderMailBody('', claim), renderMailBody(DEFAULT_MAIL_BODY, claim));
  assert.match(renderMailBody(null, claim), /Д-1/);
});

test('новый реестр без потребителя: его долг и пени обнуляются, остальные сохраняются', () => {
  const db = new AppDatabase(':memory:');
  db.applyPlan(plan(rows), 'old.xlsx');
  const before = db.listConsumers({});
  assert.equal(before.length, 19);
  const victim = before.find((c) => c.debt + c.penalty > 0);
  const victimName = victim.full_name;
  const second = [rows[0], ...rows.slice(1).filter((r) => String(r[NAME_COL]).trim() !== victimName)];
  const p2 = plan(second);
  const d = db.diffPlan(p2);
  assert.equal(d.zeroed.consumers, 1);
  assert.ok(d.zeroed.contracts >= 1);
  const res = db.applyPlan(p2, 'new.xlsx');
  assert.equal(res.zeroedConsumers, 1);
  const after = db.listConsumers({}).find((c) => c.id === victim.id);
  assert.ok(after, 'карточка потребителя не удаляется');
  assert.equal(after.debt, 0); assert.equal(after.penalty, 0);
  for (const ct of db.listContracts(victim.id)) assert.equal(db.debtLines(ct.id).length, 0);
  const others = db.listConsumers({}).filter((c) => c.id !== victim.id);
  assert.ok(others.some((c) => c.debt + c.penalty > 0), 'долги остальных остались');
  // повторная загрузка того же файла больше ничего не обнуляет
  assert.equal(db.applyPlan(p2, 'again.xlsx').zeroedContracts, 0);
});

test('обнуление не трогает поставщиков, которых нет в новом реестре', () => {
  const db = new AppDatabase(':memory:');
  db.applyPlan(plan(rows), 'a.xlsx');
  // другой поставщик со своим должником
  const other = buildPlan([{ name: 'Sheet1', rows: [rows[0], rows[1]] }], { defaultSupplier: 'ГБУ Другой' });
  db.applyPlan(other, 'b.xlsx');
  const otherSup = db.listSuppliers().find((s) => s.name === 'ГБУ Другой');
  const debtOther = db.listAllContracts().filter((c) => c.supplier_id === otherSup.id).reduce((a, c) => a + c.debt + c.penalty, 0);
  assert.ok(debtOther > 0);
  // новый реестр только по Куркино, но без части потребителей
  const sub = [rows[0], ...rows.slice(1, 20)];
  db.applyPlan(plan(sub), 'c.xlsx');
  const still = db.listAllContracts().filter((c) => c.supplier_id === otherSup.id).reduce((a, c) => a + c.debt + c.penalty, 0);
  assert.equal(still, debtOther);
});

test('отправка: дата у потребителя, отправитель, счётчик, статус в списке претензий', () => {
  const db = new AppDatabase(':memory:');
  db.applyPlan(plan(rows), 'f.xlsx');
  const ct = db.listAllContracts().find((c) => c.debt + c.penalty > 0);
  const id = db.createClaimsBulk([ct.id]).created[0];
  assert.equal(db.sentCount(), 0);
  assert.equal(db.listConsumers({}).find((c) => c.id === ct.consumer_id).last_sent_at, null);
  db.markPreviewed(id); db.approveClaim(id);
  db.recordSend(id, 'x@y.ru', '', 'sent', '', 'out@gbu.ru');
  assert.equal(db.sentCount(), 1);
  assert.match(db.listConsumers({}).find((c) => c.id === ct.consumer_id).last_sent_at, /^\d{4}-\d{2}-\d{2}/);
  const cl = db.listClaims({}).find((c) => c.id === id);
  assert.equal(cl.status, 'sent'); assert.ok(cl.sent_at);
  assert.equal(db.listSends()[0].sender, 'out@gbu.ru');
  assert.throws(() => db.recordSend(id, 'x@y.ru', ''), /подтверждения|отправлял/);
});

test('отправка в очереди Outlook тоже считается и блокирует повтор', () => {
  const db = new AppDatabase(':memory:');
  db.applyPlan(plan(rows), 'f.xlsx');
  const id = db.createClaimsBulk([db.listAllContracts().find((c) => c.debt > 0).id]).created[0];
  db.markPreviewed(id); db.approveClaim(id);
  db.recordSend(id, 'x@y.ru', '', 'queued', 'в Исходящих');
  assert.equal(db.sentCount(), 1);
  assert.equal(db.getClaim(id).status, 'sent');
});

test('массовое подтверждение: без просмотра, отправленные и уже подтверждённые пропускаются', () => {
  const db = new AppDatabase(':memory:');
  db.applyPlan(plan(rows), 'f.xlsx');
  const ids = db.createClaimsBulk(db.listAllContracts().filter((c) => c.debt > 0).map((c) => c.id)).created;
  assert.ok(ids.length >= 3);
  db.markPreviewed(ids[0]); db.approveClaim(ids[0]); db.recordSend(ids[0], 'a@b.ru', '');
  const r = db.approveClaimsBulk(ids);
  assert.equal(r.approved.length, ids.length - 1);
  assert.equal(r.skipped, 1);
  for (const id of r.approved) { const c = db.getClaim(id); assert.equal(c.status, 'approved'); assert.ok(c.previewed_at && c.approved_at); }
  assert.equal(db.getClaim(ids[0]).status, 'sent');
  assert.equal(db.approveClaimsBulk(ids).approved.length, 0);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { Database, SEND_STATUS } = require('../src/db/database');
const { buildRegistry, buildServiceGroups } = require('../src/core/claimsRegistry');

const head = ['Район', 'Адрес', 'Название организации', 'КП', 'Номер договора', 'Открыт/Закрыт', 'ID_DOG', 'NAME_USL', 'PERIODS', 'REST1', 'x', 'y', 'z', 'w', 'итого пени1'];
const row = (usl, rest, pen) => ['Арбат', 'ул. А', 'Иванов', 1, 'Д-1', 'Открыт', 10, usl, '01.2026', rest, '', '', '', '', pen];
const sheet1 = [head, row('Отопление', 100, 5), row('Вода', 50, 2)];
const reference = [['Район', 'АО', 'NAME_GBU'], ['Арбат', 'ЦАО', 'ГБУ Арбат']];

function setup() {
  const db = Database.open(':memory:', DatabaseSync);
  const registry = buildRegistry({ sheet1, reference, today: new Date(2026, 11, 2) });
  registry.rows[0].EMAIL = 'Ivanov@Mail.ru';
  const batchId = db.saveRegistry({ sourceFile: 't.xlsx', registry, groups: buildServiceGroups(sheet1) });
  return { db, batchId };
}

test('загрузка реестра создаёт карточку, e-mail, претензию и услуги', () => {
  const { db, batchId } = setup();
  const [c] = db.searchConsumers('Иванов');
  const card = db.getConsumer(c.id);
  assert.equal(card.ao, 'ЦАО');
  assert.equal(card.emails[0].email, 'ivanov@mail.ru');
  assert.equal(card.claims.length, 1);
  assert.equal(db.all('SELECT * FROM claim_services').length, 2);
  assert.equal(db.claimsReadyToSend(batchId).length, 1);
});

test('повторная загрузка не затирает e-mail и заметки карточки', () => {
  const { db } = setup();
  const [c] = db.searchConsumers('Иванов');
  db.updateConsumer(c.id, { notes: 'звонить после 18:00', phone: '+7 900' });
  const registry = buildRegistry({ sheet1, reference });
  db.saveRegistry({ sourceFile: 't2.xlsx', registry, groups: null });
  const card = db.getConsumer(c.id);
  assert.equal(card.notes, 'звонить после 18:00');
  assert.equal(card.emails.length, 1);
  assert.equal(card.claims.length, 2);
  assert.equal(db.searchConsumers('').length, 1);
});

test('защита от повторной отправки', () => {
  const { db, batchId } = setup();
  const [claim] = db.claimsReadyToSend(batchId);
  const first = db.beginSend(claim.id, 'box@x.ru', 'ivanov@mail.ru');
  assert.ok(first.ok);
  const second = db.beginSend(claim.id, 'box@x.ru', 'ivanov@mail.ru');
  assert.equal(second.ok, false);
  assert.equal(db.claimsReadyToSend(batchId).length, 0);
  db.markSent(first.sendId);
  assert.deepEqual(db.pendingDeliveryClaimIds(), [claim.id]);
  assert.equal(db.markDelivered(claim.id), 1);
  assert.equal(db.get('SELECT status FROM sends').status, SEND_STATUS.DELIVERED);
  assert.equal(db.beginSend(claim.id, 'b', 'e').ok, false); // доставленное повторно не отправить
});

test('недоставка сохраняет причину; повтор только по явному разрешению', () => {
  const { db, batchId } = setup();
  const [claim] = db.claimsReadyToSend(batchId);
  const s = db.beginSend(claim.id, 'box@x.ru', 'a@b.ru');
  db.markSent(s.sendId);
  db.markDeliveryFailed(claim.id, 'Почтовый ящик не найден');
  assert.equal(db.get('SELECT error_reason FROM sends').error_reason, 'Почтовый ящик не найден');
  db.allowResend(claim.id);
  assert.ok(db.beginSend(claim.id, 'box@x.ru', 'a@b.ru').ok);
});

test('прерванные операции помечаются после перезапуска', () => {
  const { db } = setup();
  const op = db.startOperation('word', 1, 10);
  db.updateOperation(op, { processed: 4, succeeded: 4 });
  db.markInterruptedOperations();
  const r = db.get('SELECT status, processed FROM operations WHERE id = ?', op);
  assert.equal(r.status, 'interrupted');
  assert.equal(r.processed, 4);
});

test('ящики отправителя: список и последний использованный', () => {
  const { db } = setup();
  db.addMailbox(' A@B.ru ');
  db.setLastMailbox('c@d.ru');
  assert.equal(db.getLastMailbox(), 'c@d.ru');
  assert.equal(db.listMailboxes().length, 2);
  assert.throws(() => db.addMailbox('abc'));
});

// ---------- шаблоны ----------
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../src/main/templateStore');
const docx = (text) => Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from(text)]);

test('шаблоны: сохранение, подбор по правилам макроса, замена, удаление', () => {
  const { db } = setup();
  db.saveTemplate({ ao: 'ЦАО', fileName: 'Арбат.docx', content: docx('a') });
  db.saveTemplate({ ao: 'ЦАО', fileName: 'Хамовники бланк.docx', content: docx('h') });
  db.saveTemplate({ ao: 'ЦАО', subfolder: 'Тверской район', fileName: 'бланк Тверской.docx', content: docx('t') });

  assert.equal(db.listTemplates().length, 3);
  assert.equal(db.findTemplateFor('ЦАО', 'Арбат').content.toString().slice(-1), 'a');
  assert.equal(db.findTemplateFor('ЦАО', 'Хамовники').fileName, 'Хамовники бланк.docx');
  assert.equal(db.findTemplateFor('ЦАО', 'Тверской').fileName, 'бланк Тверской.docx');
  assert.equal(db.findTemplateFor('САО', 'Арбат'), null);

  const first = db.listTemplates()[0];
  const again = db.saveTemplate({ ao: first.ao, subfolder: first.subfolder, fileName: first.fileName, content: docx('новый') });
  assert.equal(again.replaced, true);
  assert.equal(db.listTemplates().length, 3);

  assert.throws(() => db.saveTemplate({ ao: 'ЦАО', fileName: 'x.docx', content: Buffer.from('просто текст') }));
  assert.equal(db.deleteTemplate(first.id), true);
  assert.equal(db.listTemplates().length, 2);
});

test('шаблоны: импорт папки, правка и сохранение обратно в базу', () => {
  const { db } = setup();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tplroot-'));
  fs.mkdirSync(path.join(root, 'ЦАО'), { recursive: true });
  fs.writeFileSync(path.join(root, 'ЦАО', 'Арбат.docx'), docx('v1'));
  fs.writeFileSync(path.join(root, 'ЦАО', '~$Арбат.docx'), 'временный файл Word');

  const res = store.importFolder(db, root);
  assert.deepEqual([res.added, res.replaced, res.failed.length], [1, 0, 0]);

  const [t] = db.listTemplates();
  const file = store.exportForEdit(db, t.id);
  fs.writeFileSync(file, docx('v2'));
  store.saveEdited(db, t.id, file);
  assert.equal(db.getTemplate(t.id).content.toString().slice(-2), 'v2');

  assert.equal(store.importFolder(db, root).replaced, 1); // повторный импорт заменяет, не дублирует
  assert.equal(db.listTemplates().length, 1);
});

test('каждая загрузка реестра сохраняется отдельной партией', () => {
  const { db } = setup();
  const registry = buildRegistry({ sheet1, reference });
  db.saveRegistry({ sourceFile: 'второй.xlsx', registry, groups: buildServiceGroups(sheet1) });
  const batches = db.all('SELECT source_file, rows_total FROM batches ORDER BY id');
  assert.deepEqual(batches.map((b) => b.source_file), ['t.xlsx', 'второй.xlsx']);
  assert.equal(db.all('SELECT * FROM claims').length, 2);
  assert.equal(db.all('SELECT * FROM consumers').length, 1);
});

// ---------- защита от повторной отправки потребителю ----------
function twoBatches() {
  const { db, batchId } = setup();
  const [c1] = db.claimsReadyToSend(batchId);
  const s = db.beginSend(c1.id, 'box@x.ru', 'ivanov@mail.ru');
  db.markSent(s.sendId);
  const registry = buildRegistry({ sheet1, reference });
  const batch2 = db.saveRegistry({ sourceFile: 'новый.xlsx', registry, groups: buildServiceGroups(sheet1) });
  return { db, c1, batch2 };
}

test('защита: новая претензия тому же потребителю не попадает в рассылку', () => {
  const { db, batch2 } = twoBatches();
  assert.equal(db.claimsReadyToSend(batch2).length, 0);
  const blocked = db.claimsBlockedByPriorSend(batch2);
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].toEmail, 'ivanov@mail.ru');
  const [claim] = db.all('SELECT id FROM claims WHERE batch_id = ?', batch2);
  const r = db.beginSend(claim.id, 'box@x.ru', 'ivanov@mail.ru');
  assert.equal(r.ok, false);
  assert.equal(r.blocked, true);
});

test('защиту можно снять для выбранной претензии или отключить целиком', () => {
  const { db, batch2 } = twoBatches();
  const [claim] = db.all('SELECT id FROM claims WHERE batch_id = ?', batch2);
  db.setProtectionOverride([claim.id], true);
  assert.equal(db.claimsReadyToSend(batch2).length, 1);
  assert.ok(db.beginSend(claim.id, 'box@x.ru', 'ivanov@mail.ru').ok);

  const t = twoBatches();
  t.db.setRepeatProtection(false);
  assert.equal(t.db.claimsReadyToSend(t.batch2).length, 1);
  t.db.setRepeatProtection(true);
  assert.equal(t.db.claimsReadyToSend(t.batch2).length, 0);
});

test('защита не срабатывает, если прежняя отправка не дошла', () => {
  const { db, c1, batch2 } = twoBatches();
  db.markDeliveryFailed(c1.id, 'Почтовый ящик не найден');
  assert.equal(db.claimsReadyToSend(batch2).length, 1);
});

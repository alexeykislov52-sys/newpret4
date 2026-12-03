'use strict';
// Слой доступа к SQLite. Драйвер передаётся снаружи:
//   приложение - better-sqlite3, тесты - встроенный node:sqlite (одинаковый API prepare/run/get/all).
const { SCHEMA_SQL, SCHEMA_VERSION } = require('./schema');
const { cleanEmail, makeJoinKey, normKey, keyPart } = require('../core/utils');
const { matchTemplate } = require('../core/templateManager');

const SEND_STATUS = {
  QUEUED: 'queued',          // передача Outlook начата, повтор заблокирован
  SENT: 'sent',              // «Отправка выполнена. Проверяется доставка...»
  DELIVERED: 'delivered',    // «Отправлено»
  FAILED: 'failed',          // «Ошибка при доставке»
  SEND_ERROR: 'send_error',  // «Сбой при отправке»
};

const num = (v) => (typeof v === 'bigint' ? Number(v) : v);

class Database {
  constructor(driver) {
    this.db = driver;
  }

  static open(file, DriverClass) {
    const driver = new DriverClass(file);
    const d = new Database(driver);
    d.migrate();
    d.markInterruptedOperations();
    return d;
  }

  migrate() {
    this.db.exec('PRAGMA foreign_keys = ON;');
    const row = this.db.prepare('PRAGMA user_version').get();
    const current = row ? row.user_version : 0;
    if (current < SCHEMA_VERSION) {
      // База версии 1: добавить столбец, которого там нет (у новой базы таблицы ещё нет - ошибка игнорируется)
      try { this.db.exec("ALTER TABLE batches ADD COLUMN warnings TEXT NOT NULL DEFAULT ''"); } catch { /* новая база */ }
      try { this.db.exec('ALTER TABLE claims ADD COLUMN protection_override INTEGER NOT NULL DEFAULT 0'); } catch { /* новая база */ }
      this.db.exec(SCHEMA_SQL);
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
    }
  }

  tx(fn) {
    this.db.exec('BEGIN');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  run(sql, ...p) { const r = this.db.prepare(sql).run(...p); return { id: num(r.lastInsertRowid), changes: num(r.changes) }; }
  get(sql, ...p) { return this.db.prepare(sql).get(...p); }
  all(sql, ...p) { return this.db.prepare(sql).all(...p); }

  // ---------- настройки ----------
  getSetting(key, fallback = '') {
    const r = this.get('SELECT value FROM settings WHERE key = ?', key);
    return r ? r.value : fallback;
  }
  setSetting(key, value) {
    this.run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value));
  }

  // ---------- почтовые ящики отправителя ----------
  addMailbox(address) {
    const a = cleanEmail(address);
    if (!a.includes('@') || !a.includes('.')) throw new Error('Введите корректный адрес электронной почты.');
    const r = this.run('INSERT OR IGNORE INTO mailboxes(address) VALUES(?)', a);
    return { address: a, added: r.changes > 0 };
  }
  listMailboxes() { return this.all('SELECT address, last_used FROM mailboxes ORDER BY address'); }
  setLastMailbox(address) {
    const a = cleanEmail(address);
    this.addMailbox(a);
    this.run('UPDATE mailboxes SET last_used = 0');
    this.run('UPDATE mailboxes SET last_used = 1 WHERE address = ?', a);
  }
  getLastMailbox() {
    const r = this.get('SELECT address FROM mailboxes WHERE last_used = 1');
    return r ? r.address : '';
  }

  // ---------- карточка потребителя ----------
  upsertConsumerFromRegistry(row) {
    const kp = keyPart(row.KP_NOM);
    const dog = keyPart(row.DOG_NAB);
    const id = keyPart(row.ID_DOG);
    const found = this.get('SELECT id FROM consumers WHERE kp = ? AND dog_nab = ? AND id_dog = ?', kp, dog, id);
    const vals = [String(row.NAME_POTREB ?? ''), String(row.TERR_NAME ?? ''), String(row['АО'] ?? ''),
      String(row['Район'] ?? ''), String(row.NAME_GBU ?? ''), String(row['Открыт/Закрыт'] ?? '')];
    if (found) {
      // Данные из реестра обновляют справочные поля; телефон, контакт, заметки и e-mail остаются
      this.run(`UPDATE consumers SET name=?, address=?, ao=?, district=?, gbu=?, contract_state=?,
                updated_at=datetime('now') WHERE id=?`, ...vals, found.id);
      return found.id;
    }
    return this.run(`INSERT INTO consumers(kp, dog_nab, id_dog, name, address, ao, district, gbu, contract_state)
                     VALUES(?,?,?,?,?,?,?,?,?)`, kp, dog, id, ...vals).id;
  }

  addConsumerEmail(consumerId, email, comment = '') {
    const e = cleanEmail(email);
    if (!e) return false;
    const has = this.get('SELECT COUNT(*) AS n FROM consumer_emails WHERE consumer_id = ?', consumerId).n;
    const r = this.run('INSERT OR IGNORE INTO consumer_emails(consumer_id, email, is_primary, comment) VALUES(?,?,?,?)',
      consumerId, e, has === 0 ? 1 : 0, comment);
    return r.changes > 0;
  }

  setConsumerEmails(consumerId, emails) {
    // emails: [{ email, is_primary, comment }]
    this.tx(() => {
      this.run('DELETE FROM consumer_emails WHERE consumer_id = ?', consumerId);
      let primarySet = false;
      emails.forEach((e, i) => {
        const addr = cleanEmail(e.email);
        if (!addr) return;
        const primary = e.is_primary && !primarySet ? 1 : 0;
        if (primary) primarySet = true;
        this.run('INSERT OR IGNORE INTO consumer_emails(consumer_id, email, is_primary, comment) VALUES(?,?,?,?)',
          consumerId, addr, primary, e.comment || '');
        if (i === emails.length - 1 && !primarySet) {
          this.run(`UPDATE consumer_emails SET is_primary = 1 WHERE id = (SELECT MIN(id) FROM consumer_emails WHERE consumer_id = ?)`, consumerId);
        }
      });
    });
  }

  updateConsumer(id, fields) {
    const allowed = ['name', 'address', 'ao', 'district', 'gbu', 'contract_state', 'phone', 'contact', 'notes'];
    const keys = Object.keys(fields).filter((k) => allowed.includes(k));
    if (!keys.length) return;
    const set = keys.map((k) => `${k} = ?`).join(', ');
    this.run(`UPDATE consumers SET ${set}, updated_at = datetime('now') WHERE id = ?`, ...keys.map((k) => String(fields[k])), id);
  }

  getConsumer(id) {
    const c = this.get('SELECT * FROM consumers WHERE id = ?', id);
    if (!c) return null;
    c.emails = this.all('SELECT email, is_primary, comment FROM consumer_emails WHERE consumer_id = ? ORDER BY is_primary DESC, id', id);
    c.claims = this.all(`SELECT c.id, c.pret_nom, c.pret_date, c.total, c.word_status, c.pdf_status,
        (SELECT status FROM sends s WHERE s.claim_id = c.id ORDER BY s.id DESC LIMIT 1) AS send_status,
        (SELECT sent_at FROM sends s WHERE s.claim_id = c.id ORDER BY s.id DESC LIMIT 1) AS sent_at
      FROM claims c WHERE c.consumer_id = ? ORDER BY c.id DESC`, id);
    return c;
  }

  searchConsumers(q = '') {
    const like = `%${q}%`;
    return this.all(`SELECT id, kp, dog_nab, id_dog, name, address, ao, district FROM consumers
      WHERE name LIKE ? OR kp LIKE ? OR dog_nab LIKE ? OR id_dog LIKE ? OR address LIKE ?
      ORDER BY name LIMIT 500`, like, like, like, like, like);
  }

  primaryEmail(consumerId) {
    const r = this.get('SELECT email FROM consumer_emails WHERE consumer_id = ? ORDER BY is_primary DESC, id LIMIT 1', consumerId);
    return r ? r.email : '';
  }

  // ---------- загрузка реестра ----------
  // registry: результат buildRegistry; groups: результат buildServiceGroups (может быть null)
  saveRegistry({ sourceFile, registry, groups }) {
    return this.tx(() => {
      const batchId = this.run(
        'INSERT INTO batches(source_file, rows_total, missing_ref, excluded, duplicates, warnings) VALUES(?,?,?,?,?,?)',
        sourceFile || '', registry.rows.length, registry.missingRefCount, registry.excludedCount, registry.duplicatesRemoved,
        (registry.warnings || []).join('\n')).id;

      for (const row of registry.rows) {
        const consumerId = this.upsertConsumerFromRegistry(row);
        if (row.EMAIL) this.addConsumerEmail(consumerId, row.EMAIL);

        const date = row.PRET_DATE instanceof Date ? row.PRET_DATE.toISOString().slice(0, 10) : String(row.PRET_DATE);
        const claimId = this.run(`INSERT INTO claims(batch_id, consumer_id, pret_nom, pret_date, rest, penalty, total, fields_json)
          VALUES(?,?,?,?,?,?,?,?)`, batchId, consumerId, row.PRET_NOM, date, row.REST, row['итого пени'], row['Итого'],
          JSON.stringify(row)).id;

        if (groups) {
          const key = makeJoinKey(row.KP_NOM, row.DOG_NAB, row.ID_DOG);
          const list = key ? groups.get(normKey(key)) || [] : [];
          list.forEach((s, i) => this.run(
            'INSERT INTO claim_services(claim_id, position, name_usl, period, rest, penalty) VALUES(?,?,?,?,?,?)',
            claimId, i + 1, String(s.name ?? ''), s.period instanceof Date ? s.period.toISOString().slice(0, 10) : String(s.period ?? ''),
            typeof s.rest === 'number' ? s.rest : 0, typeof s.penalty === 'number' ? s.penalty : 0));
        }
      }
      return batchId;
    });
  }

  // ---------- статусы формирования ----------
  setWordStatus(claimId, status, filePath = '') {
    this.run('UPDATE claims SET word_status = ?, word_path = CASE WHEN ? <> \'\' THEN ? ELSE word_path END WHERE id = ?', status, filePath, filePath, claimId);
  }
  setPdfStatus(claimId, status, filePath = '') {
    this.run('UPDATE claims SET pdf_status = ?, pdf_path = CASE WHEN ? <> \'\' THEN ? ELSE pdf_path END WHERE id = ?', status, filePath, filePath, claimId);
  }
  resetWordStatuses(batchId) { // СброситьСтатусыФормирования
    this.run("UPDATE claims SET word_status = '' WHERE batch_id = ?", batchId);
  }

  // ---------- отправка и доставка ----------
  // ---- защита от повторной отправки потребителю ----
  // Включена по умолчанию. Отключается переключателем или снимается для отдельных претензий.
  isRepeatProtectionEnabled() { return this.getSetting('repeat_send_protection', '1') === '1'; }
  setRepeatProtection(enabled) { this.setSetting('repeat_send_protection', enabled ? '1' : '0'); }
  setProtectionOverride(claimIds, value = true) {
    this.tx(() => claimIds.forEach((id) => this.run('UPDATE claims SET protection_override = ? WHERE id = ?', value ? 1 : 0, id)));
  }

  // Прежняя отправка этому потребителю по другой претензии (ожидает, отправлена или доставлена)
  priorSendForConsumer(consumerId, exceptClaimId) {
    return this.get(`SELECT s.claim_id AS priorClaimId, s.status, s.to_email AS toEmail, COALESCE(s.sent_at, s.created_at) AS at
      FROM sends s JOIN claims c ON c.id = s.claim_id
      WHERE c.consumer_id = ? AND s.claim_id <> ? AND s.status IN ('queued','sent','delivered')
      ORDER BY s.id DESC LIMIT 1`, consumerId, exceptClaimId) || null;
  }
  // Заблокирована ли претензия защитой; возвращает описание причины или null
  repeatSendBlock(claim) {
    if (!this.isRepeatProtectionEnabled() || claim.protection_override) return null;
    return this.priorSendForConsumer(claim.consumer_id, claim.id);
  }

  // Претензии партии, готовые к отправке: у самой претензии не было отправок (как «пустой статус» в макросе)
  // и нет блокировки по прежней отправке потребителю
  claimsReadyToSend(batchId) {
    return this.all(`SELECT c.* FROM claims c
      WHERE c.batch_id = ? AND NOT EXISTS (SELECT 1 FROM sends s WHERE s.claim_id = c.id)
      ORDER BY c.id`, batchId).filter((c) => !this.repeatSendBlock(c));
  }
  // Претензии партии, остановленные защитой: для показа пользователю и снятия защиты
  claimsBlockedByPriorSend(batchId) {
    const out = [];
    for (const c of this.all(`SELECT c.*, cs.name AS consumerName FROM claims c JOIN consumers cs ON cs.id = c.consumer_id
        WHERE c.batch_id = ? AND NOT EXISTS (SELECT 1 FROM sends s WHERE s.claim_id = c.id) ORDER BY c.id`, batchId)) {
      const prior = this.repeatSendBlock(c);
      if (prior) out.push({ claimId: c.id, consumerId: c.consumer_id, consumerName: c.consumerName, ...prior });
    }
    return out;
  }

  // Ставит блокировку ПЕРЕД отправкой. Уникальный индекс не даст создать вторую активную отправку.
  beginSend(claimId, mailbox, toEmail) {
    const claim = this.get('SELECT * FROM claims WHERE id = ?', claimId);
    if (!claim) return { ok: false, reason: 'Претензия не найдена.' };
    const prior = this.repeatSendBlock(claim);
    if (prior) {
      return { ok: false, blocked: true, reason: `Этому потребителю уже направлялась претензия (${prior.at}, ${prior.toEmail}). ` +
        'Снимите защиту, чтобы отправить повторно.' };
    }
    try {
      return { ok: true, sendId: this.run('INSERT INTO sends(claim_id, mailbox, to_email, status) VALUES(?,?,?,?)',
        claimId, mailbox, toEmail, SEND_STATUS.QUEUED).id };
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message))) return { ok: false, reason: 'Претензия уже отправлялась или отправляется.' };
      throw e;
    }
  }
  markSent(sendId) { this.run("UPDATE sends SET status = ?, sent_at = datetime('now') WHERE id = ?", SEND_STATUS.SENT, sendId); }
  markSendError(claimId, mailbox, toEmail, reason) {
    return this.run('INSERT INTO sends(claim_id, mailbox, to_email, status, error_reason) VALUES(?,?,?,?,?)',
      claimId, mailbox, toEmail || '', SEND_STATUS.SEND_ERROR, reason).id;
  }
  markDelivered(claimId) {
    return this.run("UPDATE sends SET status = ?, delivered_at = datetime('now') WHERE claim_id = ? AND status = ?",
      SEND_STATUS.DELIVERED, claimId, SEND_STATUS.SENT).changes;
  }
  markDeliveryFailed(claimId, reason) {
    return this.run('UPDATE sends SET status = ?, error_reason = ? WHERE claim_id = ? AND status = ?',
      SEND_STATUS.FAILED, reason, claimId, SEND_STATUS.SENT).changes;
  }
  pendingDeliveryClaimIds() {
    return this.all('SELECT DISTINCT claim_id FROM sends WHERE status = ?', SEND_STATUS.SENT).map((r) => r.claim_id);
  }
  // Явное действие пользователя: разрешить повторную отправку (архивирует прежнюю запись)
  allowResend(claimId) {
    this.run("UPDATE sends SET status = 'cancelled' WHERE claim_id = ? AND status IN ('queued','failed','send_error')", claimId);
  }

  // ---------- шаблоны Word ----------
  // Список без содержимого
  listTemplates() {
    return this.all('SELECT id, ao, subfolder, file_name AS fileName, size, updated_at FROM templates ORDER BY ao, subfolder, file_name');
  }
  getTemplate(id) {
    const t = this.get('SELECT id, ao, subfolder, file_name AS fileName, content, size, updated_at FROM templates WHERE id = ?', id);
    if (t) t.content = Buffer.from(t.content);
    return t || null;
  }
  // Добавить или заменить шаблон с тем же АО, подпапкой и именем файла
  saveTemplate({ ao, subfolder = '', fileName, content }) {
    if (!ao || !fileName) throw new Error('Для шаблона нужно указать округ и имя файла.');
    const buf = Buffer.from(content);
    if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
      if (!/\.doc$/i.test(fileName)) throw new Error('Файл не похож на документ Word (.docx).');
    }
    const found = this.get('SELECT id FROM templates WHERE ao = ? AND subfolder = ? AND file_name = ?', ao, subfolder, fileName);
    if (found) {
      this.run("UPDATE templates SET content = ?, size = ?, updated_at = datetime('now') WHERE id = ?", buf, buf.length, found.id);
      return { id: found.id, replaced: true };
    }
    return { id: this.run('INSERT INTO templates(ao, subfolder, file_name, content, size) VALUES(?,?,?,?,?)',
      ao, subfolder, fileName, buf, buf.length).id, replaced: false };
  }
  // Заменить содержимое (после правки в Word)
  replaceTemplateContent(id, content) {
    const buf = Buffer.from(content);
    return this.run("UPDATE templates SET content = ?, size = ?, updated_at = datetime('now') WHERE id = ?", buf, buf.length, id).changes > 0;
  }
  // Изменить привязку: округ, подпапка, имя файла (по имени ищется район)
  updateTemplateMeta(id, { ao, subfolder, fileName }) {
    const cur = this.get('SELECT ao, subfolder, file_name FROM templates WHERE id = ?', id);
    if (!cur) return false;
    this.run("UPDATE templates SET ao = ?, subfolder = ?, file_name = ?, updated_at = datetime('now') WHERE id = ?",
      ao ?? cur.ao, subfolder ?? cur.subfolder, fileName ?? cur.file_name, id);
    return true;
  }
  // Только явное действие пользователя
  deleteTemplate(id) { return this.run('DELETE FROM templates WHERE id = ?', id).changes > 0; }
  // Подбор шаблона для АО и района по правилам макроса; содержимое возвращается вместе с записью
  findTemplateFor(ao, district) {
    const hit = matchTemplate(this.listTemplates(), ao, district);
    return hit ? this.getTemplate(hit.id) : null;
  }

  // ---------- длительные операции и журнал ----------
  startOperation(kind, batchId, total) {
    return this.run("INSERT INTO operations(kind, status, batch_id, total) VALUES(?, 'running', ?, ?)", kind, batchId ?? null, total).id;
  }
  updateOperation(id, { processed, succeeded, failed, status, message }) {
    this.run(`UPDATE operations SET processed = COALESCE(?, processed), succeeded = COALESCE(?, succeeded),
      failed = COALESCE(?, failed), status = COALESCE(?, status), message = COALESCE(?, message),
      finished_at = CASE WHEN COALESCE(?, status) IN ('done','error') THEN datetime('now') ELSE finished_at END
      WHERE id = ?`, processed ?? null, succeeded ?? null, failed ?? null, status ?? null, message ?? null, status ?? null, id);
  }
  // После аварийного завершения «running» превращается в «interrupted»
  markInterruptedOperations() {
    this.run("UPDATE operations SET status = 'interrupted' WHERE status = 'running'");
  }
  log(level, message, opId = null) { this.run('INSERT INTO log(level, op_id, message) VALUES(?,?,?)', level, opId, message); }
  recentLog(limit = 500) { return this.all('SELECT * FROM log ORDER BY id DESC LIMIT ?', limit); }
}

module.exports = { Database, SEND_STATUS };

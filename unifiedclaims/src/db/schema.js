'use strict';
// Схема локального хранилища. Версия фиксируется через PRAGMA user_version.
const SCHEMA_VERSION = 2;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mailboxes (
  id        INTEGER PRIMARY KEY,
  address   TEXT NOT NULL UNIQUE,
  last_used INTEGER NOT NULL DEFAULT 0
);

-- Карточка потребителя. Идентификатор: КП + номер договора + ID_DOG.
CREATE TABLE IF NOT EXISTS consumers (
  id          INTEGER PRIMARY KEY,
  kp          TEXT NOT NULL,
  dog_nab     TEXT NOT NULL,
  id_dog      TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  address     TEXT NOT NULL DEFAULT '',
  ao          TEXT NOT NULL DEFAULT '',
  district    TEXT NOT NULL DEFAULT '',
  gbu         TEXT NOT NULL DEFAULT '',
  contract_state TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  contact     TEXT NOT NULL DEFAULT '',
  notes       TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (kp, dog_nab, id_dog)
);

CREATE TABLE IF NOT EXISTS consumer_emails (
  id          INTEGER PRIMARY KEY,
  consumer_id INTEGER NOT NULL REFERENCES consumers(id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  is_primary  INTEGER NOT NULL DEFAULT 0,
  comment     TEXT NOT NULL DEFAULT '',
  UNIQUE (consumer_id, email)
);

-- Загрузка реестра из Excel
CREATE TABLE IF NOT EXISTS batches (
  id           INTEGER PRIMARY KEY,
  source_file  TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  rows_total   INTEGER NOT NULL DEFAULT 0,
  missing_ref  INTEGER NOT NULL DEFAULT 0,
  excluded     INTEGER NOT NULL DEFAULT 0,
  duplicates   INTEGER NOT NULL DEFAULT 0,
  warnings     TEXT NOT NULL DEFAULT ''
);

-- Претензия = строка реестра. id постоянный и используется в теме письма: [ID:CLM_<id>]
CREATE TABLE IF NOT EXISTS claims (
  id            INTEGER PRIMARY KEY,
  batch_id      INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  consumer_id   INTEGER NOT NULL REFERENCES consumers(id),
  pret_nom      INTEGER NOT NULL,
  pret_date     TEXT NOT NULL,
  rest          REAL NOT NULL DEFAULT 0,
  penalty       REAL NOT NULL DEFAULT 0,
  total         REAL NOT NULL DEFAULT 0,
  fields_json   TEXT NOT NULL,
  word_status   TEXT NOT NULL DEFAULT '',
  word_path     TEXT NOT NULL DEFAULT '',
  pdf_status    TEXT NOT NULL DEFAULT '',
  pdf_path      TEXT NOT NULL DEFAULT '',
  protection_override INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_claims_batch ON claims(batch_id);
CREATE INDEX IF NOT EXISTS ix_claims_consumer ON claims(consumer_id);

CREATE TABLE IF NOT EXISTS claim_services (
  id        INTEGER PRIMARY KEY,
  claim_id  INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  position  INTEGER NOT NULL,
  name_usl  TEXT NOT NULL DEFAULT '',
  period    TEXT NOT NULL DEFAULT '',
  rest      REAL NOT NULL DEFAULT 0,
  penalty   REAL NOT NULL DEFAULT 0
);

-- История отправок и доставки
CREATE TABLE IF NOT EXISTS sends (
  id            INTEGER PRIMARY KEY,
  claim_id      INTEGER NOT NULL REFERENCES claims(id),
  mailbox       TEXT NOT NULL,
  to_email      TEXT NOT NULL,
  status        TEXT NOT NULL,   -- queued | sent | delivered | failed | send_error
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at       TEXT,
  delivered_at  TEXT,
  error_reason  TEXT NOT NULL DEFAULT ''
);
-- Защита от повторной отправки: на претензию не более одной активной отправки
CREATE UNIQUE INDEX IF NOT EXISTS ux_sends_active
  ON sends(claim_id) WHERE status IN ('queued', 'sent', 'delivered');

-- Шаблоны Word хранятся в базе программы (содержимое файла - BLOB)
CREATE TABLE IF NOT EXISTS templates (
  id         INTEGER PRIMARY KEY,
  ao         TEXT NOT NULL,
  subfolder  TEXT NOT NULL DEFAULT '',
  file_name  TEXT NOT NULL,
  content    BLOB NOT NULL,
  size       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (ao, subfolder, file_name)
);

-- Длительные операции: прогресс сохраняется для паузы, продолжения и восстановления после сбоя
CREATE TABLE IF NOT EXISTS operations (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL,    -- registry | word | pdf | send | delivery
  status       TEXT NOT NULL,    -- running | paused | done | error | interrupted
  batch_id     INTEGER,
  total        INTEGER NOT NULL DEFAULT 0,
  processed    INTEGER NOT NULL DEFAULT 0,
  succeeded    INTEGER NOT NULL DEFAULT 0,
  failed       INTEGER NOT NULL DEFAULT 0,
  started_at   TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at  TEXT,
  message      TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS log (
  id      INTEGER PRIMARY KEY,
  ts      TEXT NOT NULL DEFAULT (datetime('now')),
  level   TEXT NOT NULL DEFAULT 'info',
  op_id   INTEGER,
  message TEXT NOT NULL
);
`;

module.exports = { SCHEMA_SQL, SCHEMA_VERSION };

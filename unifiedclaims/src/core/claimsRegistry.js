'use strict';
// Перенос логики СоздатьЛистДанные (формирование реестра) и BuildSheet1Groups.
// Модуль не зависит от Excel и Electron: на входе массивы строк (первая строка - заголовки).
const { cleanHeaderText, makeJoinKey, normKey, debtToNumber } = require('./utils');
const { sumInWords } = require('./sumInWords');

// Порядок и названия столбцов реестра - как на листе «Данные» в макросе
const REGISTRY_COLUMNS = [
  'АО', 'Район', 'NAME_GBU', 'TERR_NAME', 'DOG_NAB', 'NAME_POTREB', 'KP_NOM',
  'Открыт/Закрыт', 'ID_DOG', 'Итого', 'SUMM_ALLDOLG_NAME', 'REST', 'SUMM_DOLG_NAME',
  'итого пени', 'SUMM_PENI_NAME', 'PRET_DATE', 'PRET_NOM', 'EMAIL',
];

const SOURCE_REQUIRED = ['Район', 'Адрес', 'Название организации', 'КП', 'Номер договора', 'Открыт/Закрыт', 'ID_DOG'];
const REF_REQUIRED = ['Район', 'АО', 'NAME_GBU'];

// FindHeaderColumn: индекс столбца (с 0) или -1
function findHeaderColumn(headerRow, name) {
  const target = cleanHeaderText(name);
  for (let c = 0; c < headerRow.length; c++) {
    if (cleanHeaderText(headerRow[c]) === target) return c;
  }
  return -1;
}

// Буква столбца Excel (A, B, ..., AA) -> индекс с 0
function letterToIndex(letter) {
  let n = 0;
  for (const ch of letter.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// Столбец задаётся буквой (как в макросе: J и O) или названием заголовка
function resolveColumn(headerRow, spec) {
  if (/^[A-Za-z]{1,3}$/.test(spec) && findHeaderColumn(headerRow, spec) === -1) return letterToIndex(spec);
  return findHeaderColumn(headerRow, spec);
}

const isBlank = (v) => v === null || v === undefined || v === '';
const text = (v) => (isBlank(v) || v instanceof Error ? '' : String(v));

// Последняя строка, непустая в столбце A (аналог End(xlUp))
function lastRowByColumn(rows, col) {
  for (let i = rows.length - 1; i >= 1; i--) if (!isBlank(rows[i][col])) return i;
  return 0;
}

function removeCaseInsensitive(s, sub) {
  const re = new RegExp(sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  return s.replace(re, '');
}

// Excel RemoveDuplicates: сравнение без учёта регистра
function rowSignature(vals) {
  return vals.map((v) => (v instanceof Date ? v.toISOString() : String(v ?? '').toLowerCase())).join('\u0001');
}

/**
 * options: {
 *   sheet1: any[][], reference: any[][],
 *   debtColumn: 'J', penaltyColumn: 'O'  // как в макросе; можно указать заголовок
 *   today: Date
 * }
 * Возвращает { columns, rows, missingRefCount, excludedCount, duplicatesRemoved }
 */
function buildRegistry(options) {
  const { sheet1, reference, debtColumn = 'J', penaltyColumn = 'O', today = new Date() } = options;

  if (!reference || reference.length < 2) throw new Error('На листе «Справочник» нет данных.');
  const refHead = reference[0];
  const refCols = REF_REQUIRED.map((n) => findHeaderColumn(refHead, n));
  if (refCols.some((c) => c === -1)) throw new Error('На листе «Справочник» должны быть столбцы: Район, АО, NAME_GBU.');
  const [refDistrict, refAo, refGbu] = refCols;

  // Индекс справочника: ключ - Район; побеждает первая запись (как refIndex.Exists)
  const refIndex = new Map();
  for (let i = 1; i < reference.length; i++) {
    const key = cleanHeaderText(text(reference[i][refDistrict]));
    if (key !== '' && !refIndex.has(key)) refIndex.set(key, reference[i]);
  }

  if (!sheet1 || sheet1.length < 2) throw new Error('На листе Sheet1 нет данных для обработки.');
  const head = sheet1[0];
  const cols = SOURCE_REQUIRED.map((n) => findHeaderColumn(head, n));
  if (cols.some((c) => c === -1)) {
    throw new Error('На листе Sheet1 не найдены обязательные столбцы:\n' + SOURCE_REQUIRED.join(', ') + '.');
  }
  const [cRayon, cAdres, cName, cKP, cDog, cStatus, cId] = cols;

  const cDebt = resolveColumn(head, debtColumn);
  const cPenalty = resolveColumn(head, penaltyColumn);
  if (cDebt === -1 || cPenalty === -1) throw new Error('На листе Sheet1 не найдены столбцы сумм долга и пени.');

  const lastRow = lastRowByColumn(sheet1, 0);
  let missingRefCount = 0;
  let excludedCount = 0;
  const rows = [];

  for (let r = 1; r <= lastRow; r++) {
    const src = sheet1[r] || [];
    const nameValue = text(src[cName]);
    const ref = refIndex.get(cleanHeaderText(text(src[cRayon])));
    const ao = ref ? text(ref[refAo]) : '';
    const gbu = ref ? text(ref[refGbu]) : '';

    if (ao.trim() === '' || gbu.trim() === '') missingRefCount++; // считается до исключений, как в VBA

    if (nameValue.trim().toLowerCase().startsWith('департамент городского имущества')) {
      excludedCount++;
      continue;
    }

    rows.push({
      'АО': ao,
      'Район': src[cRayon] ?? '',
      'NAME_GBU': gbu,
      'TERR_NAME': src[cAdres] ?? '',
      'DOG_NAB': text(src[cDog]),
      'NAME_POTREB': removeCaseInsensitive(removeCaseInsensitive(nameValue, 'Физическое лицо '), 'Физ.лицо '),
      'KP_NOM': src[cKP] ?? '',
      'Открыт/Закрыт': src[cStatus] ?? '',
      'ID_DOG': src[cId] ?? '',
    });
  }

  if (rows.length === 0) throw new Error('После обработки на листе Данные нет строк.');

  // RemoveDuplicates по столбцам A:I
  const seen = new Set();
  const unique = [];
  for (const row of rows) {
    const sig = rowSignature(REGISTRY_COLUMNS.slice(0, 9).map((k) => row[k]));
    if (!seen.has(sig)) { seen.add(sig); unique.push(row); }
  }
  const duplicatesRemoved = rows.length - unique.length;

  // СЦЕПКА по Sheet1: СЦЕПИТЬ(КП; Номер договора; ID_DOG), СУММЕСЛИ суммирует только числа
  const concat = (a, b, c) => normKey(text(a) + text(b) + text(c));
  const debtByKey = new Map();
  const penaltyByKey = new Map();
  for (let r = 1; r <= lastRow; r++) {
    const src = sheet1[r] || [];
    const key = concat(src[cKP], src[cDog], src[cId]);
    if (typeof src[cDebt] === 'number') debtByKey.set(key, (debtByKey.get(key) || 0) + src[cDebt]);
    if (typeof src[cPenalty] === 'number') penaltyByKey.set(key, (penaltyByKey.get(key) || 0) + src[cPenalty]);
  }

  unique.forEach((row, idx) => {
    const key = concat(row.KP_NOM, row.DOG_NAB, row.ID_DOG);
    const rest = debtByKey.get(key) || 0;
    const penalty = penaltyByKey.get(key) || 0;
    const total = rest + penalty;
    row['REST'] = rest;
    row['итого пени'] = penalty;
    row['Итого'] = total;
    row['SUMM_ALLDOLG_NAME'] = sumInWords(total);
    row['SUMM_DOLG_NAME'] = sumInWords(rest);
    row['SUMM_PENI_NAME'] = sumInWords(penalty);
    row['PRET_DATE'] = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    row['PRET_NOM'] = idx + 1;
    row['EMAIL'] = '';
  });

  const warnings = checkDebtColumns(sheet1, head, concat, cKP, cDog, cId, debtByKey, penaltyByKey);
  return { columns: REGISTRY_COLUMNS, rows: unique, missingRefCount, excludedCount, duplicatesRemoved, warnings };
}


// Сверка: суммы по столбцам реестра (J, O) и по столбцам таблицы Word (REST1, «итого пени1»).
// Если они расходятся, письмо и реестр покажут разные суммы - пользователь увидит предупреждение.
function checkDebtColumns(sheet1, head, concat, cKP, cDog, cId, debtByKey, penaltyByKey) {
  const cRest1 = findHeaderColumn(head, 'REST1');
  const cPen1 = findHeaderColumn(head, 'итого пени1');
  if (cRest1 === -1 || cPen1 === -1) return [];
  const rest1 = new Map();
  const pen1 = new Map();
  const last = lastRowByColumn(sheet1, 0);
  for (let r = 1; r <= last; r++) {
    const src = sheet1[r] || [];
    const key = concat(src[cKP], src[cDog], src[cId]);
    rest1.set(key, (rest1.get(key) || 0) + debtToNumber(src[cRest1]));
    pen1.set(key, (pen1.get(key) || 0) + debtToNumber(src[cPen1]));
  }
  const bad = [];
  for (const key of rest1.keys()) {
    const dRest = Math.abs((debtByKey.get(key) || 0) - rest1.get(key));
    const dPen = Math.abs((penaltyByKey.get(key) || 0) - pen1.get(key));
    if (dRest > 0.005 || dPen > 0.005) bad.push(key);
  }
  if (!bad.length) return [];
  return [`Суммы в столбцах реестра и в таблице письма расходятся по ${bad.length} договорам ` +
    `(например: ${bad.slice(0, 3).join('; ')}). Проверьте, какие столбцы Sheet1 содержат долг и пени.`];
}

// BuildSheet1Groups: услуги по ключу КП|Номер договора|ID_DOG для таблицы в Word
function buildServiceGroups(sheet1) {
  const head = sheet1[0] || [];
  const names = ['КП', 'Номер договора', 'ID_DOG', 'PERIODS', 'NAME_USL', 'REST1', 'итого пени1'];
  const idx = names.map((n) => findHeaderColumn(head, n));
  if (idx.some((c) => c === -1)) {
    throw new Error('На листе Sheet1 отсутствует один из необходимых столбцов:\n' + names.join(', ') + '.');
  }
  const [cKP, cDog, cId, cPeriod, cName, cRest, cPen] = idx;
  const groups = new Map();
  const last = lastRowByColumn(sheet1, cKP);
  for (let r = 1; r <= last; r++) {
    const row = sheet1[r] || [];
    const key = makeJoinKey(row[cKP], row[cDog], row[cId]);
    if (!key) continue;
    const nk = normKey(key);
    if (!groups.has(nk)) groups.set(nk, []);
    groups.get(nk).push({ name: row[cName], period: row[cPeriod], rest: row[cRest], penalty: row[cPen] });
  }
  return groups;
}

module.exports = {
  REGISTRY_COLUMNS, SOURCE_REQUIRED, REF_REQUIRED,
  findHeaderColumn, buildRegistry, buildServiceGroups, debtToNumber,
};

'use strict';
// Работа с шаблонами на диске для хранилища: импорт, выгрузка для правки в Word,
// сохранение правок обратно в базу. Не зависит от Electron: открытие файла в Word
// выполняет main-процесс (shell.openPath) по пути из exportForEdit.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scanFolder, isTemplateFile } = require('../core/templateManager');

// Импорт всей структуры <папка>/<АО>[/<подпапка>]/<файл>
function importFolder(db, root) {
  const entries = scanFolder(root);
  const result = { added: 0, replaced: 0, failed: [] };
  for (const e of entries) {
    try {
      const r = db.saveTemplate({ ao: e.ao, subfolder: e.subfolder, fileName: e.fileName, content: fs.readFileSync(e.filePath) });
      if (r.replaced) result.replaced++; else result.added++;
    } catch (err) {
      result.failed.push({ file: e.filePath, error: err.message });
    }
  }
  return result;
}

// Импорт одного файла с указанием округа (и подпапки)
function importFile(db, filePath, ao, subfolder = '') {
  const fileName = path.basename(filePath);
  if (!isTemplateFile(fileName)) throw new Error('Шаблон должен быть файлом .docx или .doc.');
  return db.saveTemplate({ ao, subfolder, fileName, content: fs.readFileSync(filePath) });
}

// Выгрузка во временную папку для правки в Word; возвращает путь к файлу
function exportForEdit(db, id) {
  const t = db.getTemplate(id);
  if (!t) throw new Error('Шаблон не найден.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uc-template-'));
  const file = path.join(dir, t.fileName);
  fs.writeFileSync(file, t.content);
  return file;
}

// Сохранить правки из файла обратно в базу
function saveEdited(db, id, filePath) {
  if (!db.replaceTemplateContent(id, fs.readFileSync(filePath))) throw new Error('Шаблон не найден.');
}

// Сохранить копию шаблона в выбранную папку
function exportToFolder(db, id, folder) {
  const t = db.getTemplate(id);
  if (!t) throw new Error('Шаблон не найден.');
  const target = path.join(folder, t.fileName);
  fs.writeFileSync(target, t.content);
  return target;
}

module.exports = { importFolder, importFile, exportForEdit, saveEdited, exportToFolder };

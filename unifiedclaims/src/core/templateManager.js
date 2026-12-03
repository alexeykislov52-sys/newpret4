'use strict';
// Поиск шаблона Word по АО и Району. Порядок поиска перенесён из макроса
// (FindTemplatePath, FindTemplatePathInSubfolder, FindFileInFolder), но работает
// над списком записей, поэтому подходит и для папки на диске, и для шаблонов в базе.
//
// Запись шаблона: { ao, subfolder, fileName }
//   ao        - папка округа (первый уровень)
//   subfolder - вложенная папка внутри округа ('' если файл лежит прямо в папке округа)
//   fileName  - имя файла с расширением (.docx или .doc)
const fs = require('fs');
const path = require('path');
const { cleanFolderName } = require('./utils');

const lc = (s) => String(s).toLowerCase();
const isDocx = (n) => lc(n).endsWith('.docx');
const isDoc = (n) => lc(n).endsWith('.doc');
const isTemplateFile = (n) => (isDocx(n) || isDoc(n)) && !n.startsWith('~$');

// Файл с названием района: сначала .docx, затем .doc (FindFileInFolder)
function findFileContaining(entries, district) {
  const d = lc(district);
  const by = (test) => entries.find((e) => test(e.fileName) && lc(e.fileName).includes(d));
  return by(isDocx) || by(isDoc) || null;
}

// Возвращает запись из entries или null
function matchTemplate(entries, aoName, districtName) {
  const ao = lc(cleanFolderName(aoName));
  const d = cleanFolderName(districtName);
  if (!ao || !d) return null;

  const inAo = entries.filter((e) => lc(e.ao) === ao);
  if (!inAo.length) return null;

  // 1. Файлы прямо в папке округа
  const top = inAo.filter((e) => !e.subfolder);
  const exact = (ext) => top.find((e) => lc(e.fileName) === lc(d + ext));
  const prefix = (ext) => top.find((e) => lc(e.fileName).startsWith(lc(d)) && lc(e.fileName).endsWith(ext));
  const hit = exact('.docx') || exact('.doc') || prefix('.docx') || prefix('.doc') || findFileContaining(top, d);
  if (hit) return hit;

  // 2. Подпапки округа, в названии которых есть район
  const subfolders = [...new Set(inAo.filter((e) => e.subfolder).map((e) => e.subfolder))];
  for (const sub of subfolders) {
    if (lc(sub).includes(lc(d))) {
      const found = findFileContaining(inAo.filter((e) => e.subfolder === sub), d);
      if (found) return found;
    }
  }
  return null;
}

// Читает структуру <root>/<АО>[/<подпапка>]/<файл> без чтения содержимого
function scanFolder(root) {
  const entries = [];
  const dirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
  for (const aoDir of dirs(root).filter((e) => e.isDirectory())) {
    const aoPath = path.join(root, aoDir.name);
    for (const item of dirs(aoPath)) {
      if (item.isFile() && isTemplateFile(item.name)) {
        entries.push({ ao: aoDir.name, subfolder: '', fileName: item.name, filePath: path.join(aoPath, item.name) });
      } else if (item.isDirectory()) {
        const subPath = path.join(aoPath, item.name);
        for (const f of dirs(subPath)) {
          if (f.isFile() && isTemplateFile(f.name)) {
            entries.push({ ao: aoDir.name, subfolder: item.name, fileName: f.name, filePath: path.join(subPath, f.name) });
          }
        }
      }
    }
  }
  return entries;
}

// Поиск прямо в папке на диске (совместимость с макросом)
function resolveTemplate(templatesRoot, ao, district) {
  const hit = matchTemplate(scanFolder(templatesRoot), ao, district);
  return hit ? hit.filePath : '';
}

module.exports = { matchTemplate, scanFolder, resolveTemplate, isTemplateFile };

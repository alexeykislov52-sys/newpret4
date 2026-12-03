'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Все вызовы возвращают данные или бросают Error с понятным текстом (и code/usage для диалогов подтверждения)
async function call(channel, ...args) {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) { const e = new Error(r.error); e.code = r.code; e.usage = r.usage; e.sent = r.sent; throw e; }
  return r.data;
}
const c = (channel) => (...a) => call(channel, ...a);

contextBridge.exposeInMainWorld('uc', {
  dashboard: c('dashboard'), openDataFolder: c('data:folder'), auditList: c('audit:list'),
  listSuppliers: c('suppliers:list'), getSupplier: c('suppliers:get'), saveSupplier: c('suppliers:save'), supplierUsage: c('suppliers:usage'), deleteSupplier: c('suppliers:delete'), deleteSuppliers: c('suppliers:delete-many'), markSentManual: c('claims:mark-sent-manual'),
  saveSignatory: c('signatories:save'), deleteSignatory: c('signatories:delete'),
  listConsumers: c('consumers:list'), saveConsumer: c('consumers:save'), consumerUsage: c('consumers:usage'), deleteConsumers: c('consumers:delete'), mergeConsumers: c('consumers:merge'),
  listContracts: c('contracts:list'), listAllContracts: c('contracts:all'), saveContract: c('contracts:save'), deleteContract: c('contracts:delete'), contractLines: c('contracts:lines'),
  importPick: c('import:pick'), importPlan: c('import:plan'), importCommit: c('import:commit'), importBatches: c('import:batches'), importRollback: c('import:rollback'), wipeData: c('data:wipe'),
  listClaims: c('claims:list'), getClaim: c('claims:get'), createClaim: c('claims:create'), createClaimsBulk: c('claims:bulk'), updateClaim: c('claims:update'), deleteClaims: c('claims:delete'),
  setClaimSignatory: c('claims:set-signatory'), listSignatories: c('claims:signatories'),
  generateClaim: c('claims:generate'), previewClaimHtml: c('claims:preview-html'), openClaimInWord: c('claims:open-word'), approveClaim: c('claims:approve'), approveClaimsBulk: c('claims:approve-bulk'), openFile: c('claims:open-file'), sendClaim: c('claims:send'),
  listSends: c('mail:sends'), checkMail: c('mail:check'),
  jobsState: c('jobs:state'), generateMany: c('jobs:generate'), pauseGenerate: c('jobs:gen-pause'), resumeGenerate: c('jobs:gen-resume'), cancelGenerate: c('jobs:gen-cancel'), sendMany: c('jobs:send'),
  onJobs: (cb) => ipcRenderer.on('jobs:progress', (_e, state) => cb(state)),
  listTemplates: c('templates:list'), addTemplate: c('templates:add'), setSupplierTemplate: c('suppliers:set-template'), inspectTemplate: c('templates:inspect'), setDefaultTemplate: c('templates:default'), renameTemplate: c('templates:rename'), deleteTemplate: c('templates:delete'), openTemplate: c('templates:open'), openTemplatesFolder: c('templates:folder'),
  exportExcel: c('export:excel'), restoreBackup: c('data:restore'), listBackups: c('data:backups'), backupNow: c('data:backup-now'),
});

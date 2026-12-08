// Node adapter for Electron utilityProcess.parentPort. Loads the actual build.
const { EventEmitter } = require('node:events');
const [bundle, folder, epoch, existing, dataRoot, importSource, reuseClearedPath] = process.argv.slice(2);
const parent = new EventEmitter();
parent.postMessage = message => {
  const checkpoint = process.env.INKNOTE_TEST_INTERRUPT_IMPORT;
  if (message.type === 'folderImportProgress' && message.progress.phase === 'publish' &&
      (checkpoint === 'before-publish' && message.progress.done === 0 ||
       checkpoint === 'after-publish' && message.progress.done === message.progress.total)) process.exit(76);
  process.send(message);
};
process.parentPort = parent;
process.on('message', message => parent.emit('message', { data: message }));
process.argv = [process.execPath, bundle, folder, epoch, existing, dataRoot, importSource, reuseClearedPath];
require(bundle);

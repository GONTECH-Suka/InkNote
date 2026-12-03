// Node adapter for Electron utilityProcess.parentPort. Loads the actual build.
const { EventEmitter } = require('node:events');
const [bundle, folder, epoch, existing, dataRoot, importSource] = process.argv.slice(2);
const parent = new EventEmitter();
parent.postMessage = message => process.send(message);
process.parentPort = parent;
process.on('message', message => parent.emit('message', { data: message }));
process.argv = [process.execPath, bundle, folder, epoch, existing, dataRoot, importSource];
require(bundle);

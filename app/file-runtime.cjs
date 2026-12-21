const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { writeJson } = require('./storage.cjs');

function createFileRuntime(directory, name) {
  const file = path.join(directory, name);
  return {
    file,
    read: () => fs.readFile(file, 'utf8'),
    write: data => writeJson(file, data),
    randomUUID,
    revision: events => createHash('sha256').update(JSON.stringify(events)).digest('hex'),
  };
}
module.exports = { createFileRuntime };

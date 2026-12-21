const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function writeJson(file, data, { compact = false } = {}) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(data, null, compact ? undefined : 2), { encoding: 'utf8', flush: true });
    // File scanners on Windows can briefly lock a recently written file.
    const waits = [25, 50, 100, 200, 400, 800];
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(temporary, file); break; }
      catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= waits.length) throw error;
        await delay(waits[attempt]);
      }
    }
  } catch (error) {
    throw new Error('保存失败，请确认应用文件夹可写后重试。已有数据已保留。', { cause: error });
  }
}

module.exports = { writeJson };

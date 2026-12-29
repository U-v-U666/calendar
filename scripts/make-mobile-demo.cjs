const fs = require('node:fs/promises');
const path = require('node:path');
const dates = require('../app/calendar.js');
const { createMobileDemoBackup } = require('../mobile/src/demo-data.cjs');

(async () => {
  const now = new Date();
  const anchorDate = process.argv.find(value => value.startsWith('--date='))?.slice(7) || dates.dateKey(now);
  const backup = await createMobileDemoBackup({ now, anchorDate });
  const directory = path.resolve(__dirname, '..', 'release', 'android', 'demo');
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, `Calender-demo-${anchorDate}.json`);
  await fs.writeFile(file, JSON.stringify(backup, null, 2) + '\n', 'utf8');
  console.log(`Mobile demo: ${file}`);
  console.log(`${backup.events.events.length} events, ${backup.tasks.tasks.length} tasks, ${backup.countdowns.items.length} special days. Import through Settings; existing records are preserved.`);
})().catch(error => { console.error(error.message); process.exitCode = 1; });

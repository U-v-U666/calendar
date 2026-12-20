const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ResEdit = require('resedit');

const root = path.resolve(__dirname, '..');
const executable = path.join(root, 'release', 'Calender', 'Calender.exe');
const expected = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(root, 'app', 'assets', 'icon.ico')));
const exe = ResEdit.NtExecutable.from(fs.readFileSync(executable), { ignoreCert: true });
const resources = ResEdit.NtExecutableResource.from(exe);
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
const bytes = item => Buffer.from(item.isRaw() ? item.bin : item.generate());
assert.ok(groups.length > 0, 'the executable must contain an icon resource group');
assert.deepEqual(expected.icons.map(icon => icon.width || 256), [16, 20, 24, 32, 40, 48, 64, 128, 256]);
for (const group of groups) {
  const icons = group.getIconItemsFromEntries(resources.entries);
  assert.equal(icons.length, expected.icons.length);
  for (let index = 0; index < icons.length; index++) {
    assert.deepEqual(bytes(icons[index]), bytes(expected.icons[index].data), `group ${group.id}, frame ${index}`);
  }
}
const png = bytes(groups[0].getIconItemsFromEntries(resources.entries).at(-1));
assert.deepEqual(png, fs.readFileSync(path.join(root, 'app', 'assets', 'icon.png')));
const result = path.join(root, 'test-results', 'exe-embedded-icon.png');
fs.mkdirSync(path.dirname(result), { recursive: true });
fs.writeFileSync(result, png);
console.log(`PASS: all ${groups.length} executable icon groups match all 9 sunrise ICO frames and the runtime PNG.`);

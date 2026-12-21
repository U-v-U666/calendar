function validateColor(value) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error('请选择有效的颜色。');
  return value.toLowerCase();
}

function validateCategories(items, allowEmpty = false) {
  if (!Array.isArray(items)) throw new Error('种类数据格式有误。');
  const ids = new Set(), names = new Set();
  const categories = items.map(item => {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!name || name.length > 24) throw new Error('请输入 1–24 个字的种类名称。');
    if (typeof item.id !== 'string' || !item.id || ids.has(item.id)) throw new Error('种类编号无效。');
    if (names.has(name)) throw new Error('已有同名种类，请换一个名称。');
    ids.add(item.id);
    names.add(name);
    return { id: item.id, name, color: validateColor(item.color) };
  });
  if (!allowEmpty && !ids.size) throw new Error('至少保留一个种类。');
  return categories;
}

function saveCategory(categories, command, allowEmpty = false, randomUUID = () => globalThis.crypto.randomUUID()) {
  const category = { id: command.id ?? randomUUID(), name: command.name, color: command.color };
  const next = [...categories];
  if (command.id == null) next.push(category);
  else {
    const index = next.findIndex(item => item.id === command.id);
    if (index < 0) throw new Error('种类不存在。');
    next[index] = category;
  }
  return validateCategories(next, allowEmpty);
}

module.exports = { validateColor, validateCategories, saveCategory };

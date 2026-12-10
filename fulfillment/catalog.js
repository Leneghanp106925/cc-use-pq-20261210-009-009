const items = [
  ['T01', '青柠苏打', '饮品', 650, 8, '冷柜 A1'],
  ['T02', '无糖乌龙', '饮品', 580, 9, '冷柜 A2'],
  ['T03', '豆乳饮品', '饮品', 720, 6, '冷柜 A3'],
  ['S01', '海盐米饼', '零食', 490, 8, '货架 B1'],
  ['S02', '谷物棒', '零食', 750, 8, '货架 B2'],
  ['S03', '脆玉米', '零食', 860, 5, '货架 B3'],
  ['S04', '苹果干', '零食', 980, 4, '货架 B4'],
  ['C01', '原味薯片', '零食', 690, 5, '货架 C1'],
];

export function startingCatalog() {
  return items.map(([sku, title, category, cents, stock, bin]) => ({ sku, title, category, cents, stock, bin }));
}

export const statusNames = {
  waiting: '等待拣取', working: '正在交付', blocked: '暂停交付',
  manual: '人工接管', complete: '全部取货', partial: '部分取货已结清',
  empty: '无交付已结清', cancelled: '已撤回',
};

export const unitNames = {
  held: '待拣取', moving: '正在拣取', tray: '在交付托盘',
  delivered: '已取货', short: '缺货未交付', voided: '已释放',
};

export const eventNames = {
  order: '建立取货单', arm: '开始拣取', pick: '移入托盘', collect: '确认取货',
  jam: '拣取暂停', take: '确认人工接管', stage: '人工放入托盘',
  hand: '人工交付', short: '人工确认缺货', cancel: '撤回待拣单',
};

export function money(cents) {
  return '¥' + (cents / 100).toFixed(2);
}

export function assertCatalog(catalog) {
  if (!Array.isArray(catalog) || catalog.length === 0) throw new Error('货架目录为空');
  const identifiers = new Set();
  const shelves = new Set();
  for (const item of catalog) {
    if (!item || !/^[A-Z][0-9]{2}$/.test(item.sku)
        || !Number.isSafeInteger(item.cents) || item.cents <= 0 || item.cents > 100000
        || !Number.isSafeInteger(item.stock) || item.stock < 0
        || typeof item.bin !== 'string' || !item.bin.trim()
        || typeof item.title !== 'string' || !item.title.trim()
        || typeof item.category !== 'string' || !item.category.trim()) {
      throw new Error('货架商品定义无效');
    }
    if (identifiers.has(item.sku) || shelves.has(item.bin)) {
      throw new Error('商品或货架编号重复');
    }
    identifiers.add(item.sku);
    shelves.add(item.bin);
  }
}

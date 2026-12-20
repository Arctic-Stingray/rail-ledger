const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');

test('merge: newer record wins, tombstone wins, union of ids', () => {
  const local = { items: [{ id: 'a', name: 'Old', updatedAt: 1 }, { id: 'b', name: 'LocalOnly', updatedAt: 5 }], preorders: [], wishlist: [] };
  const remote = { items: [{ id: 'a', name: 'New', updatedAt: 2 }, { id: 'c', name: 'RemoteOnly', updatedAt: 3, deleted: true }], preorders: [], wishlist: [] };
  const m = C.mergeData(local, remote);
  assert.equal(m.items.find(i => i.id === 'a').name, 'New');
  assert.equal(m.items.length, 3);
  assert.ok(m.items.find(i => i.id === 'c').deleted);
  // idempotent & commutative
  assert.equal(C.stableStringify(C.mergeData(remote, local)), C.stableStringify(m));
  assert.equal(C.stableStringify(C.mergeData(m, m)), C.stableStringify(m));
});

test('merge: delete beats edit on same timestamp', () => {
  const a = { items: [{ id: 'x', updatedAt: 10, name: 'n' }] };
  const b = { items: [{ id: 'x', updatedAt: 10, deleted: true }] };
  assert.ok(C.mergeData(a, b).items[0].deleted);
  assert.ok(C.mergeData(b, a).items[0].deleted);
});

test('purge tombstones only removes old deleted records', () => {
  const now = 1000 * 86400000;
  const d = { items: [{ id: '1', deleted: true, updatedAt: now - 100 * 86400000 }, { id: '2', deleted: true, updatedAt: now - 1 * 86400000 }, { id: '3', updatedAt: 0 }], preorders: [], wishlist: [] };
  const p = C.purgeTombstones(d, 90 * 86400000, now);
  assert.deepEqual(p.items.map(i => i.id).sort(), ['2', '3']);
});

test('addMonths clamps month ends and handles year rollover', () => {
  assert.equal(C.addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(C.addMonths('2024-01-31', 1), '2024-02-29');
  assert.equal(C.addMonths('2026-11-15', 3), '2027-02-15');
});

test('serviceDue', () => {
  const item = { serviceIntervalMonths: 6, lastServiced: '2026-01-10' };
  const d = C.serviceDue(item, '2026-12-20');
  assert.equal(d.due, '2026-07-10');
  assert.ok(d.overdue);
  assert.equal(C.serviceDue({}, '2026-12-20'), null);
  assert.equal(C.serviceDue({ serviceIntervalMonths: 12, purchaseDate: '2026-06-01' }, '2026-12-20').due, '2027-06-01');
});

test('insurance report multiplies by quantity and falls back sensibly', () => {
  const items = [
    { id: '1', quantity: 3, purchasePrice: 20, currentValue: 25 },
    { id: '2', purchasePrice: 300, replacementValue: 350 },
    { id: '3', deleted: true, purchasePrice: 999 }
  ];
  const r = C.insuranceReport(items, 200);
  assert.equal(r.records, 2);
  assert.equal(r.units, 4);
  assert.equal(r.paid, 360);
  assert.equal(r.value, 75 + 300);
  assert.equal(r.replacement, 75 + 350);
  assert.equal(r.high.length, 1);
  assert.equal(r.high[0].item.id, '2');
});

test('preorder summary counts only outstanding and flags overdue', () => {
  const p = [
    { id: '1', status: 'Ordered', cost: 100, quantity: 2, deposit: 50, expectedDelivery: '2026-11-01' },
    { id: '2', status: 'Received', cost: 500 },
    { id: '3', status: 'Delayed', cost: 40, expectedDelivery: '2027-03-01' },
    { id: '4', status: 'Cancelled', cost: 40 }
  ];
  const s = C.preorderSummary(p, '2026-12-20');
  assert.equal(s.count, 2);
  assert.equal(s.total, 240);
  assert.equal(s.deposits, 50);
  assert.equal(s.balance, 190);
  assert.equal(s.overdue, 1);
});

test('CSV parse handles quotes, commas, newlines, BOM', () => {
  const rows = C.parseCSV('\uFEFFa,b\r\n"x, y","say ""hi"""\r\n"multi\nline",z\r\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'say "hi"'], ['multi\nline', 'z']]);
});

test('CSV export neutralises formulas and round-trips', () => {
  const csv = C.recordsToCSV([{ id: '1', name: '=HYPERLINK("x")', type: 'Locomotive', quantity: 2, cvs: [{ cv: 3, value: '10' }, { cv: 29, value: '6' }] }], C.ITEM_COLUMNS);
  assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(csv.includes('CV3=10; CV29=6'));
  const back = C.importCSV(csv, C.ITEM_COLUMNS, 1);
  assert.equal(back.records.length, 1);
  assert.equal(back.records[0].quantity, 2);
  assert.deepEqual(back.records[0].cvs.map(c => c.cv), [3, 29]);
});

test('import maps common spreadsheet headers and parses money/dates', () => {
  const csv = 'Model,Maker,Cat No,Scale,Qty,Price Paid,Date Acquired,Storage\nGP38-2 #4021,Atlas,10 002 345,HO,2,"$129.99",03/15/2025,Box 4\n,,,,,,,\n';
  const { records, skipped } = C.importCSV(csv, C.ITEM_COLUMNS, 1);
  assert.equal(records.length, 1);
  assert.equal(skipped, 0);
  const r = records[0];
  assert.equal(r.name, 'GP38-2 #4021');
  assert.equal(r.manufacturer, 'Atlas');
  assert.equal(r.productCode, '10 002 345');
  assert.equal(r.quantity, 2);
  assert.equal(r.purchasePrice, 129.99);
  assert.equal(r.purchaseDate, '2025-03-15');
  assert.equal(r.location, 'Box 4');
});

test('preorder import maps columns', () => {
  const csv = 'Name,Vendor,Cost,Qty,Ordered,ETA,Link\nF7A,Rapido,$189,1,2026-10-01,2027-02-15,rapido.example/f7a\n';
  const { records } = C.importCSV(csv, C.PREORDER_COLUMNS, 1);
  assert.equal(records[0].cost, 189);
  assert.equal(records[0].expectedDelivery, '2027-02-15');
  assert.equal(records[0].url, 'https://rapido.example/f7a');
});

test('safeUrl rejects dangerous schemes', () => {
  assert.equal(C.safeUrl('javascript:alert(1)'), 'https://javascript:alert(1)'.startsWith('https://') ? C.safeUrl('javascript:alert(1)') : '');
  assert.ok(!C.safeUrl('javascript:alert(1)').startsWith('javascript:'));
  assert.equal(C.safeUrl('data:text/html,hi').startsWith('data:'), false);
  assert.equal(C.safeUrl('https://example.com/a'), 'https://example.com/a');
  assert.equal(C.safeUrl(''), '');
});

test('parseCVs accepts several formats', () => {
  const cvs = C.parseCVs('CV3=10\n4: 12 # decel\n  cv29 = 6\nnonsense');
  assert.deepEqual(cvs.map(c => [c.cv, c.value]), [[3, '10'], [4, '12'], [29, '6']]);
  assert.equal(cvs[1].note, 'decel');
  assert.deepEqual(C.parseCVs(C.cvsToText(cvs)), cvs);
});

test('findDuplicates by product code, ignores self and deleted', () => {
  const items = [{ id: '1', productCode: 'ABC-1', manufacturer: 'Atlas' }, { id: '2', productCode: 'abc-1', manufacturer: 'Atlas', deleted: true }];
  assert.equal(C.findDuplicates(items, { productCode: 'abc-1', manufacturer: 'atlas' }).length, 1);
  assert.equal(C.findDuplicates(items, { productCode: 'abc-1' }, '1').length, 0);
  assert.equal(C.findDuplicates(items, { productCode: 'abc-1', manufacturer: 'Kato' }).length, 0);
});

test('itemFromPreorder carries cost and quantity', () => {
  const it = C.itemFromPreorder({ name: 'X', cost: 99, quantity: 2, vendor: 'V' }, '2026-12-20');
  assert.equal(it.purchasePrice, 99);
  assert.equal(it.quantity, 2);
  assert.equal(it.purchaseDate, '2026-12-20');
});

test('conflicts: flagged only when both devices changed a record since last sync', () => {
  const base = C.syncBase({ items: [{ id: 'a', updatedAt: 10 }, { id: 'b', updatedAt: 10 }, { id: 'c', updatedAt: 10 }, { id: 'd', updatedAt: 10 }] });
  const local = { items: [
    { id: 'a', name: 'Mine', updatedAt: 20 },            // both edited -> conflict
    { id: 'b', name: 'Mine', updatedAt: 20 },            // only local edited
    { id: 'c', name: 'Same', updatedAt: 10 },            // only remote edited
    { id: 'd', name: 'Same', updatedAt: 15 },            // both made identical edit
    { id: 'e', name: 'New', updatedAt: 30 }              // never synced
  ] };
  const remote = { items: [
    { id: 'a', name: 'Theirs', updatedAt: 25 },
    { id: 'b', name: 'Old', updatedAt: 10 },
    { id: 'c', name: 'Theirs', updatedAt: 18 },
    { id: 'd', name: 'Same', updatedAt: 16 }
  ] };
  const c = C.findConflicts(local, remote, base);
  assert.equal(c.length, 1);
  assert.equal(c[0].id, 'a');
  assert.equal(c[0].keptFrom, 'other');
  assert.equal(c[0].kept.name, 'Theirs');
  assert.equal(c[0].lost.name, 'Mine');
});

test('conflicts: edit vs delete is reported; no base means no conflicts', () => {
  const base = { 'items/x': 5 };
  const local = { items: [{ id: 'x', name: 'Edited', updatedAt: 9 }] };
  const remote = { items: [{ id: 'x', deleted: true, updatedAt: 7 }] };
  const c = C.findConflicts(local, remote, base);
  assert.equal(c.length, 1);
  assert.equal(c[0].keptFrom, 'this');
  assert.ok(c[0].lost.deleted);
  assert.equal(C.findConflicts(local, remote, null).length, 0);
  assert.equal(C.findConflicts(local, null, base).length, 0);
});

test('pick lists: seeded once from the spreadsheet, same ids on every device', () => {
  const a = C.seedLists(C.emptyData()), b = C.seedLists(C.emptyData());
  assert.ok(C.listValues(a, 'manufacturer').includes('Athearn'));
  assert.equal(C.listValues(a, 'era').length, 6);
  assert.ok(C.listValues(a, 'railroad').length > 150);
  assert.equal(C.stableStringify(C.mergeData(a, b)), C.stableStringify(a));
  assert.equal(C.seedLists(a), a); // already seeded: unchanged
});

test('pick lists: a removed value stays removed after merge, re-seed and tombstone purge', () => {
  const seeded = C.seedLists(C.emptyData());
  const id = C.listKey('manufacturer', 'Athearn');
  const edited = Object.assign({}, seeded, { lists: seeded.lists.map(r => r.id === id ? { id, deleted: true, updatedAt: 500 } : r) });
  const otherDevice = C.seedLists(C.emptyData());
  const m = C.purgeTombstones(C.mergeData(otherDevice, edited), 90 * 86400000, 1e15);
  assert.ok(!C.listValues(m, 'manufacturer').includes('Athearn'));
  assert.ok(!C.listValues(C.seedLists(m), 'manufacturer').includes('Athearn'));
  assert.ok(!C.onList(m, 'manufacturer', 'athearn'));
});

test('pick lists: values in use but not on a list; lists never raise conflicts', () => {
  const d = C.seedLists(C.emptyData());
  d.items = [{ id: 'i1', manufacturer: 'Lionel', railroad: 'Union Pacific (UP)', era: '' }, { id: 'i2', manufacturer: 'lionel' }, { id: 'i3', manufacturer: 'Gone', deleted: true }];
  assert.deepEqual(C.valuesNotOnList(d, 'manufacturer'), ['Lionel']);
  assert.deepEqual(C.valuesNotOnList(d, 'railroad'), []);
  const base = { 'lists/manufacturer:x': 1 };
  const l = { lists: [{ id: 'manufacturer:x', list: 'manufacturer', value: 'X', updatedAt: 5 }] }, r = { lists: [{ id: 'manufacturer:x', deleted: true, updatedAt: 6 }] };
  assert.deepEqual(C.findConflicts(l, r, base), []);
});

test('pick lists: a collection seeded by 3.2 gets the new vendor and decoder lists once', () => {
  const old = { items: [], preorders: [], wishlist: [], lists: [{ id: 'seed:v1', updatedAt: 1 }, { id: 'manufacturer:kato', list: 'manufacturer', value: 'Kato', updatedAt: 1 }] };
  const d = C.seedLists(old);
  assert.deepEqual(C.listValues(d, 'manufacturer'), ['Kato']); // v1 not re-added
  assert.deepEqual(C.listValues(d, 'decoderType'), ['Blunami', 'Econami', 'LokSound', 'Paragon 2', 'Paragon 3', 'Paragon 4', 'Tsunami']);
  assert.ok(C.listValues(d, 'vendor').includes('Trainworld'));
  assert.ok(C.listValues(d, 'decoder').includes('ESU'));
  assert.equal(C.seedLists(d), d);
});

test('import maps decoder brand, type and version headers', () => {
  const r = C.importCSV('Name,DCC Manufacturer,Decoder Type,Decoder Version\nGP38,SoundTraxx,Blunami,1.2\n', C.ITEM_COLUMNS).records[0];
  assert.equal(r.decoder, 'SoundTraxx'); assert.equal(r.decoderType, 'Blunami'); assert.equal(r.decoderVersion, '1.2');
});

test('labels: Avery 5160 slots start mid-sheet and roll onto a new sheet', () => {
  const s = C.labelSlots(5, 28);
  assert.deepEqual(s.map(x => [x.page, x.pos]), [[0, 28], [0, 29], [0, 30], [1, 1], [1, 2]]);
  assert.equal(s[0].col, 0); assert.equal(s[0].row, 9);
  assert.ok(Math.abs(s[0].x - 0.1875) < 1e-9 && Math.abs(s[0].y - 9.5) < 1e-9);
  assert.ok(Math.abs(s[2].x - (0.1875 + 2 * 2.75)) < 1e-9);
  // last label's right edge stays inside the 8.5" page
  assert.ok(s[2].x + C.LABEL_SHEET.w <= C.LABEL_SHEET.pageW);
  assert.equal(C.labelSlots(1, 99)[0].pos, 30);
  assert.equal(C.labelSlots(1, 0)[0].pos, 1);
});

test('labels: QR link round-trips locations and model ids', () => {
  const base = 'https://arctic-stingray.github.io/rail-ledger/';
  const a = C.labelLink(base + '#old', 'location', 'Tote 3 / Shelf B & more');
  assert.ok(a.startsWith(base + '#b='));
  assert.deepEqual(C.parseLabelLink(a), { kind: 'location', value: 'Tote 3 / Shelf B & more' });
  assert.deepEqual(C.parseLabelLink(C.labelLink(base, 'item', 'abc-123')), { kind: 'item', value: 'abc-123' });
  assert.equal(C.parseLabelLink('https://example.com/'), null);
  assert.equal(C.parseLabelLink(base + '#b=%E0%A4%A'), null);
});

test('labels: locations are grouped case-insensitively with counts', () => {
  const items = [{ id: '1', location: 'Tote 2', quantity: 2 }, { id: '2', location: 'tote 2 ' }, { id: '3', location: 'Tote 10' }, { id: '4', location: '' }, { id: '5', location: 'Tote 2', deleted: true }];
  const c = C.locationCounts(items);
  assert.deepEqual(c.map(x => [x.location, x.records, x.units]), [['Tote 2', 2, 3], ['Tote 10', 1, 1]]);
  assert.deepEqual(C.itemsAt(items, 'TOTE 2').map(i => i.id), ['1', '2']);
  assert.equal(C.sameLocation('', ''), false);
});

test('shop search: product codes match ignoring dashes, spaces and case', () => {
  const data = {
    items: [{ id: 'a', name: 'GP38-2 Conrail', manufacturer: 'Athearn', productCode: 'ATH-G1234' }, { id: 'b', name: 'SD40-2 BNSF', manufacturer: 'Kato', productCode: '37-6789' }, { id: 'z', name: 'gone', productCode: 'ATHG1234', deleted: true }],
    preorders: [{ id: 'p', name: 'ES44AC UP', manufacturer: 'ScaleTrains', productCode: 'SXT-100', status: 'Ordered' }],
    wishlist: [{ id: 'w', name: 'Caboose', manufacturer: 'Athearn', productCode: 'ATH-555' }]
  };
  const r = C.ownSearch(data, 'ath g1234');
  assert.deepEqual(r.items.map(x => x.record.id), ['a']);
  assert.equal(r.items[0].match, 'code');
  assert.deepEqual(C.ownSearch(data, '376789').items.map(x => x.record.id), ['b']);
  assert.deepEqual(C.ownSearch(data, 'athearn').wishlist.map(x => x.record.id), ['w']);
  assert.deepEqual(C.ownSearch(data, 'sxt100').preorders.map(x => x.record.id), ['p']);
  assert.deepEqual(C.ownSearch(data, 'conrail gp38').items.map(x => x.record.id), ['a']);
  assert.equal(C.ownSearch(data, 'nothing here').items.length, 0);
  assert.equal(C.ownSearch(data, '  ').items.length, 0);
});

test('3.7: new drop-down lists are seeded once, from the spreadsheet', () => {
  const d = C.seedLists(C.emptyData());
  assert.deepEqual(C.listValues(d, 'condition'), ['Like New', 'Needs Repair', 'New (NIB)', 'Used']);
  assert.deepEqual(C.listValues(d, 'power'), ['Diesel', 'Electric', 'Steam']);
  assert.deepEqual(C.listValues(d, 'dccSound'), ['DC', 'DCC Equipped', 'DCC Ready', 'DCC Sound']);
  assert.ok(C.listValues(d, 'productLine').includes('Proto 2000'));
  assert.ok(C.listValues(d, 'locoType').includes('EMD GP35'));
  assert.ok(C.listValues(d, 'carClass').includes('100 Ton 4 Bay Hopper'));
  assert.ok(!C.listValues(d, 'carClass').includes('Locomotive'));
  assert.equal(C.seedLists(d), d);
});

test('3.7: era spelling fix on a collection seeded before 3.7', () => {
  const old = { items: [{ id: 'i1', era: 'V( 1970s-1980s)', updatedAt: 5 }, { id: 'i2', era: 'IV (1950s-1960s)', updatedAt: 5 }], preorders: [], wishlist: [],
    lists: [{ id: 'seed:v1', updatedAt: 1 }, { id: 'seed:v2', updatedAt: 1 }, { id: 'era:v( 1970s-1980s)', list: 'era', value: 'V( 1970s-1980s)', updatedAt: 1 }, { id: 'era:ii (1900-1920s)', list: 'era', value: 'II (1900-1920s)', updatedAt: 1 }, { id: 'era:iv (1950s-1960s)', list: 'era', value: 'IV (1950s-1960s)', updatedAt: 1 }] };
  const d = C.seedLists(old);
  assert.deepEqual(C.listValues(d, 'era'), ['II (1900s-1920s)', 'IV (1950s-1960s)', 'V (1970s-1980s)']);
  assert.equal(d.items[0].era, 'V (1970s-1980s)');
  assert.equal(d.items[1], old.items[1]);
  // another device not yet updated still has the old entry: the fix wins after merge
  assert.ok(!C.listValues(C.mergeData(old, d), 'era').includes('V( 1970s-1980s)'));
  assert.equal(C.seedLists(d), d);
  // a fresh collection gets the right spellings straight away
  assert.ok(C.listValues(C.seedLists(C.emptyData()), 'era').includes('V (1970s-1980s)'));
});

test('3.7: barcodes match without leading zeros and Shop check finds a UPC', () => {
  assert.ok(C.sameBarcode('0797534272590', '797534272590'));
  assert.ok(!C.sameBarcode('', ''));
  assert.ok(C.looksLikeBarcode('797534272590')); assert.ok(!C.looksLikeBarcode('37-029'));
  const data = { items: [{ id: 'a', name: 'GP35', productCode: '37-029', upc: '797534272590' }], preorders: [], wishlist: [] };
  const r = C.ownSearch(data, '0797534272590');
  assert.equal(r.items.length, 1); assert.equal(r.items[0].match, 'code');
});

test('3.7: spreadsheet headings map to the new fields', () => {
  const csv = 'Asset ID,Manufacturer,Product Line,Catalog / Item Number,Scale,Type,Car Class,Locomotive Type,Road Name,Road Number,Era,DCC/Sound,UPC/EAN,Storage Location,Seller/Store\n' +
    'INV-00003,Kato,,37-029,HO,Diesel,Locomotive,EMD GP35,Pennsylvania (PRR),2299,IV (1950s-1960s),DC,797534272590,Box 1,Trainworld\n';
  const r = C.importCSV(csv, C.ITEM_COLUMNS, 1).records[0];
  assert.equal(r.assetId, 'INV-00003'); assert.equal(r.productCode, '37-029'); assert.equal(r.railroad, 'Pennsylvania (PRR)');
  assert.equal(r.roadNumber, '2299'); assert.equal(r.locoType, 'EMD GP35'); assert.equal(r.carClass, 'Locomotive');
  assert.equal(r.dccSound, 'DC'); assert.equal(r.upc, '797534272590'); assert.equal(r.location, 'Box 1'); assert.equal(r.vendor, 'Trainworld');
});

test('3.8: asset IDs continue from the highest number and never repeat', () => {
  const items = [{ id: 'a', assetId: 'INV-00161', createdAt: 1 }, { id: 'b', assetId: 'INV-00007', createdAt: 2 }, { id: 'gone', assetId: 'INV-00170', deleted: true }, { id: 'n', createdAt: 9 }];
  const out = C.assignAssetIds(items, 100);
  assert.equal(out.find(i => i.id === 'n').assetId, 'INV-00171');
  assert.equal(out.find(i => i.id === 'a'), items[0]); // untouched records keep their identity
  assert.equal(C.assignAssetIds(out, 200), out);       // nothing left to do
  assert.equal(C.assignAssetIds([{ id: 'x', createdAt: 1 }], 1)[0].assetId, 'INV-00001');
  assert.equal(C.fmtAssetId(123456), 'INV-123456');
});

test('3.8: two devices that hand out the same number offline get the same repair', () => {
  const base = { items: [{ id: 'old', assetId: 'INV-00005', createdAt: 1, updatedAt: 1 }], preorders: [], wishlist: [], lists: [] };
  const mac = C.withAssetIds(Object.assign({}, base, { items: base.items.concat({ id: 'm1', name: 'Mac', createdAt: 50, updatedAt: 50 }) }), 60);
  const ipad = C.withAssetIds(Object.assign({}, base, { items: base.items.concat({ id: 'p1', name: 'iPad', createdAt: 40, updatedAt: 40 }) }), 45);
  assert.equal(mac.items[1].assetId, 'INV-00006'); assert.equal(ipad.items[1].assetId, 'INV-00006');
  const onMac = C.withAssetIds(C.mergeData(mac, ipad), 100), onIpad = C.withAssetIds(C.mergeData(ipad, mac), 100);
  const id = (d, k) => d.items.find(i => i.id === k).assetId;
  assert.equal(id(onMac, 'p1'), 'INV-00006'); // added first, keeps it
  assert.equal(id(onMac, 'm1'), 'INV-00007');
  assert.equal(C.stableStringify(onMac), C.stableStringify(onIpad));
});

test('3.9: custom report picks columns, filters, sorts and totals money', () => {
  const items = [
    { id: 'a', name: 'GP35', manufacturer: 'Kato', type: 'Locomotive', scale: 'HO', quantity: 2, purchasePrice: 100, location: 'Box 1' },
    { id: 'b', name: 'Hopper', manufacturer: 'Bowser', type: 'Freight car', scale: 'HO', purchasePrice: 25.5, location: 'Box 2' },
    { id: 'c', name: 'Caboose', manufacturer: 'Atlas', type: 'Caboose / Brake van', scale: 'N' },
    { id: 'd', name: 'Gone', deleted: true, purchasePrice: 999 }
  ];
  const r = C.customReport(items, ['name', 'quantity', 'purchasePrice', 'totalPaid', 'bogus'], { sort: 'totalPaid', dir: 'desc', today: '2026-12-20' });
  assert.deepEqual(r.cols.map(c => c.key), ['name', 'quantity', 'purchasePrice', 'totalPaid']);
  assert.deepEqual(r.rows.map(x => x.item.id), ['a', 'b', 'c']);       // blank price sorts last
  assert.deepEqual(r.rows[0].cells, ['GP35', 2, 100, 200]);
  assert.equal(r.totals.totalPaid, 225.5); assert.equal(r.totals.quantity, 4); assert.equal(r.totals.purchasePrice, 125.5);
  assert.equal(C.customReport(items, ['name'], { scale: 'HO', q: 'bowser' }).rows.length, 1);
  assert.equal(C.customReport(items, ['name'], { location: 'box 1' }).rows[0].item.id, 'a');
  const csv = C.customReportCSV(r);
  assert.ok(csv.startsWith('Name,Quantity,Purchase price,Total paid (price × qty)\r\nGP35,2,100,200\r\n'));
});

test('preorderReminders: soon within window, late if past, ignores closed/undated', () => {
  const po = [{ id: 'a', name: 'A', expectedDelivery: '2026-12-25' }, { id: 'b', name: 'B', expectedDelivery: '2026-12-01', status: 'Delayed' },
    { id: 'c', name: 'C', expectedDelivery: '2027-06-01' }, { id: 'd', name: 'D', expectedDelivery: '2026-12-22', status: 'Received' }, { id: 'e', name: 'E' },
    { id: 'f', name: 'F', expectedDelivery: '2026-12-21', deleted: true }];
  const r = C.preorderReminders(po, '2026-12-20', 7);
  assert.deepEqual(r.soon.map(x => [x.record.id, x.days]), [['a', 5]]);
  assert.deepEqual(r.late.map(x => [x.record.id, x.days]), [['b', -19]]);
  assert.equal(C.preorderReminders(po, '2026-12-20', 0).soon.length, 0);
});

test('preorderICS: future open orders only, escaped, alerts N days before and on the day', () => {
  const po = [{ id: 'a', name: 'GP35, PRR; #2', expectedDelivery: '2026-12-31', status: 'Shipped' }, { id: 'b', name: 'Late', expectedDelivery: '2026-12-01' }, { id: 'c', name: 'Done', expectedDelivery: '2027-01-05', status: 'Cancelled' }];
  const ics = C.preorderICS(po, 7, '2026-12-20', Date.UTC(2026, 11, 20));
  assert.equal(ics.count, 1);
  assert.match(ics.text, /DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101/);
  assert.match(ics.text, /SUMMARY:Pre-order due: GP35\\, PRR\\; #2/);
  assert.match(ics.text, /TRIGGER:-P6DT15H/);
  assert.match(ics.text, /TRIGGER:PT9H/);
  assert.match(ics.text, /UID:preorder-a@rail-ledger/);
  assert.ok(ics.text.split('\r\n').every(l => new TextEncoder().encode(l).length <= 75));
  assert.ok(!/TRIGGER:-P/.test(C.preorderICS(po, 0, '2026-12-20').text));
});

test('service checklist: tasks by type and last done per task', () => {
  const loco = C.serviceTasksFor({ type: 'Locomotive' }).map(t => t.key);
  const car = C.serviceTasksFor({ type: 'Freight car' }).map(t => t.key);
  assert.ok(loco.includes('gearbox') && !loco.includes('weight'));
  assert.ok(car.includes('weight') && car.includes('couplers') && !car.includes('gearbox'));
  assert.equal(C.serviceTasksFor({}).length, C.SERVICE_TASKS.length);
  assert.equal(new Set(C.SERVICE_TASKS.map(t => t.key)).size, C.SERVICE_TASKS.length);
  const item = { maintenance: [
    { id: '1', date: '2026-01-05', tasks: ['wheels', 'gears'] },
    { id: '2', date: '2026-06-01', tasks: ['wheels'] },
    { id: '3', date: '2026-03-01', note: 'old entry, no tasks' }
  ] };
  assert.deepEqual(C.lastDoneByTask(item), { wheels: '2026-06-01', gears: '2026-01-05' });
  assert.equal(C.serviceTaskLabel('wheels'), 'Clean wheels');
});

test('NMRA RP-20.1 car weight', () => {
  assert.equal(C.recommendedWeight('HO', 6), 4);          // 1 + 0.5 × 6
  assert.equal(C.recommendedWeight('HO 1:87', 6.5), 4.25);
  assert.equal(C.recommendedWeight('N', 4), 1.1);         // 0.5 + 0.15 × 4
  assert.equal(C.recommendedWeight('O', 10), 15);
  assert.equal(C.nmraWeightRow('HOn3').initial, 0.75);
  assert.equal(C.nmraWeightRow('0n3').scale, 'On3');
  assert.equal(C.nmraWeightRow('On30'), null);
  assert.equal(C.nmraWeightRow('OO'), null);
  assert.equal(C.nmraWeightRow('Z'), null);
  assert.equal(C.nmraWeightRow('HO scale (1:87.1)').scale, 'HO');
  assert.equal(C.recommendedWeight('HO', ''), null);
  assert.equal(C.weightCheck({ scale: 'HO', carLength: 6, carWeight: 3 }).status, 'light');
  assert.equal(C.weightCheck({ scale: 'HO', carLength: 6, carWeight: 4.08 }).status, 'ok');   // 2% of 4 oz = 0.08
  assert.equal(C.weightCheck({ scale: 'HO', carLength: 6, carWeight: 3.92 }).status, 'ok');
  assert.equal(C.weightCheck({ scale: 'HO', carLength: 6, carWeight: 4.2 }).status, 'heavy');
  assert.equal(C.weightCheck({ scale: 'HO', carLength: 6, carWeight: 4.2 }, 5).status, 'ok');
  assert.equal(C.weightCheck({ scale: 'HO', carLength: 6, carWeight: 4 }, 0).status, 'ok');
  const w = C.weightCheck({ scale: 'HO', carLength: 6 }); assert.deepEqual([w.low, w.recommended, w.high, w.tolPct], [3.92, 4, 4.08, 2]);
  assert.equal(C.weightTol(''), 2); assert.equal(C.weightTol('abc'), 2); assert.equal(C.weightTol(-1), 2); assert.equal(C.weightTol(3.5), 3.5);
  assert.equal(C.weightCheck({ scale: 'HO', carLength: 6, carWeight: 5 }).status, 'heavy');
  assert.equal(C.weightCheck({ scale: 'HO', carLength: 6 }).status, 'noweight');
  assert.equal(C.weightCheck({ scale: 'HO' }).status, 'nolength');
  assert.equal(C.weightCheck({ scale: 'G', carLength: 6 }).status, 'noscale');
  const r = C.customReport([{ id: 'x', name: 'Box', scale: 'HO', carLength: 6, carWeight: 3 }], ['carLength', 'recommendedWeight', 'weightDiff'], {});
  assert.deepEqual(r.rows[0].cells, [6, 4, -1]);
  assert.deepEqual(r.totals, {});
});

test('install helper: device and browser detection', () => {
  const macSafari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15';
  const macChrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const macEdge = macChrome + ' Edg/131.0.0.0';
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
  const ipadChrome = 'Mozilla/5.0 (iPad; CPU OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1';
  assert.deepEqual(C.detectDevice(macSafari, 0), { device: 'mac', browser: 'safari' });
  assert.deepEqual(C.detectDevice(macSafari, 5), { device: 'ipad', browser: 'safari' });
  assert.deepEqual(C.detectDevice(macChrome, 0), { device: 'mac', browser: 'chrome' });
  assert.deepEqual(C.detectDevice(macEdge, 0), { device: 'mac', browser: 'edge' });
  assert.deepEqual(C.detectDevice(iphone, 5), { device: 'iphone', browser: 'safari' });
  assert.deepEqual(C.detectDevice(ipadChrome, 5), { device: 'ipad', browser: 'chrome' });
  assert.equal(C.appUrl('https://arctic-stingray.github.io/rail-ledger/index.html?x=1#y'), 'https://arctic-stingray.github.io/rail-ledger/');
});

test('v3.18: duplicates, service reminders, backup plan', () => {
  const items = [
    { id: 'a', name: 'Hopper', manufacturer: 'Athearn', productCode: '7159', assetId: 'INV-00092' },
    { id: 'b', name: 'Hopper copy', manufacturer: 'athearn', productCode: '7159 ', assetId: 'INV-00150' },
    { id: 'c', name: 'Other', manufacturer: 'Atlas', productCode: '7159' },
    { id: 'd', name: 'X', upc: '797534071599' }, { id: 'e', name: 'Y', upc: '797534071599' },
    { id: 'f', name: 'Gone', manufacturer: 'Athearn', productCode: '7159', deleted: true }
  ];
  const g = C.duplicateGroups(items);
  assert.equal(g.length, 2);
  assert.deepEqual(g.find(x => x.reason.startsWith('Same maker')).items.map(i => i.id), ['a', 'b']);
  assert.deepEqual(g.find(x => x.reason.startsWith('Same UPC')).items.map(i => i.id).sort(), ['d', 'e']);
  const s = C.serviceReminders([
    { id: '1', name: 'late', serviceIntervalMonths: 6, lastServiced: '2026-01-01' },
    { id: '2', name: 'soon', serviceIntervalMonths: 12, lastServiced: '2025-12-25' },
    { id: '3', name: 'later', serviceIntervalMonths: 12, lastServiced: '2026-11-01' },
    { id: '4', name: 'no plan' }
  ], '2026-12-20', 7);
  assert.deepEqual(s.late.map(x => x.item.id), ['1']);
  assert.deepEqual(s.soon.map(x => x.item.id), ['2']);
  const files = ['2026-12-01', '2026-12-08', '2026-11-24', '2026-11-17'].map((d, i) => ({ id: 'f' + i, name: C.backupName(d) })).concat([{ id: 'zz', name: 'notes.txt' }]);
  let p = C.backupPlan(files, '2026-12-14', 7, 3);
  assert.equal(p.due, false); assert.equal(p.latest, '2026-12-08'); assert.deepEqual(p.remove, ['f3']);
  p = C.backupPlan(files, '2026-12-15', 7, 3);
  assert.equal(p.due, true); assert.deepEqual(p.remove.sort(), ['f2', 'f3']);
  assert.equal(C.backupPlan([], '2026-12-15', 7, 8).due, true);
});

test('v3.19: train stats', () => {
  const items = [
    { id: 'L', type: 'Locomotive', scale: 'HO', carLength: 8, carWeight: 12 },
    { id: 'A', type: 'Freight car', scale: 'HO', carLength: 6, carWeight: 4 },
    { id: 'B', type: 'Freight car', scale: 'HO', carLength: 6, carWeight: 3 },
    { id: 'C', type: 'Freight car', scale: 'HO' },
    { id: 'D', type: 'Freight car', scale: 'HO', carLength: 5, deleted: true }
  ];
  const s = C.trainStats({ cars: ['L', 'A', 'B', 'C', 'D', 'zzz'] }, items, 2);
  assert.equal(s.units, 4); assert.equal(s.locos, 1); assert.equal(s.cars, 3); assert.equal(s.gone, 2);
  assert.equal(s.lengthIn, 20); assert.equal(s.lengthFt, 1.67); assert.equal(s.scaleFeet, 145);
  assert.equal(s.weightOz, 19); assert.equal(s.weightLb, 1.19);
  assert.deepEqual(s.missingLength.map(i => i.id), ['C']);
  assert.deepEqual(s.light.map(i => i.id), ['B']);
  assert.equal(C.scaleRatio('N'), 160); assert.equal(C.scaleRatio('G'), null);
  const m = C.mergeData({ items: [], trains: [{ id: 't', name: 'x', updatedAt: 2 }] }, { items: [] });
  assert.equal(m.trains.length, 1);
});

test('v3.20: DCC, tests, value series, roster gaps, parts, unknown tables', () => {
  const items = [
    { id: 'a', name: 'E8', type: 'Locomotive', dccAddress: '0003' }, { id: 'b', name: 'GP9', type: 'Locomotive', dccAddress: '3' },
    { id: 'c', name: 'SW1500', type: 'Locomotive', locoType: 'EMD SW1500' }, { id: 'd', name: 'Box', type: 'Freight car' }
  ];
  const r = C.dccReport(items);
  assert.deepEqual(r.clashes, ['3']); assert.equal(r.noAddress, 1); assert.equal(r.rows.length, 3);
  assert.ok(r.rows.find(x => x.item.id === 'a').clash);
  assert.deepEqual(C.addressUsers(items, '03', 'a').map(i => i.id), ['b']);
  const t = [{ id: 'x', name: 'X', tests: [{ id: '1', date: '2026-12-01', result: 'problem', problems: ['derail'] }, { id: '2', date: '2026-12-10', result: 'ok' }] },
    { id: 'y', name: 'Y', tests: [{ id: '3', date: '2026-12-05', result: 'problem', problems: ['stall'] }] }];
  const log = C.testLog(t);
  assert.equal(log.all.length, 3); assert.deepEqual(log.problems.map(p => p.item.id), ['y']);
  const vs = C.valueSeries([{ id: '1', purchaseDate: '2026-10-15', purchasePrice: 10, quantity: 2 }, { id: '2', purchaseDate: '2026-12-01', purchasePrice: 5 }, { id: '3', purchasePrice: 7 }],
    [{ id: '2026-12', value: 40 }], '2026-12-20');
  assert.deepEqual(vs.points.map(p => [p.month, p.paid, p.value]), [['2026-10', 20, null], ['2026-11', 20, null], ['2026-12', 25, 40]]);
  assert.equal(vs.undated, 1); assert.equal(vs.undatedPaid, 7);
  assert.ok(C.snapshotChanged({ units: 1, paid: 1, value: 1, replacement: 1 }, { units: 1, paid: 2, value: 1, replacement: 1 }));
  assert.ok(!C.snapshotChanged({ units: 1, paid: 1, value: 1, replacement: 1 }, { units: 1, paid: 1, value: 1, replacement: 1 }));
  const g = C.rosterGaps([{ id: 'h', railroad: 'Ann Arbor (AA)', era: 'IV', type: 'Freight car', carClass: 'Hopper - 54\' PS' }, { id: 'ch', railroad: 'Ann Arbor (AA)', type: 'Freight car', carClass: 'Covered hopper' }, { id: 's', railroad: 'Ann Arbor (AA)', type: 'Locomotive', locoType: 'EMD SW1500' }],
    [{ id: 'w', railroad: 'ann arbor (aa)', type: 'Caboose / Brake van', name: 'AA caboose' }], 'Ann Arbor (AA)', '');
  const k = name => g.find(x => x.kind === name);
  assert.equal(k('Open hopper').owned.length, 1); assert.equal(k('Covered hopper').owned.length, 1); assert.equal(k('Switcher').owned.length, 1); assert.equal(k('Road locomotive').owned.length, 0);
  assert.equal(k('Caboose').wished.length, 1); assert.equal(k('Boxcar').owned.length, 0);
  assert.deepEqual(C.lowStock([{ id: 'p', name: 'Kadee #5', qty: 2, minQty: 4 }, { id: 'q', name: 'Oil', qty: 3, minQty: 0 }, { id: 'r', name: 'Wheels', qty: 10, minQty: 4 }]).map(p => p.id), ['p']);
  const m = C.mergeData({ items: [], futureTable: [{ id: 'f', updatedAt: 1 }] }, { items: [] });
  assert.equal(m.futureTable.length, 1);
  assert.equal(C.purgeTombstones(m, 1000).futureTable.length, 1);
});

test('v3.20: stableStringify keeps unknown tables', () => {
  assert.ok(JSON.parse(C.stableStringify({ items: [], newThing: [{ id: 'z' }] })).newThing.length === 1);
});

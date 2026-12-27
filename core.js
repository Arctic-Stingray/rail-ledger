/* Rail Ledger core logic: pure functions, no DOM. Runs in the browser and in Node (for tests). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Core = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TABLES = ['items', 'preorders', 'wishlist', 'lists', 'trains', 'parts', 'snapshots']; // trains (v3.19): { id, name, notes, cars: [item ids in order] }
  const RECORD_TABLES = ['items', 'preorders', 'wishlist']; // 'lists' holds pick-list entries (Manufacturer, Railroad, Era)
  const TYPES = ['Locomotive', 'Passenger car', 'Freight car', 'Multiple unit', 'Caboose / Brake van', 'Accessory', 'Building', 'Track / Turnout', 'Controller / DCC', 'Decoder', 'Other'];
  const CONDITIONS = ['New (NIB)', 'Like New', 'Used', 'Needs Repair']; // 3.7: also an editable list (see PICK_LISTS)
  // Which types show the Power / Locomotive type fields, and which show Car class.
  const LOCO_TYPES = ['Locomotive', 'Multiple unit'], CAR_TYPES = ['Freight car', 'Passenger car', 'Caboose / Brake van'];
  const PREORDER_STATUSES = ['Ordered', 'Shipped', 'Delayed', 'Received', 'Cancelled'];
  const OUTSTANDING = ['Ordered', 'Shipped', 'Delayed'];
  const PRIORITIES = ['High', 'Medium', 'Low'];

  const ITEM_COLUMNS = [
    ['name', 'Name'], ['assetId', 'Asset ID'], ['type', 'Type'], ['manufacturer', 'Manufacturer'], ['productLine', 'Product line'], ['productCode', 'Product code'], ['upc', 'UPC / barcode'],
    ['railroad', 'Railroad / Railway'], ['roadNumber', 'Road number'], ['scale', 'Scale'], ['era', 'Era'], ['livery', 'Livery'],
    ['power', 'Power'], ['locoType', 'Locomotive type'], ['carClass', 'Car class'],
    ['condition', 'Condition'], ['quantity', 'Quantity'], ['purchaseDate', 'Purchase date'],
    ['purchasePrice', 'Purchase price'], ['currentValue', 'Current value'], ['replacementValue', 'Replacement value'],
    ['vendor', 'Vendor'], ['location', 'Location'], ['dccSound', 'DCC / sound'], ['dccAddress', 'DCC address'], ['decoder', 'Decoder brand'], ['decoderType', 'Decoder type'], ['decoderVersion', 'Decoder version'],
    ['carLength', 'Car length (in)'], ['carWeight', 'Car weight (oz)'],
    ['cvs', 'CVs'], ['serviceIntervalMonths', 'Service interval (months)'], ['lastServiced', 'Last serviced'], ['notes', 'Notes']
  ];
  const PREORDER_COLUMNS = [
    ['name', 'Name'], ['type', 'Type'], ['manufacturer', 'Manufacturer'], ['productLine', 'Product line'], ['productCode', 'Product code'], ['upc', 'UPC / barcode'], ['scale', 'Scale'],
    ['cost', 'Cost each'], ['quantity', 'Quantity'], ['deposit', 'Deposit paid'], ['vendor', 'Vendor'], ['orderNumber', 'Order #'],
    ['dateOrdered', 'Date ordered'], ['expectedDelivery', 'Expected delivery'], ['status', 'Status'], ['url', 'Website link'], ['notes', 'Notes']
  ];
  const WISHLIST_COLUMNS = [
    ['name', 'Name'], ['type', 'Type'], ['manufacturer', 'Manufacturer'], ['productLine', 'Product line'], ['productCode', 'Product code'], ['upc', 'UPC / barcode'], ['scale', 'Scale'],
    ['railroad', 'Railroad / Railway'], ['era', 'Era'], ['price', 'Price'], ['vendor', 'Vendor'], ['url', 'Website link'], ['priority', 'Priority'], ['notes', 'Notes']
  ];
  const NUMERIC = new Set(['quantity', 'purchasePrice', 'currentValue', 'replacementValue', 'serviceIntervalMonths', 'cost', 'deposit', 'price', 'carLength', 'carWeight']);

  function uid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function emptyData() { return { version: 1, items: [], preorders: [], wishlist: [], lists: [], trains: [], parts: [], snapshots: [] }; }

  /* ---------- merge (last-write-wins per record, with tombstones) ---------- */
  function mergeTable(a, b) {
    const map = new Map();
    for (const rec of a || []) map.set(rec.id, rec);
    for (const rec of b || []) {
      const cur = map.get(rec.id);
      if (!cur) { map.set(rec.id, rec); continue; }
      const ca = cur.updatedAt || 0, cb = rec.updatedAt || 0;
      if (cb > ca) map.set(rec.id, rec);
      else if (cb === ca && rec.deleted && !cur.deleted) map.set(rec.id, rec);
    }
    return [...map.values()].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  }

  function mergeData(local, remote) {
    const out = emptyData();
    for (const t of TABLES) out[t] = mergeTable(local && local[t], remote && remote[t]);
    // v3.20: tables added by a newer version are merged too, so an older device never drops them.
    for (const src of [local, remote]) for (const t of Object.keys(src || {})) if (!(t in out) && Array.isArray(src[t])) out[t] = mergeTable(local && local[t], remote && remote[t]);
    return out;
  }

  function purgeTombstones(data, olderThanMs, now) {
    const cutoff = (now == null ? Date.now() : now) - olderThanMs;
    const out = emptyData();
    for (const t of TABLES) out[t] = t === 'lists' ? (data[t] || []).slice() : (data[t] || []).filter(r => !(r.deleted && (r.updatedAt || 0) < cutoff));
    for (const t of Object.keys(data || {})) if (!(t in out) && Array.isArray(data[t])) out[t] = data[t].slice();
    return out;
  }

  function stableStringify(data) {
    const sorted = emptyData();
    const extra = Object.keys(data || {}).filter(t => !(t in sorted) && Array.isArray(data[t])).sort();
    for (const t of TABLES.concat(extra)) sorted[t] = [...(data[t] || [])].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    return JSON.stringify(sorted);
  }

  function live(list) { return (list || []).filter(r => !r.deleted); }

  /* ---------- conflict detection (same record edited on two devices between syncs) ---------- */
  // base maps "table/id" -> updatedAt of that record as of this device's last successful sync.
  function syncBase(data) {
    const base = {};
    for (const t of TABLES) for (const r of (data && data[t]) || []) base[t + '/' + r.id] = r.updatedAt || 0;
    return base;
  }
  function sameContent(a, b) {
    const strip = r => { const o = Object.assign({}, r); delete o.updatedAt; return JSON.stringify(Object.keys(o).sort().map(k => [k, o[k]])); };
    return strip(a) === strip(b);
  }
  // Returns [{ table, id, kept, lost, keptFrom: 'this'|'other' }] for records changed on both sides since base.
  function findConflicts(local, remote, base) {
    const out = [];
    if (!base || !remote) return out;
    for (const t of RECORD_TABLES) {
      const rmap = new Map(((remote && remote[t]) || []).map(r => [r.id, r]));
      for (const l of (local && local[t]) || []) {
        const r = rmap.get(l.id), b = base[t + '/' + l.id];
        if (!r || b === undefined) continue;
        const lu = l.updatedAt || 0, ru = r.updatedAt || 0;
        if (lu <= b || ru <= b) continue;      // only one side changed
        if (l.deleted && r.deleted) continue;
        if (sameContent(l, r)) continue;       // both made the same change
        const winner = mergeTable([l], [r])[0];
        const keptLocal = winner === l;
        out.push({ table: t, id: l.id, kept: winner, lost: keptLocal ? r : l, keptFrom: keptLocal ? 'this' : 'other' });
      }
    }
    return out;
  }



  /* ---------- pick lists (drop-downs the user can add to and remove from) ---------- */
  // Each entry is a record in data.lists: { id: '<list>:<lowercased value>', list, value, updatedAt }.
  // The id is built from the value, so every device that seeds or adds the same value makes the same record,
  // and a delete on one device (a tombstone, kept forever) removes it everywhere.
  const PICK_LISTS = [['manufacturer', 'Manufacturer'], ['railroad', 'Railroad / Railway'], ['era', 'Era'], ['vendor', 'Vendor'], ['decoder', 'Decoder brand'], ['decoderType', 'Decoder type'],
    ['productLine', 'Product line'], ['locoType', 'Locomotive type'], ['carClass', 'Car class'], ['power', 'Power'], ['dccSound', 'DCC / sound'], ['condition', 'Condition']];
  // Starting values, added once per collection. A later group is added when an update brings new lists.
  const PICK_SEED_GROUPS = [['seed:v1', {"manufacturer": ["Accurail", "Athearn", "Atlas", "Bachmann", "Bowser", "Broadway Limited", "ExactRail", "Intermountain", "Kadee", "Kato", "Life-Like", "Mantua", "Micro-Trains", "Prairie Shadows", "Rapido", "Rivarosi", "ScaleTrains", "Stewart Hobbies", "Tangent", "Walthers"], "railroad": ["Aberdeen, Carolina and Western (ACWR)", "ACF", "Alabama and Tennessee River Railway (ATN)", "Algoma Central (AC)", "American Colloid Company", "Amtrak (AMTK)", "Amtrak California (CDTX)", "Ann Arbor (AA)", "Apalachicola Northern (AN)", "Arizona and California (ARZC)", "Atchison, Topeka and Santa Fe (ATSF)", "Atlanta & St. Andrews Bay (ASAB)", "Atlantic Coast Line (ACL)", "Baltimore & Ohio (B&O)", "Bangor & Aroostook (BAR)", "Belt Railway of Chicago (BRC)", "Berwind White Mining", "Bessemer and Lake Erie (BLE)", "Bethlehem Mines", "BNSF", "Borg Warner", "Boston & Maine (BM)", "Burlington Junction Railway (BJRY)", "Burlington Northern (BN)", "Canadian Forest Products", "Canadian National (CN)", "Canadian Pacific (CP)", "Cargill (CRGX)", "Carolina & Northwestern", "CDOT Conncticut (CDOT)", "Central California Traction Company (CCT)", "Central of Georgia Railroad (CG)", "Central of New Jersey (CNJ)", "Charleston and Western Carolina (C&WC)", "Chehalis Western (CWWR)", "Chesapeake & Ohio (C&O)", "Chessie (B&O)", "Chessie (C&O)", "Chicago & Eastern Illinois (C&EI)", "Chicago & Northwestern (CNW)", "Chicago, Burlington & Quincy (CB&Q)", "Cimarron Valley Railroad (CVR)", "CIT Group/Capital Finance", "Claremont & Concord", "Clinchfield", "Coastal Transportation", "Colorado and Southern (C&S)", "Connecticut Company", "Conrail (CR)", "Corn Products", "Cotton Belt (SSW)", "CSX (CSXT)", "Dakota, Minnesota & Eastern (DME)", "Dakota, Missouri Valley and Western Railroad (DMVW)", "Delaware & Hudson (D&H)", "Delaware, Lackawanna & Western (DL&W)", "Delaware-Lackawanna (DL)", "Demonstrator", "Denver & Rio Grande Western (D&RGW)", "Detroit, Toledo and Ironton (DTI)", "Duluth Missabe & Iron Range (DM&IR)", "Electro-Motive Diesel Demonstrator (EMDX)", "El Paso & Southwestern (EPSW)", "Erie Lackawanna (EL)", "Erie Railroad (ERIE)", "EXO", "Farmers Elevator (FEIX)", "Farmrail (GNBC)", "Ferrocarriles Nacionales de Mexico (FNM)", "Ferromex (FXE)", "Florida East Coast (FEC)", "Foster Townsend Rail Logistics (FTRL)", "GATX Rail Locomotive Group (GMTX)", "Genessee Valley", "Georgia Central Railway (GC)", "Georgia Pacific (GP)", "Gifford Hill (GIHX)", "Golden West (GVSR)", "Governmnet of Canada", "Grain Train", "Grand Trunk Western (GTW)", "Greater Winnipeg Water District", "Great Lakes Central Railroad (GLC)", "Great Northern (GN)", "Great Western Railway of Colorado (GWR) (OMLX)", "Green Bay & Western (GBW)", "Greenbrier, Cheat & Elk", "Guilford Rail System (B&M)", "Guilford Rail System (GRS)", "Guilford Rail System (MEC)", "Guilford Rail System (ST)", "Gulf Mobile & Ohio", "Hamersley", "Helm Leasing (HLCX)", "Hudson Bay Railway (HBRY)", "Illinois Central (IC)", "Indiana Harbor Belt (IHB)", "Kansas City Southern (KCS)", "Lehigh Valley (LV)", "LMX", "Louisville & Nashville (L&N)", "Louisville and Indiana (LIRC)", "Louisville and Indiana Railroad (LIRC)", "M. Lummus RR Construction Co.", "Maine Central (MEC)", "Maryland & Pennsylvania", "McCloud River (MR)", "Metra (METX)", "Metrolink (SCAX)", "Metro North Commuter Railroad (MNCR)", "Middletown & New Jersey", "MidSouth Railcorp (MSRC)", "Milwaukee Road (MILW)", "Minneapolis, Northfield & Southern (MNS)", "Missouri-Kansas-Texas (MKT)", "Missouri Pacific (MP)", "Monon (MON)", "Montana Rail Link (MRL)", "Morrison Knudsen (MKCX)", "Mower Lumber Co.", "National of Mexico (NdeM)", "National Railway Eqiuipment Company (NREX)", "New Haven (NH)", "New Jersey Transit (NJT)", "New York, Ontario & Western (NYO&W)", "New York, Susquehanna and Western (NYO&W)", "New York and Atlantic Railway (NYA)", "Nickel Plate Road (NKP)", "Norfolk & Western (NW)", "Norfolk Southern (NS)", "Northern Pacific (NP)", "Oakway Leasing (OWY)", "Ontario Northland (ONT)", "Pan Am (MEC)", "Pee Dee River Railway (PDRR)", "Penn Central (PC)", "Pennsylvania (PRR)", "Potash Corp.", "Pioneer Industrial Railroad (PRY) (PNRC)", "Pittsburgh & Lake Erie", "PPLX", "PTTX", "Providence and Worcester (PW)", "Quebec Gatineau (QGRY)", "Quebec North Shore (QNSL)", "Reading & Northern (RBMN)", "Reading (RDG)", "Red River Lumber", "Richmond, Fredericksburg, and Potomac (RF&P)", "Rock Island (CRIP)", "Rock Island (RI)", "Saskatchewan", "Seaboard Air Line (SAL)", "Seaboard Coast Line (SCL)", "Seaboard System (SBD)", "Shaeffer", "Soo Line (SOO)", "South Carolina Public Railway (SCRX)", "South Central Florida Express, Inc. (SCXF) (USSG)", "Southern (SOU)", "Southern Pacific (SP)", "Spokane, Portland and Seattle (SP&S)", "St Louis - San Francisco \"Frisco\" (SLSF)", "Texas Mexican Railway (TM)", "Tishomingo Railroad", "Trailer Train (DTTX)", "Trinity (TTAX)", "Undecorated", "Union Pacific (UP)", "Unlettered", "US Air Force (USAF)", "US Army (USAX)", "VIA Rail Canada (VIA)", "Virginian (VGN)", "Wabash (WAB)", "Webb Asset Management/Watco (WAMX)", "West Coast Express (WCE)", "Western Maryland (WM)", "Western Pacific (WP)", "Wheeling and Lake Erie Railway (WLE)", "Wisconsin & Southern (WSOR)", "Wisconsin Central (WC)", "Wonder Bread"], "era": ["I (pre-1900)", "II (1900s-1920s)", "III (1930s-1940s)", "IV (1950s-1960s)", "V (1970s-1980s)", "VI (1990s-present)"]}], ['seed:v2', {"vendor": ["Broadway Limited", "Midwest Model Railroad", "Overland Hobbies", "Toy Train Heaven", "Trainworld"], "decoder": ["Bachmann", "Broadway Limited", "ESU", "SoundTraxx"], "decoderType": ["Paragon 3", "Paragon 4", "Blunami", "Econami", "Tsunami"]}], ['seed:v3', {"productLine": ["Executive Line", "Genesis", "Gold Line", "Gold Series", "Hybrid Brass", "Kit", "Mainline", "Master Series", "Operator", "Paragon 4", "Platinum Series", "Proto", "Proto 1000", "Proto 2000", "Ready-to-Roll", "Rivet Counter", "Roundhouse", "Silver Series", "Trainline", "Trainman"], "locoType": ["Alco 4-8-4", "Alco FA-1", "Alco HH660", "Alco PA", "Alco PA-1", "Alco RS-1", "Alco RS-3", "Alco S-2", "Alco S-4", "Baldwin AS-16", "Baldwin DS 4-4-1000", "CFB-16-4", "EMD E7A", "EMD E8/9", "EMD E8A", "EMD F3A", "EMD F3A/B", "EMD F3B", "EMD F40PH", "EMD F7A", "EMD F7A/A", "EMD F7A/B", "EMD F7B", "EMD FP45", "EMD FP7", "EMD GP15-1", "EMD GP30", "EMD GP35", "EMD GP38", "EMD GP38-2", "EMD GP39-2 Phase I", "EMD GP40", "EMD GP40-2", "EMD GP40-2L", "EMD GP7", "EMD GP9", "EMD GP9M", "EMD MP15AC", "EMD SD24", "EMD SD38", "EMD SD39", "EMD SD40-2", "EMD SD40M-2", "EMD SD40U", "EMD SD45", "EMD SD50", "EMD SD60M", "EMD SD70ACe", "EMD SD70M-2", "EMD SD90MAC", "EMD SW1200", "EMD SW7", "GE C39-8", "GE C40-B", "GE C44-9W", "GE ES44AC", "GE GG-1", "GE P42DC", "GE Tier 4 GEVO", "GE U28C", "GE U28CG", "GE U30C", "GE U33B", "GE U36B", "Hopper - 2 Bay - 34'", "Mikado K-2", "MLW M630", "PRR E6 4-4-2", "PRR J1", "PRR Q2 Duplex", "USRA 2-8-2"], "carClass": ["100 Ton 2 Bay Hopper 34'", "100 Ton 4 Bay Hopper", "250-Ton Crane Car", "70 Ton 12 PNL Triple Hopper H39", "70 Ton 13 PNL Triple Hopper H37", "70 Ton 14 PNL Hopper", "70 Ton 9 Panel AAR", "70 Ton Covered Hopper", "Boxcar", "Boxcar - 36' Wood Box Car", "Boxcar - 40'", "Boxcar - 40' AAR Modified", "Boxcar - 40' Insulated Steel", "Boxcar - 40' Plug Door", "Boxcar - 40' Welded Steel Boxcar", "Boxcar - 50' Double Door Plug", "Bulkhead Flatcar", "Caboose", "Coach - Super Continental Line", "Container", "Covered Hopper", "Covered Hopper - 50' PS2 2893", "Covered Hopper - ACF 3 Bay", "Dome Lounge", "Flatcar - 52' Depressed Center", "Flatcar - 60' Pullman Standard", "Gondola", "Hooper Offset", "Hopper", "Hopper - 2 Bay - 34'", "Hopper - 2 Bay - 36'", "Hopper - 2 Bay - 37' - 2980 cu ft.", "Hopper - 2 Bay -Gla", "Hopper - 3 Bay - 4750 cu ft.", "Hopper - 3800 cu ft", "Hopper - 4 Bay - Clamshell", "Hopper - 5250", "Hopper - 54' PS", "Hopper - 56' Centerflow", "Hopper - ACF Centerflow", "Hopper - Grain", "Husky Stack Car", "Intermodal Well Car", "Other", "Passenger Car", "Railgon Gondola", "Spine Car", "Tank Car", "Trailer/Chassis", "Well Car - 40'"], "power": ["Diesel", "Electric", "Steam"], "dccSound": ["DC", "DCC Ready", "DCC Equipped", "DCC Sound"], "condition": ["New (NIB)", "Like New", "Used", "Needs Repair"], "decoderType": ["LokSound", "Paragon 2"]}]];
  const PICK_SEED = {};
  for (const g of PICK_SEED_GROUPS) for (const k of Object.keys(g[1])) PICK_SEED[k] = (PICK_SEED[k] || []).concat(g[1][k]);
  // Spelling fixes for values an earlier seed added: [marker, [[list, old, new], ...]]. Run once per collection.
  const PICK_FIXES = [['fix:v3-era', [['era', 'V( 1970s-1980s)', 'V (1970s-1980s)'], ['era', 'II (1900-1920s)', 'II (1900s-1920s)']]]];
  function listKey(list, value) { return list + ':' + String(value || '').trim().toLowerCase(); }
  function listValues(data, list) {
    const pre = list + ':';
    return live(data && data.lists).filter(r => r.id.startsWith(pre) && r.value).map(r => r.value).sort((a, b) => a.localeCompare(b));
  }
  function onList(data, list, value) {
    const r = ((data && data.lists) || []).find(x => x.id === listKey(list, value));
    return !!r && !r.deleted;
  }
  // Adds the starting lists once per collection. Seed entries carry updatedAt 1 so any real edit or delete wins.
  function seedLists(data) {
    const lists = (data.lists || []).slice(), have = new Set(lists.map(r => r.id));
    let changed = false;
    for (const [marker, seed] of PICK_SEED_GROUPS) {
      if (have.has(marker)) continue;
      for (const list of Object.keys(seed)) for (const value of seed[list]) {
        const id = listKey(list, value); if (have.has(id)) continue;
        have.add(id); lists.push({ id, list, value, updatedAt: 1 });
      }
      have.add(marker); lists.push({ id: marker, updatedAt: 1 }); changed = true;
    }
    let items = data.items;
    for (const [marker, fixes] of PICK_FIXES) {
      if (have.has(marker)) continue;
      for (const [list, from, to] of fixes) {
        const oldId = listKey(list, from), k = lists.findIndex(r => r.id === oldId);
        // Only replace the untouched seed entry (updatedAt 1); a tombstone at 2 still loses to any real edit.
        if (k >= 0 && !lists[k].deleted && (lists[k].updatedAt || 0) <= 1) lists[k] = { id: oldId, deleted: true, updatedAt: 2 };
        const newId = listKey(list, to);
        if (!have.has(newId)) { have.add(newId); lists.push({ id: newId, list, value: to, updatedAt: 1 }); }
        if (items && items.some(i => !i.deleted && i[list] === from)) items = items.map(i => !i.deleted && i[list] === from ? Object.assign({}, i, { [list]: to, updatedAt: Date.now() }) : i);
      }
      have.add(marker); lists.push({ id: marker, updatedAt: 1 }); changed = true;
    }
    return changed ? Object.assign({}, data, { lists, items }) : data;
  }
  // Values used in records but missing from a list (for "add values already in use").
  function valuesNotOnList(data, list) {
    const seen = new Map();
    for (const t of RECORD_TABLES) for (const r of live(data && data[t])) {
      const v = String(r[list] || '').trim(); if (!v || onList(data, list, v)) continue;
      const k = v.toLowerCase(); if (!seen.has(k)) seen.set(k, v);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }

  /* ---------- numbers & dates ---------- */
  function num(v) {
    if (v === null || v === undefined || v === '') return 0;
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
    return isFinite(n) ? n : 0;
  }
  function qty(r) { const q = Math.floor(num(r.quantity)); return q > 0 ? q : 1; }

  // Extra units: every car beyond the first on records with a quantity of 2 or more.
  function duplicateUnits(items) {
    const list = live(items).filter(i => qty(i) > 1);
    return { records: list.length, units: list.reduce((n, i) => n + qty(i) - 1, 0) };
  }

  function isDate(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s); }
  function parseDate(s) { return isDate(s) ? new Date(s + 'T00:00:00Z') : null; }
  function fmtDate(d) { return d.toISOString().slice(0, 10); }
  function addMonths(s, n) {
    const d = parseDate(s); if (!d) return null;
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + n, day = d.getUTCDate();
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return fmtDate(new Date(Date.UTC(y, m, Math.min(day, last))));
  }
  function daysBetween(a, b) { // b - a in whole days
    const da = parseDate(a), db = parseDate(b);
    if (!da || !db) return null;
    return Math.round((db - da) / 86400000);
  }
  function todayStr(now) { const d = now ? new Date(now) : new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

  /* ---------- car weight (v3.13): NMRA RP-20.1 Car Weight, revised 5/19/98 ---------- */
  // Recommended weight in ounces = initial weight + per-inch weight × car BODY length in inches (not over couplers).
  // RP-20.1 gives no tolerance and covers only these scales (no Z, OO, G or On30).
  const NMRA_WEIGHT = {
    source: 'NMRA RP-20.1 Car Weight (5/19/98)',
    url: 'https://nmra.com/sites/default/files/standards/sandrp/General/RP/rp-20.1.pdf',
    scales: [
      { scale: 'O', initial: 5, perInch: 1 }, { scale: 'On3', initial: 1.5, perInch: 0.75 },
      { scale: 'S', initial: 2, perInch: 0.5 }, { scale: 'Sn3', initial: 1, perInch: 0.5 },
      { scale: 'HO', initial: 1, perInch: 0.5 }, { scale: 'HOn3', initial: 0.75, perInch: 0.375 },
      { scale: 'TT', initial: 0.75, perInch: 0.375 }, { scale: 'N', initial: 0.5, perInch: 0.15 }
    ]
  };
  const OZ_TO_G = 28.349523125;
  function nmraWeightRow(scale) { // "HO", "HO 1:87", "0n3" → table row; On30, OO, Z, G → null
    const n = String(scale || '').toUpperCase().replace(/\(?1:\d+(\.\d+)?\)?/g, '').replace(/SCALE/g, '').replace(/\s+/g, '').replace(/^0/, 'O');
    if (!n) return null;
    const rows = NMRA_WEIGHT.scales.slice().sort((a, b) => b.scale.length - a.scale.length);
    for (const r of rows) {
      const k = r.scale.toUpperCase();
      if (n === k || (n.startsWith(k) && !/[A-Z0-9]/.test(n[k.length]))) return r;
    }
    return null;
  }
  function recommendedWeight(scale, lengthIn) { // ounces, rounded to 0.01, or null
    const r = nmraWeightRow(scale), len = num(lengthIn);
    if (!r || !(len > 0)) return null;
    return Math.round((r.initial + r.perInch * len) * 100) / 100;
  }
  // { status: 'noscale'|'nolength'|'noweight'|'ok'|'light'|'heavy', recommended, low, high, tolPct, diff, row }.
  // "ok" = actual within recommended ± tolPct percent (default 2%, the user's own allowance; RP-20.1 sets none).
  const WEIGHT_TOL_DEFAULT = 2;
  function weightTol(p) { const n = typeof p === 'number' ? p : parseFloat(String(p == null ? '' : p).replace(',', '.')); return Number.isFinite(n) && n >= 0 ? Math.min(n, 50) : WEIGHT_TOL_DEFAULT; }
  function weightCheck(item, tolPct) {
    const tol = weightTol(tolPct);
    const row = nmraWeightRow(item && item.scale), len = num(item && item.carLength);
    const base = { recommended: null, low: null, high: null, tolPct: tol, diff: null, row };
    if (!row) return Object.assign(base, { status: 'noscale', row: null });
    if (!(len > 0)) return Object.assign(base, { status: 'nolength' });
    const recommended = recommendedWeight(item.scale, len);
    const r2 = x => Math.round(x * 100) / 100;
    const low = r2(recommended * (1 - tol / 100)), high = r2(recommended * (1 + tol / 100));
    Object.assign(base, { recommended, low, high });
    const w = item.carWeight === '' || item.carWeight == null ? null : num(item.carWeight);
    if (w == null || !(w > 0)) return Object.assign(base, { status: 'noweight' });
    const diff = r2(w - recommended);
    return Object.assign(base, { diff, status: w >= low - 1e-9 && w <= high + 1e-9 ? 'ok' : w < low ? 'light' : 'heavy' });
  }

  /* ---------- automatic backups (v3.18) ---------- */
  const BACKUP_RE = /^rail-ledger-backup-(\d{4}-\d{2}-\d{2})\.json$/;
  function backupName(day) { return 'rail-ledger-backup-' + day + '.json'; }
  // files: [{ id, name }] from the Backups folder. Returns { due, latest, remove: [ids beyond `keep`] }
  function backupPlan(files, today, everyDays, keep) {
    const dated = (files || []).map(f => { const m = String(f.name || '').match(BACKUP_RE); return m ? { id: f.id, day: m[1] } : null; }).filter(Boolean).sort((a, b) => b.day.localeCompare(a.day));
    const latest = dated.length ? dated[0].day : '';
    const due = !latest || daysBetween(latest, today) >= everyDays;
    const keepN = due ? keep - 1 : keep; // a new one is about to be added
    return { due, latest, remove: dated.slice(Math.max(0, keepN)).map(f => f.id) };
  }

  /* ---------- install helper (v3.16) ---------- */
  // Works out which device and browser the page is open in, to show the right install steps.
  // device: 'ipad' | 'iphone' | 'mac' | 'other'; browser: 'safari' | 'chrome' | 'edge' | 'firefox' | 'other'
  function detectDevice(ua, maxTouchPoints) {
    ua = String(ua || '');
    const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && (maxTouchPoints || 0) > 1); // iPadOS asks for the desktop site
    const device = ipad ? 'ipad' : /iPhone|iPod/.test(ua) ? 'iphone' : /Macintosh|Mac OS X/.test(ua) ? 'mac' : 'other';
    let browser = 'other';
    if (/Edg(A|iOS)?\//.test(ua)) browser = 'edge';
    else if (/CriOS|Chrome\//.test(ua)) browser = 'chrome';
    else if (/FxiOS|Firefox\//.test(ua)) browser = 'firefox';
    else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = 'safari';
    return { device, browser };
  }
  function appUrl(href) { // the address to install from, without index.html, query or #hash
    try { const u = new URL(href); return u.origin + u.pathname.replace(/index\.html$/, ''); } catch (e) { return ''; }
  }

  /* ---------- trains / consists (v3.19) ---------- */
  const SCALE_RATIO = { O: 48, ON3: 48, S: 64, SN3: 64, HO: 87.1, HON3: 87.1, OO: 76.2, TT: 120, N: 160, Z: 220 };
  function scaleRatio(scale) {
    const n = String(scale || '').toUpperCase().replace(/\(?1:\d+(\.\d+)?\)?/g, '').replace(/SCALE/g, '').replace(/\s+/g, '').replace(/^0/, 'O');
    return SCALE_RATIO[n] || null;
  }
  // train: { cars: [item ids] }. A deleted or missing model is skipped. Lengths in inches, weights in ounces.
  function trainStats(train, items, tolPct) {
    const byId = new Map(live(items).map(i => [i.id, i]));
    const list = ((train && train.cars) || []).map(id => byId.get(id)).filter(Boolean);
    let lengthIn = 0, weightOz = 0;
    const out = { units: list.length, locos: 0, cars: 0, missingLength: [], missingWeight: [], light: [], heavy: [], gone: ((train && train.cars) || []).length - list.length };
    for (const i of list) {
      const loco = LOCO_TYPES.includes(i.type);
      if (loco) out.locos++; else out.cars++;
      const len = num(i.carLength), w = num(i.carWeight);
      if (len > 0) lengthIn += len; else out.missingLength.push(i);
      if (w > 0) weightOz += w; else out.missingWeight.push(i);
      if (!loco) { const c = weightCheck(i, tolPct); if (c.status === 'light') out.light.push(i); else if (c.status === 'heavy') out.heavy.push(i); }
    }
    const ratio = list.length ? scaleRatio(list[0].scale) : null;
    out.lengthIn = Math.round(lengthIn * 100) / 100;
    out.lengthFt = Math.round(lengthIn / 12 * 100) / 100;
    out.scaleFeet = ratio ? Math.round(lengthIn * ratio / 12) : null;
    out.weightOz = Math.round(weightOz * 100) / 100;
    out.weightLb = Math.round(weightOz / 16 * 100) / 100;
    out.items = list;
    return out;
  }

  /* ---------- v3.20: DCC addresses ---------- */
  function normAddress(a) { const s = String(a == null ? '' : a).trim(); if (!s) return ''; return /^\d+$/.test(s) ? String(parseInt(s, 10)) : s.toLowerCase(); }
  // Every locomotive (and any model with an address). clash = another model uses the same address.
  function dccReport(items) {
    const rows = live(items).filter(i => LOCO_TYPES.includes(i.type) || normAddress(i.dccAddress)).map(i => ({ item: i, address: normAddress(i.dccAddress) }));
    const count = new Map(); rows.forEach(r => { if (r.address) count.set(r.address, (count.get(r.address) || 0) + 1); });
    rows.forEach(r => { r.clash = !!r.address && count.get(r.address) > 1; });
    rows.sort((a, b) => (!a.address - !b.address) || (/^\d+$/.test(a.address) && /^\d+$/.test(b.address) ? a.address - b.address : a.address.localeCompare(b.address)) || String(a.item.name || '').localeCompare(String(b.item.name || '')));
    const clashes = [...count.entries()].filter(([, n]) => n > 1).map(([a]) => a);
    return { rows, clashes, noAddress: rows.filter(r => !r.address).length };
  }
  function addressUsers(items, address, ignoreId) { const a = normAddress(address); return a ? live(items).filter(i => i.id !== ignoreId && normAddress(i.dccAddress) === a) : []; }

  /* ---------- v3.20: track test log (item.tests: [{ id, date, result: 'ok'|'problem', problems: [keys], where, note }]) ---------- */
  const TEST_PROBLEMS = [['derail', 'Derailed'], ['stall', 'Stalled or hesitated'], ['uncouple', 'Uncoupled by itself'], ['noise', 'Noisy or grinding'], ['short', 'Short circuit'], ['bind', 'Wobbled or bound up'], ['lights', 'Lights or sound fault'], ['other', 'Other']];
  function testProblemLabel(k) { const t = TEST_PROBLEMS.find(x => x[0] === k); return t ? t[1] : String(k); }
  function lastTest(item) { return ((item && item.tests) || []).filter(t => isDate(t.date)).slice().sort((a, b) => b.date.localeCompare(a.date))[0] || null; }
  function testLog(items) {
    const all = [];
    for (const i of live(items)) for (const t of i.tests || []) if (isDate(t.date)) all.push({ item: i, test: t });
    all.sort((a, b) => b.test.date.localeCompare(a.test.date));
    const problems = live(items).map(i => ({ item: i, test: lastTest(i) })).filter(x => x.test && x.test.result === 'problem').sort((a, b) => b.test.date.localeCompare(a.test.date));
    return { all, problems };
  }

  /* ---------- v3.20: value over time ---------- */
  function monthOf(d) { return String(d).slice(0, 7); }
  function nextMonth(m) { let [y, mo] = m.split('-').map(Number); mo++; if (mo > 12) { mo = 1; y++; } return y + '-' + String(mo).padStart(2, '0'); }
  function collectionTotals(items) { const r = insuranceReport(items, 0); return { units: r.units, paid: Math.round(r.paid * 100) / 100, value: Math.round(r.value * 100) / 100, replacement: Math.round(r.replacement * 100) / 100 }; }
  // snapshots table: one record per month, id 'YYYY-MM', with the totals recorded during that month.
  function snapshotRecord(items, today) { return Object.assign({ id: monthOf(today) }, collectionTotals(items)); }
  function snapshotChanged(prev, next) { return !prev || prev.deleted || ['units', 'paid', 'value', 'replacement'].some(k => num(prev[k]) !== num(next[k])); }
  // Cumulative amount paid by month (from purchase dates) plus the recorded value per month.
  function valueSeries(items, snapshots, today) {
    const list = live(items), byMonth = new Map(); let undated = 0, undatedPaid = 0;
    for (const i of list) { const p = num(i.purchasePrice) * qty(i); if (isDate(i.purchaseDate)) byMonth.set(monthOf(i.purchaseDate), (byMonth.get(monthOf(i.purchaseDate)) || 0) + p); else { undated++; undatedPaid += p; } }
    const snaps = live(snapshots).filter(s => /^\d{4}-\d{2}$/.test(s.id)).sort((a, b) => a.id.localeCompare(b.id));
    const months = [...byMonth.keys()].concat(snaps.map(s => s.id)).sort();
    const end = monthOf(today); if (!months.length) return { points: [], undated, undatedPaid };
    const points = []; let paid = 0, m = months[0];
    const snapMap = new Map(snaps.map(s => [s.id, s]));
    for (let guard = 0; m <= end && guard < 1200; guard++, m = nextMonth(m)) {
      paid += byMonth.get(m) || 0;
      const s = snapMap.get(m);
      points.push({ month: m, paid: Math.round(paid * 100) / 100, value: s ? num(s.value) : null });
    }
    return { points, undated, undatedPaid };
  }

  /* ---------- v3.20: what's missing for a railroad and era ---------- */
  const ROSTER_KINDS = [
    ['Road locomotive', 'Locomotive', i => LOCO_TYPES.includes(i.type) && !/switch|sw\d|nw\d|0-6-0|0-8-0/i.test(hay(i))],
    ['Switcher', 'Locomotive', i => LOCO_TYPES.includes(i.type) && /switch|sw\d|nw\d|0-6-0|0-8-0/i.test(hay(i))],
    ['Boxcar', 'Freight car', i => /box ?car|\bbox\b/i.test(hay(i))],
    ['Open hopper', 'Freight car', i => /hopper/i.test(hay(i)) && !/covered/i.test(hay(i))],
    ['Covered hopper', 'Freight car', i => /covered hopper|cov(ered)? hop|grain hopper|centerflow|airslide/i.test(hay(i))],
    ['Gondola', 'Freight car', i => /gondola|\bgon\b/i.test(hay(i))],
    ['Flatcar', 'Freight car', i => /flat ?car|bulkhead|centerbeam|\bflat\b/i.test(hay(i))],
    ['Tank car', 'Freight car', i => /tank/i.test(hay(i))],
    ['Refrigerator car (reefer)', 'Freight car', i => /reefer|refrigerator/i.test(hay(i))],
    ['Stock car', 'Freight car', i => /stock ?car|livestock/i.test(hay(i))],
    ['Auto rack / intermodal', 'Freight car', i => /auto ?rack|autorack|intermodal|well ?car|trailer|piggyback|container/i.test(hay(i))],
    ['Caboose', 'Caboose / Brake van', i => i.type === 'Caboose / Brake van' || /caboose|brake van/i.test(hay(i))],
    ['Passenger car', 'Passenger car', i => i.type === 'Passenger car' || /coach|passenger|sleeper|diner|baggage|observation|pullman/i.test(hay(i))]
  ];
  function hay(i) { return [i.carClass, i.locoType, i.name, i.type].join(' '); }
  const sameTxt = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  function rosterGaps(items, wishlist, railroad, era) {
    const pick = r => (!railroad || sameTxt(r.railroad, railroad)) && (!era || sameTxt(r.era, era));
    const own = live(items).filter(pick), wish = live(wishlist).filter(pick);
    return ROSTER_KINDS.map(([kind, type, test]) => ({ kind, type, owned: own.filter(test), wished: wish.filter(test) }));
  }

  /* ---------- v3.20: spare parts ---------- */
  const PART_CATEGORIES = ['Couplers', 'Wheelsets', 'Trucks', 'Decoders', 'Speakers', 'Lubricants', 'Cleaning supplies', 'Traction tires', 'Light bulbs / LEDs', 'Weights', 'Detail parts', 'Tools', 'Track parts', 'Other'];
  function lowStock(parts) { return live(parts).filter(p => num(p.minQty) > 0 && num(p.qty) <= num(p.minQty)).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))); }

  /* ---------- maintenance ---------- */
  // v3.18: models whose service is overdue or due within `days` (only models with a service interval and a start date).
  function serviceReminders(items, today, days) {
    const late = [], soon = [];
    for (const i of live(items)) {
      const d = serviceDue(i, today);
      if (!d || !d.due) continue;
      if (d.daysUntil < 0) late.push({ item: i, due: d.due, days: d.daysUntil });
      else if (d.daysUntil <= days) soon.push({ item: i, due: d.due, days: d.daysUntil });
    }
    const by = (a, b) => a.due.localeCompare(b.due) || String(a.item.name || '').localeCompare(String(b.item.name || ''));
    return { late: late.sort(by), soon: soon.sort(by) };
  }

  // v3.12 service checklist. loco: only for locomotives / multiple units; car: only for cars. Keys are stored on each service entry, so never rename a key.
  const SERVICE_TASKS = [
    { key: 'wheels', group: 'Wheels & trucks', label: 'Clean wheels', tip: 'Wipe the black gunk off the wheel treads with a cotton swab and track cleaner or isopropyl alcohol.' },
    { key: 'pickups', group: 'Wheels & trucks', label: 'Clean power pickups', loco: true, tip: 'Clean the metal wipers that rub on the wheels and carry power to the motor.' },
    { key: 'trucks', group: 'Wheels & trucks', label: 'Service trucks', tip: 'Trucks swivel freely, wheels spin smoothly, truck screws snug but not tight.' },
    { key: 'gauge', group: 'Wheels & trucks', label: 'Check wheel gauge', tip: 'Use an NMRA standards gauge so wheel sets are the right width and do not derail at turnouts.' },
    { key: 'traction', group: 'Wheels & trucks', label: 'Check traction tires', loco: true, tip: 'Rubber bands on some drive wheels. Replace if cracked, loose or missing.' },
    { key: 'couplers', group: 'Couplers', label: 'Align couplers', tip: 'Check height and centering with a coupler height gauge (for example Kadee #205). Knuckles open and close freely.' },
    { key: 'trippins', group: 'Couplers', label: 'Check trip pins', tip: 'The little hanging pin under the coupler. It should clear the rails and the top of turnouts.' },
    { key: 'gears', group: 'Drive', label: 'Clean gears', loco: true, tip: 'Brush out lint, hair and old dirty grease. Check for hair wrapped around axles too.' },
    { key: 'gearbox', group: 'Drive', label: 'Lubricate gearbox', loco: true, tip: 'A small dab of plastic-safe grease on the gears. Less is more.' },
    { key: 'oil', group: 'Drive', label: 'Oil motor & axle bearings', loco: true, tip: 'One tiny drop of plastic-safe light oil per bearing. Never oil the wheel treads.' },
    { key: 'motor', group: 'Drive', label: 'Check motor & drive', loco: true, tip: 'Runs smoothly and quietly at slow speed, with no grinding or stalling.' },
    { key: 'wiring', group: 'Electrical', label: 'Check wiring & connections', loco: true, tip: 'No loose, pinched or broken wires inside the shell.' },
    { key: 'lights', group: 'Electrical', label: 'Check lights', tip: 'Headlights, marker lights or interior lights all work.' },
    { key: 'dcc', group: 'Electrical', label: 'Test DCC & sound', loco: true, tip: 'Address answers, horn, bell and sound functions work.' },
    { key: 'weight', group: 'General', label: 'Check car weight', car: true, tip: 'Weigh it and enter the weight under Edit ▸ Car weight to compare with the NMRA recommendation. Light cars derail more.' },
    { key: 'body', group: 'General', label: 'Inspect body & details', tip: 'Look for loose handrails, broken details or a loose shell.' },
    { key: 'testrun', group: 'General', label: 'Test run', tip: 'Run it both directions, slow and fast, through turnouts and curves.' }
  ];
  function serviceTasksFor(item) {
    const t = item && item.type;
    if (LOCO_TYPES.includes(t)) return SERVICE_TASKS.filter(x => !x.car);
    if (CAR_TYPES.includes(t)) return SERVICE_TASKS.filter(x => !x.loco);
    return SERVICE_TASKS.slice();
  }
  function serviceTaskLabel(key) { const t = SERVICE_TASKS.find(x => x.key === key); return t ? t.label : String(key); }
  function lastDoneByTask(item) { // { taskKey: latest date }
    const out = {};
    for (const m of (item && item.maintenance) || []) for (const k of m.tasks || []) if (isDate(m.date) && (!out[k] || m.date > out[k])) out[k] = m.date;
    return out;
  }
  function serviceDue(item, today) {
    const months = Math.floor(num(item.serviceIntervalMonths));
    if (!months || months < 1) return null;
    const base = item.lastServiced || item.purchaseDate;
    if (!isDate(base)) return { due: null, daysUntil: null, overdue: false, neverServiced: true };
    const due = addMonths(base, months);
    const daysUntil = daysBetween(today, due);
    return { due, daysUntil, overdue: daysUntil < 0, neverServiced: !item.lastServiced };
  }

  /* ---------- reports ---------- */
  function insuranceReport(items, highValueThreshold) {
    const list = live(items);
    let paid = 0, value = 0, replacement = 0, units = 0;
    const rows = list.map(i => {
      const q = qty(i);
      const rep = num(i.replacementValue) || num(i.currentValue) || num(i.purchasePrice);
      const row = { item: i, qty: q, paid: num(i.purchasePrice) * q, value: (num(i.currentValue) || num(i.purchasePrice)) * q, replacement: rep * q, unitReplacement: rep };
      paid += row.paid; value += row.value; replacement += row.replacement; units += q;
      return row;
    });
    const threshold = highValueThreshold == null ? 200 : highValueThreshold;
    const high = rows.filter(r => r.unitReplacement >= threshold).sort((a, b) => b.unitReplacement - a.unitReplacement);
    return { records: list.length, units, paid, value, replacement, high, rows };
  }

  function summaryBy(items, key) {
    const m = new Map();
    for (const i of live(items)) {
      const k = (i[key] || '(none)').toString().trim() || '(none)';
      const cur = m.get(k) || { key: k, records: 0, units: 0, value: 0, paid: 0 };
      const q = qty(i);
      cur.records += 1; cur.units += q;
      cur.value += (num(i.currentValue) || num(i.purchasePrice)) * q;
      cur.paid += num(i.purchasePrice) * q;
      m.set(k, cur);
    }
    return [...m.values()].sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
  }

  function preorderSummary(preorders, today) {
    const list = live(preorders);
    const outstanding = list.filter(p => OUTSTANDING.includes(p.status || 'Ordered'));
    let total = 0, deposits = 0, units = 0, overdue = 0;
    for (const p of outstanding) {
      const q = qty(p);
      total += num(p.cost) * q; deposits += num(p.deposit); units += q;
      if (isDate(p.expectedDelivery) && p.expectedDelivery < today) overdue += 1;
    }
    return { count: outstanding.length, units, total, deposits, balance: Math.max(0, total - deposits), overdue };
  }

  /* ---------- pre-order reminders (v3.11) ---------- */
  // Open pre-orders whose expected delivery is past (late) or within `days` days (soon).
  function preorderReminders(preorders, today, days) {
    const win = Math.max(0, Math.floor(num(days)));
    const late = [], soon = [];
    for (const p of live(preorders)) {
      if (!OUTSTANDING.includes(p.status || 'Ordered') || !isDate(p.expectedDelivery)) continue;
      const d = daysBetween(today, p.expectedDelivery);
      if (d < 0) late.push({ record: p, days: d });
      else if (d <= win) soon.push({ record: p, days: d });
    }
    const by = (a, b) => a.days - b.days || String(a.record.name || '').localeCompare(String(b.record.name || ''));
    return { late: late.sort(by), soon: soon.sort(by) };
  }
  function icsText(s) { return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); }
  function icsFold(line) { // RFC 5545: lines over 75 octets are folded
    const out = []; let cur = '';
    for (const ch of line) { const n = new TextEncoder().encode(ch).length; if (new TextEncoder().encode(cur).length + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; } cur += ch; }
    out.push(cur); return out.join('\r\n ');
  }
  // Calendar file: one all-day event per open pre-order on its expected delivery date,
  // with an alert at 9 AM `days` days before and another at 9 AM on the day. Dates before `today` are skipped.
  function preorderICS(preorders, days, today, stampMs) {
    const d = Math.max(0, Math.floor(num(days)));
    const stamp = new Date(stampMs || Date.now()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const list = live(preorders).filter(p => OUTSTANDING.includes(p.status || 'Ordered') && isDate(p.expectedDelivery) && (!isDate(today) || p.expectedDelivery >= today));
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Rail Ledger//Pre-orders//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
    const alarm = (trigger, text) => ['BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:' + trigger, 'DESCRIPTION:' + icsText(text), 'END:VALARM'];
    for (const p of list) {
      const start = p.expectedDelivery.replace(/-/g, ''), end = fmtDate(new Date(parseDate(p.expectedDelivery).getTime() + 86400000)).replace(/-/g, '');
      const desc = [[p.manufacturer, p.productCode, p.scale].filter(Boolean).join(' '), p.vendor ? 'Vendor: ' + p.vendor : '', p.dateOrdered ? 'Ordered: ' + p.dateOrdered : '', 'Status: ' + (p.status || 'Ordered'), p.notes || ''].filter(Boolean).join('\n');
      lines.push('BEGIN:VEVENT', 'UID:preorder-' + p.id + '@rail-ledger', 'DTSTAMP:' + stamp, 'DTSTART;VALUE=DATE:' + start, 'DTEND;VALUE=DATE:' + end,
        'SUMMARY:' + icsText('Pre-order due: ' + (p.name || 'Model')), 'DESCRIPTION:' + icsText(desc), 'TRANSP:TRANSPARENT');
      const u = safeUrl(p.url); if (u) lines.push('URL:' + u);
      if (d > 0) lines.push(...alarm('-P' + (d - 1) + 'DT15H', (p.name || 'Pre-order') + ' is due in ' + d + ' day' + (d === 1 ? '' : 's')));
      lines.push(...alarm('PT9H', (p.name || 'Pre-order') + ' is due today'), 'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return { count: list.length, text: lines.map(icsFold).join('\r\n') + '\r\n' };
  }

  function findDuplicates(items, probe, ignoreId) {
    const code = (probe.productCode || '').trim().toLowerCase();
    const maker = (probe.manufacturer || '').trim().toLowerCase();
    if (!code) return [];
    return live(items).filter(i => i.id !== ignoreId &&
      (i.productCode || '').trim().toLowerCase() === code &&
      (!maker || !(i.manufacturer || '').trim() || (i.manufacturer || '').trim().toLowerCase() === maker));
  }

  // v3.18: groups of models that look like the same thing (same maker + product code, or same UPC).
  // A group can be fine (two of the same car); the report just puts them side by side.
  function duplicateGroups(items) {
    const groups = new Map(), norm = v => String(v || '').trim().toLowerCase().replace(/[\s\-_.#]/g, '');
    for (const i of live(items)) {
      const code = norm(i.productCode), maker = norm(i.manufacturer), upc = normBarcode(i.upc);
      const keys = [];
      if (code) keys.push('c:' + maker + '|' + code);
      if (upc && upc.length >= 8) keys.push('u:' + upc);
      for (const k of keys) { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
    }
    const seen = new Set(), out = [];
    for (const [k, list] of groups) {
      if (list.length < 2) continue;
      const sig = list.map(i => i.id).sort().join(',');
      if (seen.has(sig)) continue; seen.add(sig);
      out.push({ reason: k[0] === 'u' ? 'Same UPC / barcode' : 'Same maker and product code', items: list.slice().sort((a, b) => String(a.assetId || '').localeCompare(String(b.assetId || ''))) });
    }
    return out.sort((a, b) => String(a.items[0].name || '').localeCompare(String(b.items[0].name || '')));
  }

  /* ---------- CVs ---------- */
  function parseCVs(text) {
    const out = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      const m = line.match(/^\s*(?:CV)?\s*(\d{1,4})\s*[=:]\s*([^#]*?)\s*(?:#\s*(.*))?$/i);
      if (m) out.push({ cv: parseInt(m[1], 10), value: m[2], note: (m[3] || '').trim() });
    }
    return out.sort((a, b) => a.cv - b.cv);
  }
  function cvsToText(cvs) { return (cvs || []).map(c => 'CV' + c.cv + '=' + c.value + (c.note ? ' # ' + c.note : '')).join('\n'); }
  function cvsToCSV(cvs) { return (cvs || []).map(c => 'CV' + c.cv + '=' + c.value).join('; '); }
  function cvsFromCSV(s) {
    return parseCVs(String(s || '').split(/;/).join('\n'));
  }

  /* ---------- CSV ---------- */
  function parseCSV(text) {
    text = String(text || '').replace(/^\uFEFF/, '');
    const rows = []; let row = [], field = '', inQ = false, i = 0;
    while (i < text.length) {
      const c = text[i];
      if (inQ) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } inQ = false; i++; continue; }
        field += c; i++; continue;
      }
      if (c === '"') { inQ = true; i++; continue; }
      if (c === ',') { row.push(field); field = ''; i++; continue; }
      if (c === '\r') { i++; continue; }
      if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += c; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.some(f => String(f).trim() !== ''));
  }

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    // Neutralise spreadsheet formula injection for text cells.
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCSV(rows) { return rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'; }

  function recordsToCSV(records, columns) {
    const header = columns.map(c => c[1]);
    const rows = live(records).map(r => columns.map(([key]) => {
      if (key === 'cvs') return cvsToCSV(r.cvs);
      return r[key] === undefined ? '' : r[key];
    }));
    return toCSV([header, ...rows]);
  }

  function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
  const SYNONYMS = {
    name: ['name', 'model', 'description', 'title', 'item'], type: ['type', 'category', 'kind'],
    manufacturer: ['manufacturer', 'maker', 'brand', 'make'], productCode: ['productcode', 'catalogitemnumber', 'itemnumber', 'code', 'catalogue', 'catalog', 'catno', 'catalognumber', 'cataloguenumber', 'sku', 'partnumber', 'stocknumber'],
    railroad: ['railroadrailway', 'railroad', 'railway', 'roadname', 'road', 'company'], scale: ['scale', 'gauge'], era: ['era', 'period'], livery: ['livery', 'paintscheme', 'paint'],
    condition: ['condition'], quantity: ['quantity', 'qty', 'count'], purchaseDate: ['purchasedate', 'dateacquired', 'dateofpurchase', 'bought'],
    purchasePrice: ['purchaseprice', 'pricepaid', 'paid', 'cost'], currentValue: ['currentvalue', 'value', 'marketvalue'], replacementValue: ['replacementvalue', 'insurancevalue'],
    vendor: ['vendor', 'sellerstore', 'seller', 'retailer', 'shop', 'store', 'supplier', 'boughtfrom'], location: ['location', 'storagelocation', 'storage', 'box', 'storagebox'],
    dccAddress: ['dccaddress', 'address', 'loco address', 'locoaddress'], decoder: ['decoder', 'decoderbrand', 'dccmanufacturer'], decoderType: ['decodertype'], decoderVersion: ['decoderversion', 'decoderversionno', 'decoderversion#', 'firmware'], cvs: ['cvs', 'cv', 'cvsettings'],
    serviceIntervalMonths: ['serviceintervalmonths', 'serviceinterval', 'serviceevery'], lastServiced: ['lastserviced', 'lastservice', 'serviced'], notes: ['notes', 'note', 'comments', 'remarks'],
    cost: ['costeach', 'cost', 'price', 'unitprice', 'unitcost'], deposit: ['depositpaid', 'deposit'], orderNumber: ['order', 'ordernumber', 'orderno', 'ordernum', 'orderid'], dateOrdered: ['dateordered', 'ordered', 'orderdate'],
    expectedDelivery: ['expecteddelivery', 'expected', 'eta', 'delivery', 'duedate', 'expecteddate'], status: ['status'], url: ['websitelink', 'website', 'url', 'link'],
    price: ['price', 'cost', 'rrp'], priority: ['priority'],
    assetId: ['assetid', 'asset', 'inventoryid'], upc: ['upcbarcode', 'upcean', 'upc', 'ean', 'barcode'], productLine: ['productline', 'line', 'series'],
    roadNumber: ['roadnumber', 'roadno', 'carnumber', 'unitnumber'], power: ['power', 'powertype', 'motivepower'], locoType: ['locomotivetype', 'locotype'],
    carClass: ['carclass', 'class'], dccSound: ['dccsound', 'dcc', 'dccstatus', 'control']
  };

  function normalizeDateInput(s) {
    s = String(s || '').trim(); if (!s) return '';
    if (isDate(s)) return s;
    let m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
    if (m) return m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
    m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/); // assume day-first only if first > 12
    if (m) {
      let a = +m[1], b = +m[2];
      let day = a > 12 ? a : (b > 12 ? b : a), mon = a > 12 ? b : (b > 12 ? a : b);
      return m[3] + '-' + String(mon).padStart(2, '0') + '-' + String(day).padStart(2, '0');
    }
    return '';
  }

  function safeUrl(u) {
    u = String(u || '').trim(); if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try { const x = new URL(u); return (x.protocol === 'http:' || x.protocol === 'https:') ? x.href : ''; } catch (e) { return ''; }
  }

  function importCSV(text, columns, now) {
    const rows = parseCSV(text);
    if (rows.length < 2) return { records: [], skipped: 0 };
    const headers = rows[0].map(norm);
    const keys = columns.map(c => c[0]);
    const map = {}; // column index -> key
    headers.forEach((h, idx) => {
      for (const key of keys) {
        if (Object.values(map).includes(key)) continue;
        if ((SYNONYMS[key] || [norm(key)]).map(norm).includes(h) || norm(key) === h) { map[idx] = key; break; }
      }
    });
    const records = []; let skipped = 0; const t = now == null ? Date.now() : now;
    for (const r of rows.slice(1)) {
      const rec = { id: uid(), updatedAt: t };
      for (const [idx, key] of Object.entries(map)) {
        const raw = (r[idx] || '').trim();
        if (key === 'cvs') { const c = cvsFromCSV(raw); if (c.length) rec.cvs = c; continue; }
        if (NUMERIC.has(key)) { if (raw !== '') rec[key] = num(raw); continue; }
        if (/date|serviced|expected/i.test(key) && key !== 'status') { rec[key] = normalizeDateInput(raw); continue; }
        if (key === 'url') { rec.url = safeUrl(raw); continue; }
        rec[key] = raw;
      }
      if (!rec.name && !rec.productCode) { skipped++; continue; }
      if (!rec.name) rec.name = rec.productCode;
      records.push(rec);
    }
    return { records, skipped };
  }

  function itemFromPreorder(p, today) {
    return {
      id: uid(), updatedAt: Date.now(), name: p.name || '', type: p.type || '', manufacturer: p.manufacturer || '', productCode: p.productCode || '',
      scale: p.scale || '', quantity: qty(p), purchaseDate: today, purchasePrice: num(p.cost), replacementValue: num(p.cost),
      productLine: p.productLine || '', upc: p.upc || '', vendor: p.vendor || '', notes: p.notes || '', photos: (p.photos || []).map(ph => Object.assign({}, ph))
    };
  }
  // Ids of every photo that a model or pre-order still uses (v3.23).
  function photoIdsInUse(data) {
    const ids = new Set();
    for (const t of ['items', 'preorders']) for (const r of live(data && data[t])) for (const p of (r.photos || [])) ids.add(p.id);
    return ids;
  }

  /* ---------- QR labels (v3.5) ---------- */
  // Avery 5160 / 8160 / 18660 / 5260 sheet, US Letter, in inches: 3 across, 10 down, 1" x 2-5/8".
  const LABEL_SHEET = { name: 'Avery 5160', pageW: 8.5, pageH: 11, cols: 3, rows: 10, w: 2.625, h: 1, left: 0.1875, top: 0.5, pitchX: 2.75, pitchY: 1 };
  const PER_SHEET = LABEL_SHEET.cols * LABEL_SHEET.rows;
  // Lays labels out across sheets. start = first free position on the first sheet (1-30, across then down).
  function labelSlots(count, start) {
    const out = []; let pos = Math.min(PER_SHEET, Math.max(1, Math.floor(start) || 1)) - 1, page = 0;
    for (let n = 0; n < count; n++) {
      if (pos >= PER_SHEET) { page++; pos = 0; }
      const col = pos % LABEL_SHEET.cols, row = Math.floor(pos / LABEL_SHEET.cols);
      out.push({ page, pos: pos + 1, col, row, x: LABEL_SHEET.left + col * LABEL_SHEET.pitchX, y: LABEL_SHEET.top + row * LABEL_SHEET.pitchY });
      pos++;
    }
    return out;
  }
  // QR payload: the app's own address plus #b=<location> (storage box/shelf) or #m=<model id>.
  function labelLink(base, kind, value) { return String(base).replace(/#.*$/, '') + '#' + (kind === 'item' ? 'm' : 'b') + '=' + encodeURIComponent(value); }
  function parseLabelLink(text) {
    const m = String(text || '').match(/#(b|m)=([^#&]+)/);
    if (!m) return null;
    let v; try { v = decodeURIComponent(m[2]); } catch (e) { return null; }
    v = v.trim(); if (!v) return null;
    return { kind: m[1] === 'm' ? 'item' : 'location', value: v };
  }
  function sameLocation(a, b) { return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase() && String(a || '').trim() !== ''; }
  function itemsAt(items, loc) { return live(items).filter(i => sameLocation(i.location, loc)); }
  function locationCounts(items) {
    const m = new Map();
    for (const i of live(items)) {
      const l = String(i.location || '').trim(); if (!l) continue;
      const k = l.toLowerCase(), e = m.get(k) || { location: l, records: 0, units: 0 };
      e.records++; e.units += qty(i); m.set(k, e);
    }
    return [...m.values()].sort((a, b) => a.location.localeCompare(b.location, undefined, { numeric: true }));
  }

  /* ---------- Custom report (v3.9): pick any model columns ---------- */
  const MONEY_KEYS = new Set(['purchasePrice', 'currentValue', 'replacementValue', 'totalPaid', 'totalValue', 'totalReplacement']);
  const CUSTOM_COLUMNS = ITEM_COLUMNS.map(([key, label]) => [key, label]).concat([
    ['totalPaid', 'Total paid (price × qty)'], ['totalValue', 'Total current value (× qty)'], ['totalReplacement', 'Total replacement (× qty)'], ['nextService', 'Next service due'],
    ['recommendedWeight', 'NMRA recommended weight (oz)'], ['weightDiff', 'Weight vs NMRA (oz)']
  ]);
  const NUMBER_KEYS = new Set(['quantity', 'serviceIntervalMonths', 'carLength', 'carWeight', 'recommendedWeight', 'weightDiff']);
  const NO_TOTAL = new Set(['serviceIntervalMonths', 'carLength', 'carWeight', 'recommendedWeight', 'weightDiff']);
  const CUSTOM_DEFAULT = ['name', 'manufacturer', 'productCode', 'railroad', 'roadNumber', 'quantity', 'purchasePrice', 'location'];
  function columnKind(key) { return MONEY_KEYS.has(key) ? 'money' : NUMBER_KEYS.has(key) ? 'number' : 'text'; }
  function customValue(i, key, today) {
    const q = qty(i);
    switch (key) {
      case 'quantity': return q;
      case 'totalPaid': return num(i.purchasePrice) * q;
      case 'totalValue': return (num(i.currentValue) || num(i.purchasePrice)) * q;
      case 'totalReplacement': return (num(i.replacementValue) || num(i.currentValue) || num(i.purchasePrice)) * q;
      case 'nextService': { const d = serviceDue(i, today); return d && d.due ? d.due : ''; }
      case 'cvs': return cvsToText(i.cvs).replace(/\n/g, '; ');
      case 'recommendedWeight': { const w = weightCheck(i); return w.recommended == null ? '' : w.recommended; }
      case 'weightDiff': { const w = weightCheck(i); return w.diff == null ? '' : w.diff; }
    }
    const v = i[key];
    if (columnKind(key) !== 'text') return v === '' || v == null ? '' : num(v);
    return v == null ? '' : String(v);
  }
  // opts: { q, type, scale, location, sort, dir ('asc'|'desc'), today }
  function customReport(items, keys, opts) {
    opts = opts || {};
    const known = new Map(CUSTOM_COLUMNS);
    const cols = (keys || []).filter(k => known.has(k)).map(k => ({ key: k, label: known.get(k), kind: columnKind(k) }));
    const tokens = String(opts.q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const list = live(items).filter(i => (!opts.type || i.type === opts.type) && (!opts.scale || i.scale === opts.scale) && (!opts.location || sameLocation(i.location, opts.location)) &&
      (!tokens.length || (hay => tokens.every(t => hay.includes(t)))(CUSTOM_COLUMNS.map(([k]) => customValue(i, k, opts.today)).join(' ').toLowerCase())));
    const sk = known.has(opts.sort) ? opts.sort : 'name', dir = opts.dir === 'desc' ? -1 : 1;
    const rows = list.map(i => ({ item: i, cells: cols.map(c => customValue(i, c.key, opts.today)), sortVal: customValue(i, sk, opts.today) }));
    rows.sort((a, b) => {
      const x = a.sortVal, y = b.sortVal, xe = x === '' || x == null, ye = y === '' || y == null;
      if (xe || ye) return xe && ye ? 0 : xe ? 1 : -1; // blanks last either way
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
      return c * dir || String(a.item.name || '').localeCompare(String(b.item.name || ''));
    });
    const totals = {};
    for (const c of cols) if (c.kind !== 'text' && !NO_TOTAL.has(c.key)) totals[c.key] = rows.reduce((sum, r) => sum + (typeof r.cells[cols.indexOf(c)] === 'number' ? r.cells[cols.indexOf(c)] : 0), 0);
    return { cols, rows: rows.map(r => ({ item: r.item, cells: r.cells })), totals, sort: sk, dir: dir < 0 ? 'desc' : 'asc' };
  }
  function customReportCSV(rep) {
    return toCSV([rep.cols.map(c => c.label)].concat(rep.rows.map(r => r.cells.map(v => typeof v === 'number' ? (Math.round(v * 100) / 100) : v))));
  }

  /* ---------- Asset IDs (v3.8): INV-00001, INV-00002, ... ---------- */
  // Every live model gets one. New models (and any without one) take the next number above the highest ever used,
  // deleted models included, so a number is never reused. If two devices hand out the same number while offline,
  // the model added first keeps it and the other gets the next free number. The rule only looks at the merged data,
  // so every device makes the same repair.
  const ASSET_RE = /^INV-(\d+)$/i;
  function fmtAssetId(n) { return 'INV-' + String(n).padStart(5, '0'); }
  function assetNum(id) { const m = String(id || '').trim().match(ASSET_RE); return m ? parseInt(m[1], 10) : 0; }
  function assignAssetIds(items, now) {
    items = items || [];
    let max = 0;
    for (const i of items) max = Math.max(max, assetNum(i.assetId));
    const order = (a, b) => ((a.createdAt || a.updatedAt || 0) - (b.createdAt || b.updatedAt || 0)) || String(a.id).localeCompare(String(b.id));
    const seen = new Set(), fix = new Map();
    const liveSorted = items.filter(i => !i.deleted).sort(order);
    for (const i of liveSorted) {
      const k = String(i.assetId || '').trim().toUpperCase();
      if (k && !seen.has(k)) { seen.add(k); continue; }
      fix.set(i.id, fmtAssetId(++max));
    }
    if (!fix.size) return items;
    const t = now == null ? Date.now() : now;
    return items.map(i => fix.has(i.id) && !i.deleted ? Object.assign({}, i, { assetId: fix.get(i.id), updatedAt: Math.max(t, (i.updatedAt || 0) + 1) }) : i);
  }
  function withAssetIds(data, now) { const items = assignAssetIds(data && data.items, now); return items === (data && data.items) ? data : Object.assign({}, data, { items }); }

  // v3.26: "Ho" / "ho" on pre-orders becomes "HO". The time only moves by 1 ms, so this beats the copy it corrects
  // but never beats a real edit made on another device.
  function fixPreorderScale(data) {
    const bad = p => !p.deleted && typeof p.scale === 'string' && p.scale !== 'HO' && p.scale.trim().toUpperCase() === 'HO';
    const list = (data && data.preorders) || [];
    return list.some(bad) ? Object.assign({}, data, { preorders: list.map(p => bad(p) ? Object.assign({}, p, { scale: 'HO', updatedAt: (p.updatedAt || 0) + 1 }) : p) }) : data;
  }

  /* ---------- UPC / EAN barcodes (v3.7) ---------- */
  // Digits only, leading zeros dropped, so a UPC-A read as EAN-13 ("0" + 12 digits) still matches.
  function normBarcode(s) { return String(s || '').replace(/\D/g, '').replace(/^0+/, ''); }
  function looksLikeBarcode(s) { s = String(s || '').trim(); return /^\d{8,14}$/.test(s); }
  function sameBarcode(a, b) { const x = normBarcode(a); return x.length >= 6 && x === normBarcode(b); }

  /* ---------- "Do I own this?" shop search (v3.5) ---------- */
  // Ignores spaces, dashes and case, so "AT-1234", "at 1234" and "AT1234" all match.
  function ownSearch(data, q, limit) {
    const tokens = String(q || '').split(/\s+/).map(norm).filter(Boolean), whole = norm(q);
    if (!whole) return { items: [], preorders: [], wishlist: [] };
    const fieldsFor = { items: ['name', 'manufacturer', 'productLine', 'productCode', 'railroad', 'roadNumber', 'livery', 'scale', 'era', 'type', 'locoType', 'carClass', 'assetId', 'notes'], preorders: ['name', 'manufacturer', 'productLine', 'productCode', 'scale', 'type', 'vendor', 'notes'], wishlist: ['name', 'manufacturer', 'productLine', 'productCode', 'scale', 'type', 'vendor', 'notes'] };
    const out = {};
    for (const t of ['items', 'preorders', 'wishlist']) {
      const hits = [];
      for (const r of live(data && data[t])) {
        const code = norm(r.productCode), hay = fieldsFor[t].map(k => norm(r[k])).join(' ');
        let score = 0;
        if ((code && code === whole) || sameBarcode(r.upc, q)) score = 4;
        else if (code && whole.length >= 3 && code.includes(whole)) score = 3;
        else if (tokens.every(tk => hay.includes(tk))) score = 2;
        else if (whole.length >= 3 && hay.replace(/ /g, '').includes(whole)) score = 1;
        if (score) hits.push({ r, score });
      }
      hits.sort((a, b) => b.score - a.score || String(a.r.name || '').localeCompare(String(b.r.name || '')));
      out[t] = hits.slice(0, limit || 50).map(h => Object.assign({ match: h.score >= 3 ? 'code' : 'text' }, { record: h.r }));
    }
    return out;
  }

  // v3.22: bulk photo import. "INV-00012 front.jpg" or "inv-12.png" -> INV-00012
  function assetIdFromName(name) { const m = /^\s*INV[-_ ]?0*(\d{1,7})(?!\d)/i.exec(String(name || '')); return m ? 'INV-' + m[1].padStart(5, '0') : ''; }
  // A photo pack is { type: 'rail-ledger-photos', photos: [{ assetId or preorderId, image: 'data:image/jpeg;base64,...', source }] }
  function parsePhotoPack(obj) {
    if (!obj || obj.type !== 'rail-ledger-photos' || !Array.isArray(obj.photos)) return null;
    return obj.photos.filter(p => p && /^data:image\/(jpeg|png|webp);base64,/.test(p.image)).map(p => ({ assetId: assetIdFromName(p.assetId), preorderId: String(p.preorderId || ''), image: p.image, source: safeUrl(p.source) || '' }));
  }
  // One photo per model or pre-order, and never on one that already has a photo.
  function planPhotoImport(items, entries, preorders) {
    const byId = new Map(live(items).filter(i => i.assetId).map(i => [i.assetId, i])), poById = new Map(live(preorders).map(p => [p.id, p])), used = new Set(), out = { add: [], hasPhoto: 0, unmatched: 0 };
    for (const entry of entries) {
      const po = !!entry.preorderId, it = po ? poById.get(entry.preorderId) : byId.get(entry.assetId);
      if (!it) out.unmatched++;
      else if ((it.photos || []).length || used.has(it.id)) out.hasPhoto++;
      else { used.add(it.id); out.add.push({ table: po ? 'preorders' : 'items', id: it.id, entry }); }
    }
    return out;
  }

  return {
    TABLES, RECORD_TABLES, assetIdFromName, parsePhotoPack, planPhotoImport, PICK_LISTS, PICK_SEED, listKey, listValues, onList, seedLists, valuesNotOnList, TYPES, CONDITIONS, LOCO_TYPES, CAR_TYPES, PREORDER_STATUSES, OUTSTANDING, PRIORITIES, ITEM_COLUMNS, PREORDER_COLUMNS, WISHLIST_COLUMNS,
    uid, emptyData, mergeTable, mergeData, purgeTombstones, stableStringify, live, syncBase, findConflicts,
    num, qty, duplicateUnits, isDate, addMonths, daysBetween, todayStr, serviceDue, NMRA_WEIGHT, OZ_TO_G, nmraWeightRow, recommendedWeight, detectDevice, appUrl, duplicateGroups, serviceReminders, scaleRatio, trainStats, normAddress, dccReport, addressUsers, TEST_PROBLEMS, testProblemLabel, lastTest, testLog, collectionTotals, snapshotRecord, snapshotChanged, valueSeries, ROSTER_KINDS, rosterGaps, PART_CATEGORIES, lowStock, backupName, backupPlan, WEIGHT_TOL_DEFAULT, weightTol, weightCheck, SERVICE_TASKS, serviceTasksFor, serviceTaskLabel, lastDoneByTask,
    insuranceReport, summaryBy, preorderSummary, preorderReminders, preorderICS, findDuplicates,
    parseCVs, cvsToText, cvsToCSV, cvsFromCSV,
    parseCSV, toCSV, recordsToCSV, importCSV, safeUrl, normalizeDateInput, itemFromPreorder, fixPreorderScale, photoIdsInUse,
    LABEL_SHEET, PER_SHEET, labelSlots, labelLink, parseLabelLink, sameLocation, itemsAt, locationCounts, ownSearch,
    normBarcode, looksLikeBarcode, sameBarcode, fmtAssetId, assignAssetIds, withAssetIds,
    CUSTOM_COLUMNS, CUSTOM_DEFAULT, customReport, customReportCSV
  };
});

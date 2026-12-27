# Rail Ledger

A model railroad collection manager that runs on Mac and iPad as an installable web app and keeps its data in **your own Google Drive**.

**How to use it:** see [GUIDE.md](GUIDE.md). **Open the app:** <https://arctic-stingray.github.io/rail-ledger/>

**Included:** collection inventory with photos, DCC address and CV settings, service schedules with a checklist of common jobs (clean wheels, align couplers, lubricate gearbox and more), car length and weight with the NMRA RP-20.1 recommended weight, pre-order tracking (type, cost, quantity, vendor, date ordered, expected delivery, vendor link, status, deposits) with delivery reminders (a reminder panel in the app for orders arriving soon or past their date, and 📅 Add to Calendar files with alerts), wish list, duplicate-purchase warnings and a possible-duplicates report, automatic weekly backups to Drive, service reminders, press-and-hold a card to add a photo, a train builder (total length and weight of a locomotive and its cars), a DCC address list that warns about shared addresses, a track test log, a value-over-time chart, a “What’s missing?” view by railroad and era, a spare parts inventory with low-stock alerts, reports (insurance valuation with photos and Asset IDs, collection summary, outstanding pre-orders), CSV import/export, full JSON backup, and family or club sharing through a shared Drive folder.

It works offline. Edits are saved on the device first and synced to Drive when you are signed in.

## Files

| File | Purpose |
|---|---|
| `index.html`, `styles.css`, `app.js` | The app |
| `core.js` | Data logic (merging, CSV, reports), unit tested |
| `config.js` | **You edit this**: your Google Client ID |
| `lib/` | QR code maker and scanner (open source, works offline) |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline support and install-to-Home-Screen |
| `tests/core.test.js` | Run with `node --test tests/core.test.js` |

## Setup (about 15 minutes, once)

### 1. Create a Google OAuth Client ID (free)

1. Go to <https://console.cloud.google.com/> and create a project (for example "Rail Ledger").
2. **APIs & Services ▸ Library**: enable **Google Drive API**.
3. **APIs & Services ▸ OAuth consent screen** (or "Google Auth Platform"): choose **External**, fill in the app name and your email. Leave the app in **Testing**. Under **Test users**, add your Google account and each family or club member's Google account.
4. **Credentials ▸ Create credentials ▸ OAuth client ID ▸ Web application.** Under **Authorized JavaScript origins**, add the address where you will host the app (step 2), for example `https://yourname.github.io`. For trying it on your Mac first, also add `http://localhost:8080`.
5. Copy the Client ID and paste it into `config.js`.

Google will show an "unverified app" warning on first sign-in because the app is in Testing mode. For a personal or family app that is expected: click **Advanced ▸ Continue**. In Testing mode Google may ask you to sign in again about once a week.

### 2. Host the files (the iPad needs an https address)

The files are static, so any static host works. The simplest free option is **GitHub Pages**:

1. Create a GitHub repository and upload everything in this folder.
2. **Settings ▸ Pages**, deploy from the `main` branch, root folder.
3. Your address will be `https://<username>.github.io/<repo>/`. Add `https://<username>.github.io` as an authorized JavaScript origin (step 1.4).

To try it locally on your Mac first: open Terminal in this folder and run `python3 -m http.server 8080`, then visit <http://localhost:8080>.

The host only serves the app's code. Your collection data never goes there; it lives in your browser and your Drive.

### 3. Install it

**App address: <https://arctic-stingray.github.io/rail-ledger/>**

Open that address on each device, install it, then sign in inside the installed app. Installed, it opens from its own icon, works offline, and Safari will not clear its data.

**The app helps you install.** In a browser tab it shows a **📲 Install Rail Ledger on this Mac** (or iPad, or iPhone) bar. On Chrome or Edge, **Install** installs it in one click. On Safari, **Show me how** gives the steps for that device. To set up another device, go to **Settings ▸ Install on your devices**: it has **📋 Copy link**, **✉️ Send link** and a QR code to scan with an iPad or iPhone camera.

**iPad or iPhone**

1. Open the address in **Safari** (other browsers cannot install it).
2. Tap the **Share** button (a square with an up arrow). If you don't see it, tap **•••** first.
3. Scroll down, tap **Add to Home Screen**, then **Add**.
4. Open Rail Ledger from the new Home Screen icon from now on.

**Mac, Safari** (macOS Sonoma or later)

1. Open the address in Safari.
2. Choose **File ▸ Add to Dock…**, then click **Add**.
3. Open Rail Ledger from the Dock or Launchpad.

**Mac, Chrome or Edge**

1. Open the address and click **Install** on the install bar, or the install icon at the right end of the address bar.
2. No icon? Chrome: **⋮ ▸ Cast, save and share ▸ Install page as app**. Edge: **⋯ ▸ Apps ▸ Install this site as an app**.

**First sign-in (on each device)**

1. In the installed app, go to **Settings ▸ Sign in with Google** and choose your Google account. The installed app keeps its own sign-in, separate from the browser.
2. Google shows "Google hasn't verified this app". That is expected for this private app: tap **Advanced**, then **Go to Rail Ledger**.
3. Allow Drive access. The app finds or creates the Drive folder **Rail Ledger Collection** and syncs.

## Sharing with family or a club

1. Whoever creates the collection first signs in, then shares the **Rail Ledger Collection** folder in Google Drive with the others as **Editor**.
2. Everyone else must be listed as a **Test user** (step 1.3), then signs in. The app finds the shared folder by name. If they signed in before the folder was shared, paste the folder link under **Settings ▸ Using a shared collection**.

Records merge per item, and the most recent edit wins. If two people edit the **same** model before their devices sync, the app shows an **Edited on two devices** warning with what differs, and you can switch to the other version with one tap. Different models never conflict. Deleted items stay as hidden markers for 90 days so deletions reach every device.

## Notes and limits

- The app asks for full Google Drive access (`drive` scope). It is needed to open a folder someone else shared with you. The app only touches its own folder.
- Syncing runs after edits (about 3 seconds later), when you reopen the app, and when you tap **Sync**. Google's sign-in token lasts about an hour and is kept on the device, so reopening the app within that hour syncs straight away. After it runs out, your next tap anywhere in the app renews it: Google's popup flashes open and closes by itself. Browsers only allow that popup after a tap, so a fully hands-free refresh is not possible without a server. If the popup is blocked or closed, the status bar says "Tap Sync".
- **Manufacturer, Product line, Railroad / Railway, Era, Locomotive type, Car class, Power, Condition, Vendor, DCC / sound, Decoder brand and Decoder type** are drop-downs (Decoder version # is a plain box). Pick **＋ Add new…** in the form to add a value, or manage the lists under **Settings ▸ Drop-down lists** (add, remove, search, and add values your records already use). The lists start from the spreadsheet's Data Validation sheet (decoder types start as Paragon 2, Paragon 3, Paragon 4, Blunami, Econami, LokSound, Tsunami; Condition starts as New (NIB), Like New, Used, Needs Repair) and sync through Drive. Removing a value never changes models that use it; they show it as "(not on list)".
- **3.7 fields from the spreadsheet:** Asset ID, Road number, UPC / barcode, Product line, Power and Locomotive type (shown for locomotives and multiple units), Car class (shown for freight cars, passenger cars and cabooses), and DCC / sound. Pre-orders and the wish list also have Product line and UPC / barcode. 3.7 also corrects two Era spellings, II (1900s-1920s) and V (1970s-1980s), on every device and on models that used the old spelling.
- **Asset ID (3.8)** is given automatically when a model is saved: INV-00001, INV-00002 and so on, continuing from the highest number ever used (deleted models' numbers are not reused). If two devices give out the same number while offline, the model added first keeps it and the other moves to the next free number at the next sync.
- **Custom report (3.9, Reports tab):** tick any model fields to make them columns (plus totals × quantity and next service date). Filter by text, type, scale and location; tap a heading to sort. Money columns and quantity get a total row. Print / save PDF prints just the table; Export CSV saves it for Excel. The ticked columns and sort are remembered on each device.
- **Cards or table (3.10, Collection):** switch with ▦ Cards / ☰ Table. The table uses the same search, type and scale filters; ☰ Columns picks its columns from the same list as the Custom report; tap a heading to sort and a row to open the model. The view, columns and sort are remembered on each device.
- **Service checklist (3.12):** **🔧 Log service** (Service page or inside a model) offers 17 jobs with tips in five groups. Locomotives get motor, gear, pickup and DCC jobs; cars get **Check car weight**. Each model shows **Last done, by task**.
- **Car weight (3.13–3.15):** enter car body length (inches) and actual weight (oz) to compare with NMRA RP-20.1 (HO: 1 oz + 0.5 oz per inch). The range shows as low – target – high, ±2% by default (**Settings ▸ Car weight table**, per device); green when within range, red when light or heavy.
- **Install helper (3.16):** a bar in browser tabs offers one-click **Install** on Chrome/Edge or **Show me how** on Safari. **Settings ▸ Install on your devices** has the address, Copy/Send link and a QR code.
- **Phone and iPad layout (3.17, 3.20):** on an iPhone a bottom tab bar shows Collection, Shop check, Pre-orders and Service, and **☰ More** opens the rest. An iPad held upright also gets a bottom bar, with Trains, Parts, Labels and Settings under **☰ More**.
- **Weekly Drive backups (3.18):** while signed in, the app saves a dated copy of the collection once a week in a **Backups** folder inside the Rail Ledger Drive folder and keeps the last 8. **Settings ▸ 💾 Back up to Drive now** makes one on demand. To restore, download one and use **Restore backup**.
- **Pre-order cards and photos (3.23):** pre-orders have a Scale drop-down (starts at HO), an Order # box and photos. **▦ Cards** shows the photo and **☰ List** does not. A received pre-order passes its photos to the new model.
- **Pre-order export (3.25):** **🖨 Print / save PDF** and **⬇︎ Export CSV** on the Pre-orders page export the orders the filter is showing.
- **Web link box (3.26):** a link pasted or dropped into a pre-order's Vendor website link box becomes a clickable **CLICK HERE - WEBLINK**. Pre-orders with the scale typed or imported as “Ho” are corrected to HO.
- **Pre-order list (3.27):** Vendor, Order # and Web link have their own columns. In windows under 1560 px wide, each order is a block of labelled facts.
- **Settings cards (3.28):** each Settings section is a card that folds; the open and folded state is remembered per device. Import and export is grouped into Bring in, Send out, and Backup and restore.
- **Update notice (3.29):** the **Update available. Tap to reload** box sits at the bottom of the left menu, or bottom left above the tab bar on phones and upright iPads.
- **Duplicate units (3.30):** when any record has a Quantity of 2 or more, the Total units card says how many extra units that is. **Show duplicates** filters the Collection to those records; **Show all** clears the filter.
- **Quick photo (3.18, 3.21):** press and hold a collection card for 3 seconds, or tap **📷 Photo** in a model. On iPad and iPhone choose **📷 Take photo** or **🖼 Choose photo**; on a Mac it opens the file picker.
- **Possible duplicates (Reports):** models with the same maker and product code, or the same UPC.
- **Insurance valuation:** high-value items list Asset IDs and a photo (untick **Show photos** for a shorter printout).
- **🔧 Service due (3.18):** a panel at the top of other pages lists models overdue or due within 14 days, with **🔧 Log service** buttons and **Hide until tomorrow**.
- **🚆 Trains (3.19):** group a locomotive and cars, front to back, to see total length (inches, feet, scale feet) and weight, with warnings for missing data and light or heavy cars.
- **DCC addresses (Reports):** every loco and its address, with a warning when two share one; the model form also warns about a used address.
- **Track tests (3.20):** **🛤 Log test run** in a model records the date, place, result and problems; **Reports ▸ Track tests** lists them, problems first.
- **Value over time (3.20, Reports):** totals paid, current value and replacement value, with a chart over time.
- **What's missing? (3.20, Wish list):** pick a railroad and era to see the usual kinds of equipment, what you own of each, and add gaps to the wish list.
- **🧰 Parts (3.20):** a spare parts inventory with on-hand counts, − / ＋ buttons, and **Low: reorder** alerts at a level you set.
- Value fields (price, current value, replacement value) are **per unit**. Reports multiply by quantity.
- Photos are resized to 1600 px JPEGs (a few hundred KB each) so Drive and the iPad stay fast.
- **QR labels (Labels tab):** print labels for storage boxes and shelves (one per Storage location value; scanning lists what is inside) or for individual models (scanning opens the model). They fit 1" × 2⅝" address labels, 30 per sheet: Avery 5160 (laser), 8160 or 18660 (inkjet). Tap the first empty position to use a partly used sheet. ✎ renames a box or shelf (it moves its models to the new name, so reprint that label) and ✕ deletes it (its models stay, with no location). Boxes you save before putting anything in them are kept and synced to your other devices, and they are offered in the model form's Storage location box. Print from the Mac at 100% scale, US Letter, headers and footers off. If the print lands a little off, print a test with outlines on plain paper and set **Printer alignment**. QR codes are made on the device; nothing is sent anywhere.
- **Scanning:** use **📷 Scan** inside the app (Collection or Shop check). It works offline. It reads Rail Ledger labels and the UPC / EAN barcode on a model's box: one matching model opens straight away; otherwise Shop check shows the result, with a button to add a model with that barcode. The iPad Camera app also reads the labels, but it opens them in Safari rather than the Home Screen app, so the in-app Scan button is the better choice.
- **Shop check:** type a product code or name to see straight away whether you own it, have it on order, or have it on your wish list. Works offline from the copy on the device; dashes, spaces and capitals in product codes are ignored.
- Third-party code in `lib/`: QR Code Generator by Kazuhiko Arase (MIT) jsQR by Cosmo Wolfe (Apache 2.0), and ZXing for JS 0.21.3 (Apache 2.0, box barcodes on browsers without a built-in reader).
- Not included yet: AI identification from a photo, a built-in product database, NFC tags, and a Chrome extension for saving wish-list items from shops.
- Keep a backup now and then: **Settings ▸ Full backup (JSON)** and the CSV exports.

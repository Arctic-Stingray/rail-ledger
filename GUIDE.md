# Rail Ledger how-to guide

For Rail Ledger version 3.30. Open the app at https://arctic-stingray.github.io/rail-ledger/

Rail Ledger keeps our model railroad collection, pre-orders, wish list, service records and storage box labels, and saves them to Google Drive so the iPad and Mac stay in step.

## Open, install and update the app

**App address: <https://arctic-stingray.github.io/rail-ledger/>**

Open that address on each device, install it, then sign in inside the installed app. Installed, it opens from its own icon, works offline, and Safari will not clear its data.

**The app helps you install.** In a browser tab it shows a **📲 Install Rail Ledger on this Mac** (or iPad, or iPhone) bar. On Chrome or Edge, tap **Install** for a one-click install. On Safari, tap **Show me how** for the steps for that device. **Not now** hides the bar for 30 days, and **Don’t show again** hides it for good.

**Setting up another device.** Go to **Settings ▸ Install on your devices**. It shows the app address with **📋 Copy link**, **✉️ Send link** and a QR code. Scan the QR code with the iPad or iPhone camera to open the address there. **Steps for** shows the steps for Mac, iPad or iPhone.

**iPad or iPhone**

1. Open the address in **Safari** (other browsers cannot install it).
2. Tap the **Share** button (a square with an up arrow). If you don’t see it, tap **•••** first.
3. Scroll down, tap **Add to Home Screen**, then **Add**.
4. Open Rail Ledger from the new Home Screen icon from now on.

**Mac, Safari** (macOS Sonoma or later)

1. Open the address in Safari.
2. Choose **File ▸ Add to Dock…**, then click **Add**.
3. Open Rail Ledger from the Dock or Launchpad.

**Mac, Chrome or Edge**

1. Open the address and click **Install** on the install bar, or click the install icon at the right end of the address bar.
2. No icon? Chrome: **⋮ ▸ Cast, save and share ▸ Install page as app**. Edge: **⋯ ▸ Apps ▸ Install this site as an app**.

**Then sign in** on each device, as described in the next section. The installed app keeps its own sign-in, separate from the browser, so you sign in once more inside it.

**Finding your way around.** On the Mac and on an iPad held sideways, the menu on the left has ten sections: **Collection**, **Shop check**, **Pre-orders**, **Wish list**, **Service**, **Trains**, **Parts**, **Reports**, **Labels** and **Settings**. On an iPad held upright, a tab bar runs along the bottom, and **☰ More** holds Trains, Parts, Labels and Settings. On an iPhone, the bottom bar shows Collection, Shop check, Pre-orders and Service, and **☰ More** holds the rest. The status chip at the top right shows the sync state and has a **Sync** button.

**Updates install themselves.** The version number shows under the logo in the menu. While the app is open it checks for a new version every minute and when you tap Sync. When one arrives, an orange **Update available. Tap to reload** box appears at the bottom of the left menu (on an iPhone or an upright iPad, at the bottom left just above the tabs): tap it. You can also check by hand under **Settings ▸ About ▸ Check for updates**.

**If the iPad stays on an old version,** close the Home Screen app fully (swipe it away in the app switcher), open it, and repeat once more. Two close-and-reopen rounds have fixed it every time so far.

## Sign in with Google and sync

Sign in once on each device so your edits reach Google Drive.

1. Go to **Settings** and tap **Sign in with Google**.
2. Pick your Google account.
3. Google warns that the app is not verified. That is expected for a private family app. Tap **Advanced**, then **Continue** (it may say “Go to Rail Ledger”).
4. Approve Drive access. The app creates or finds the Drive folder **Rail Ledger Collection**, which holds `collection.json` and your photos.

**How syncing works.** Every edit is saved on the device first, so the app works offline. It syncs about 3 seconds after an edit, when you reopen the app, and when you tap **Sync**. In Settings the button reads **Sync now** once you are signed in.

**Google’s one-hour sign-in.** Each Google sign-in lasts about an hour, and reopening the app within that hour syncs with no popup. After the hour, your next tap in the app quietly renews it with a quick Google popup. If that is blocked, the status chip asks you to **Tap Sync**: tap it and approve the popup. Nothing is lost in the meantime. Google may also ask for a full sign-in about once a week, because the app is in Testing mode.

**Status messages you may see:** “Offline. Changes are saved on this device”, “Not synced yet. Tap Sync”, “Not connected to Google. Tap Sync to sign in”, “Syncing…” and “Synced” with a time.

**Edited on two devices.** Records merge item by item. If the same model was changed on two devices between syncs, the app keeps the newest edit and shows an **Edited on two devices** box listing it. Tap **Use the other version** on any record to swap in the other edit, or **OK, keep these**. Settings also shows a **Review** link until you deal with it. Edits to different models never conflict. Deleted items stay as hidden markers for 90 days so the deletion reaches every device.

**Sign out on this device** (in Settings) disconnects Google on that device only.

## Everyday use

### Collection

This is the list of everything you own.

- **Add:** tap **＋ Add model**, fill in what you know, then tap **Save**. Fields include name, type, manufacturer, product line, product code, UPC barcode, scale, railroad, road number, era, condition, storage location / box, price paid, current and replacement value, and photos (**📷 Add photos**).
- **Type-specific fields:** locomotives and multiple units also get **Power** and **Locomotive type**. Cars get **Car class**.
- **DCC:** DCC/sound, decoder version #, decoder brand, decoder type, loco address and CV settings.
- **Asset ID:** each model gets the next number, such as INV-00162, when you save it. It is filled in automatically, and a number is never reused, even after a model is deleted.
- **Drop-down lists:** most fields offer a list. If the value you want is missing, pick **＋ Add new…** and type it. It is added to the list for both devices.
- **Cards or table:** switch between **▦ Cards** (photos) and **☰ Table** (rows). In table view, **☰ Columns** picks the columns, and tapping a heading sorts by it.
- **Find:** use the search box (name, maker, code or location), the type and scale filters, and in Cards view the sort menu.
- **Duplicate units:** when any model has a quantity of 2 or more, the **Total units** card says how many of your units are duplicates. Tap **Show duplicates** to see just those models, each with a ×2 or ×3 badge, and **Show all** to go back. The same model entered twice as two records is not counted here: see the possible duplicates report under Reports.
- **Open a model:** tap it to see details, photos, CV settings and its service log. From there use **Edit**, **Clone** (copies it, handy for a second car of the same kind) or **Delete**.
- **Duplicate warning:** if you type a product code you already own, the form shows “You already own…”.
- Prices and values are **per unit**. Reports multiply by quantity.

### Quick photo

To add a photo quickly, press and hold a model’s card in **Cards** view for 3 seconds, then let go. Or open the model and tap **📷 Photo** at the bottom. On an iPad or iPhone, choose **📷 Take photo** to use the camera or **🖼 Choose photo** to pick one from your library. On the Mac it goes straight to the file picker.

### Length and weight

Locomotives and cars have a **Length and weight** section, which the Trains page uses for totals. For cars, the app also compares the weight with the NMRA recommendation (RP-20.1). In HO that is 1 oz plus 0.5 oz per inch of body length.

1. Open the model, tap **Edit**, and fill in **Body length (inches)** and **Actual weight (oz)** under **Length and weight**. The scale must be set too.
2. A car shows the recommended weight and the allowed range as low – target – high.
3. A green **✓ within range** tag means it is fine. A red tag says how many ounces **light** (add weight low in the car) or **heavy** (extra drag) it is.

The range is ±2% by default. Change it under **Settings ▸ Car weight table (NMRA) ▸ Allowed range ± (percent)**, or use **Reset to default**. That setting is per device. The same section lists the starting weight and weight per inch for each scale.

### Scan

**📷 Scan** on the Collection page opens the camera.

- Point it at a **Rail Ledger QR label** to open that box (with a list of the models in it) or that model.
- Point it at the **barcode on a model’s box** (UPC or EAN). If one model has that barcode, it opens. Otherwise the app jumps to Shop check with the result, and offers **＋ Add a model with this barcode** if you own none.
- On iPad, scan from inside the Home Screen app. The iPad Camera app opens labels in Safari instead, which does not see your collection.

### Shop check

Use this in a shop or at a show to avoid buying something twice. Type a product code, barcode, name or maker. It shows whether you **Own** it, have it **On order**, or have it on the **Wish list**. Dashes, spaces and capitals in codes do not matter, and it works offline.

### Pre-orders

Track models you have ordered but not received.

- Tap **＋ Add pre-order** and enter cost each, quantity, deposit paid, vendor, order number, vendor website link, date ordered, expected delivery and status. **Scale** is a drop-down that starts at HO.
- **Vendor website link:** paste a web address, or drag one into the box. It turns into **CLICK HERE - WEBLINK**, which opens the page. **Change** shows the address so you can edit it, and **✕** removes it.
- **Photos:** tap **📷 Add photos** in the form to add a picture. When the order is received, the picture goes with the model into your Collection.
- **▦ Cards / ☰ List:** cards show the picture; the list is text only, with a column each for vendor, order number and web link (on an iPad or a narrow window, each order shows as a labelled block instead). Each device remembers its own choice. Tap a card to edit it.
- The top of the page totals open orders, total on order, deposits paid, balance still to pay and orders past their expected date. Late orders show a red “days late” tag.
- Use the filter to switch between **Open orders**, **Received / cancelled** and **All**.
- **Received:** when a model arrives, tap **Received** on it and confirm. The app marks the order received and adds the model to your Collection.
- **🖨 Print / save PDF** and **⬇︎ Export CSV** export the orders the filter is showing. For a PDF, choose Save as PDF in the print window. The PDF is a text table with totals; the CSV opens in Numbers or Excel and includes every field.
- **Reminders:** a **📦 Pre-order reminders** panel appears at the top of every page when an open order is due within 7 days or is past its expected date. **Hide until tomorrow** dismisses it on that device. Change the 7 days under **Settings ▸ Preferences ▸ Pre-order reminder (days before delivery)**.
- **📅 Add to Calendar** (at the top for all orders, or on one order) downloads a calendar file. Open it to add an all-day event on the expected date, with alerts at 9 AM a week before and on the day.

### Wish list

Models you might buy.

- Tap **＋ Add to wish list** and set a price and priority. The list sorts by priority.
- Items you already own get a “you already own this” tag, which is useful to check in a shop.
- Tap **Pre-order** on a row to turn it into a pre-order once you order it.

**🔍 What’s missing?** at the top of the Wish list helps you spot gaps. Pick a railroad and an era, and it lists the usual kinds of equipment, what you own of each, and what is already on the wish list. Tap **＋ Wish list** on a row you have none of to add it. It goes by each model’s car class, locomotive type and name.

### Service

The maintenance schedule and a checklist of service jobs for each model.

- **Schedule:** open a model, tap **Edit** and set **Service every (months)**. The Service page lists what is overdue or coming up, and the menu shows a count of overdue models.
- **Log service:** tap **🔧 Log service** on a Service page row, or scroll to **Log service** inside a model. Tick the jobs you did, add a note if you like, and tap **Save service entry**.
- **The checklist** has 17 jobs in five groups: wheels and trucks, couplers, drive, electrical, and general. Each job has a short tip under it. Locomotives get the motor, gear, pickup and DCC jobs. Cars get **Check car weight** instead.
- **Last done, by task:** inside each model, this list shows the date each job was last done. The model’s service log lists every entry, and **✕** deletes one.

**🔧 Service due** appears at the top of the other pages when a model is overdue or due within 14 days. It lists up to five, each with a **🔧 Log service** button. **Open Service** jumps to the full list, and **Hide until tomorrow** dismisses it on that device.

### Track tests

Keep a record of how each model runs.

1. Open a model and tap **🛤 Log test run** in its **Track tests** section.
2. Enter the date and where you ran it, then choose **✓ Ran well** or **⚠️ Had a problem**.
3. For a problem, tick what happened (derailed, stalled, uncoupled, noisy, short circuit, wobbled, lights or sound fault, or other) and add a note.

Each model shows its last six runs. **Reports ▸ Track tests** lists every model, with the ones whose latest run had a problem first.

### Trains

Group a locomotive and cars into a train to see its total length and weight.

1. Tap **＋ New train** and give it a name.
2. Under **Add models**, search and tap models to add them, starting with the locomotive. Use **↑** and **↓** to set the order from front to back, and **✕** to remove one.
3. Tap **Save**.

Each train shows its locos and cars, its length in inches, feet and scale feet, and its weight in ounces and pounds. Tags warn about models with no length or weight, and cars that are light or heavy. Lengths and weights come from each model’s **Length and weight** section.

### Parts

An inventory of spare parts such as couplers, wheelsets, decoders and lubricants.

- Tap **＋ Add part** and fill in the name, category, part number, **On hand**, **Alert when down to**, where it’s kept, price, vendor and store link.
- Use **−** and **＋** on a row as you use or buy parts.
- When a part reaches its alert level, it shows a red **Low: reorder** tag and moves to the top. The menu shows a count of low parts.
- Search and the category filter narrow the list. The top line shows the number of parts and their total value.

### Reports

Pick a report at the top:

- **Insurance valuation:** totals plus the high-value items, with each model’s Asset ID and a photo. Untick **Show photos** for a shorter printout.
- **Collection summary:** counts and values by type, scale, manufacturer and location.
- **Pre-orders:** open orders, deposits and the balance to pay.
- **Possible duplicates:** models with the same maker and product code, or the same UPC. Owning two of the same car is fine. If one model was entered twice, open the extra one and delete it.
- **DCC addresses:** every locomotive and its decoder address, with a warning where two locos share one. The model form warns too when you type an address that is already used.
- **Track tests:** the test-run log for every model, problems first.
- **Value over time:** total paid, current value and replacement value, with a chart of how they have grown. It needs purchase dates and prices on your models.
- **Custom report:** under **Columns**, tick the fields you want, narrow it with the filters, and tap a heading to sort. Totals show at the bottom. **⬇︎ Export CSV** saves it as a spreadsheet. Your column and sort choices are remembered on that device.

**🖨 Print / save PDF** prints the report on screen or saves a copy for the insurer.

### Labels

Print QR labels for storage boxes, shelves or single models. They fit 1" × 2⅝" address labels, 30 per sheet (Avery 5160 laser, or 8160 / 18660 inkjet). Print from the Mac.

1. Choose **📍 Storage boxes and shelves** or **🚂 Models**.
2. Tick the ones you want, or use **Select all shown**. For boxes, type a new name and tap **Save box** to add one that is still empty. Use **✎** to rename a box (its models move with it, then reprint the label) or **✕** to delete it (its models stay, with no location).
3. Under **Sheet**, tap the first empty label on a partly used sheet.
4. The first time, tick **Draw outlines** and print on plain paper. Hold it over a label sheet against a light. If it is off, adjust **Printer alignment**.
5. Tap **🖨️ Print labels**. In the print window choose US Letter, Scale 100%, and turn off headers and footers.

A box’s identity is its location name, so a renamed box needs a new label.

### Settings

Each section is a card. Tap its heading to fold or unfold it; the app remembers your choice on that device. **Car weight table** and **Install on your devices** start folded.

- **Google Drive:** sign in, **Sync now**, sign out, and the shared-folder box.
- **Preferences:** **Currency symbol**, **High-value threshold (each)** for the insurance report, and the pre-order reminder days. These are per device.
- **Drop-down lists:** one button per list (Manufacturer, Railroad, Era, Vendor, Condition, decoder brand and type, and others). Open one to add or delete values. Changes sync to both devices. Old models that use a deleted value keep it.
- **Import, export and backup** (next section): **Bring in**, **Send out**, and **Backup and restore**, which includes the weekly Drive backup.
- **Car weight table (NMRA):** the weight rules for each scale and the allowed ± range.
- **Install on your devices:** the app address, copy and send buttons, the QR code and install steps (see the install section above).
- **About:** the version number and **Check for updates**.

## Import, export and backup

**Automatic Drive backups.** Once a week, while you are signed in, the app saves a dated copy of the collection in a **Backups** folder inside the Rail Ledger Drive folder. It keeps the last 8. Photos are already in Drive. Under **Settings ▸ Import, export and backup**, **💾 Back up to Drive now** makes one straight away, and **Open backups in Drive ↗** shows them. To go back to one, download it from the Backups folder and use **Restore backup**.

All of these are in **Settings ▸ Import, export and backup**.

| Button | What it does |
| --- | --- |
| **Import models (CSV)**, **Import pre-orders (CSV)**, **Import wish list (CSV)** | Adds rows from a spreadsheet saved as CSV. Common headings such as Name, Maker, Cat No, Scale, Qty and Price Paid are recognised. Import only adds records and never overwrites existing ones. |
| **Add photos to many models or pre-orders** | Adds one photo each to many models at once. Choose a photo pack file (.json), or picture files whose names start with the Asset ID, such as `INV-00012.jpg`. A photo pack can also hold photos for pre-orders. Anything that already has a photo is skipped. |
| **Export models**, **Export pre-orders**, **Export wish list** | Saves that list as a CSV file you can open in Numbers or Excel. |
| **Full backup (JSON)** | Saves everything in one file. |
| **Restore backup** | Merges a backup file into the collection. Newer edits win, so it will not wipe recent changes. |

Besides the weekly Drive backups, make a full backup and the CSV exports every month or two, and keep them somewhere other than the Rail Ledger Drive folder.

## Sharing the collection with a second person

First add their Google account under the Google Cloud project’s **Audience ▸ Test users**, then in Google Drive share the **Rail Ledger Collection** folder with them as **Editor**.

On the new person’s device:

1. Open the app and install it (see above).
2. Go to **Settings ▸ Sign in with Google**, including the **Advanced ▸ Continue** step.
3. **Before adding anything,** open the shared folder in Google Drive and copy its link. In the app, paste it into **Using a shared collection? Paste the Drive folder link or ID** and tap **Use this folder**. The app says “Folder set. Syncing…” and the shared collection appears.

If they add models before step 3, the app makes them a separate folder of their own, so do step 3 first. After that, you both see the same collection.

## Admin

### Updating the app

The app’s code lives in the GitHub repository [Arctic-Stingray/rail-ledger](https://github.com/Arctic-Stingray/rail-ledger). Your collection data is never stored there.

1. On the Mac, open the [upload page](https://github.com/Arctic-Stingray/rail-ledger/upload/main) for the repository.
2. Drag in only the changed files, keeping the same names. Files in the `icons` or `lib` folders go in those folders.
3. Every release must include a new `version.js` with a higher number (for example 3.17 to 3.18). That number drives the update check and the offline cache.
4. Tap **Commit changes**. GitHub Pages republishes within a few minutes, and its own cache can add up to about 10 more.
5. Each device shows **Update available. Tap to reload** within a minute of seeing the new version. On iPad, if it does not, close and reopen the app twice.

### Google sign-in setup

The app never uses a client secret, so never put one in `config.js`; it only needs the Client ID. The authorized origin is `https://arctic-stingray.github.io`, and test users are managed under **Audience ▸ Test users** in the Google Cloud project.

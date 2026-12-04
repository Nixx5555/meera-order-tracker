# Order Tracker for poshak and saree manufacturing

![Order page](docs/order.png)

**Install on Windows:** run `OrderTracker-Setup-1.1.0.exe` on every shop PC. On the first start, choose **Main PC** on one computer (it stores all the data) and **Connect to main PC** on the others. They find the main PC automatically. Read "Windows software" below for details.

A web app that tracks custom orders through every production stage. It runs on **one PC in the store (the "server PC")**, and every other PC, tablet or phone on the store Wi-Fi opens it in a web browser. Nothing has to be installed on the other PCs.

## What it does

| Area | Features |
|---|---|
| **Orders** | Order number (auto or manual), customer name, phone, address, order date, due date, notes, status (Active / Delivered / Cancelled). Search by order no, customer, phone or design no. Filter by status, type, worker or date range. |
| **Items (sub-orders)** | Each order holds any number of items. Every item has a product type (Poshak / Saree), **design no**, **assigned worker**, colour, quantity, price, its own due date, an optional "for" name (bride, sister…) and notes or measurements. |
| **Stage flow** | Poshak: Dyeing → Kali Cutting → Handwork → Tailor → Mangi Aari → Gota Patti → Delivered. Saree: Dyeing → Handwork → Fall Piku → Charak → Delivered. A visual step tracker on each item shows what is done, what is in progress and who is doing it. One click completes the current stage and starts the next, and you can choose the next worker at the same time. **Undo** moves an item back a stage. Click any stage to change its worker, status or notes. |
| **History** | Every change (stage moves, edits, payments, deliveries) is logged with the user and the time, on each order and in a store-wide activity log. |
| **Production board** | Kanban columns per stage, one tab per product type. Overdue pieces show in red. "Done →" on a card moves it to the next stage. Filter by worker or search. |
| **Payments** | Advance taken at order time, more payments later (Cash / UPI / Bank / Card / Cheque), with a running balance. |
| **Workers (karigars)** | Worker list with what each is working on now, the designs assigned to them, their completed work history, and the payments made to them. |
| **Store expenses** | Add expenses with a date, category, amount, mode, paid-to and an optional worker. Filter by date or category. Totals by category and by payment mode. Quick ranges: today, this month, last month, this year. |
| **Dashboard** | Active orders, pieces in production, ready, overdue, the production pipeline per stage, due this week, ready for delivery, and recent activity. |
| **Admin** | Users and roles, editable stage flows (add a new product type such as "Lehenga" with its own stages), stores, expense categories, activity log, and a one-click database backup. |
| **Print** | Any order page prints cleanly as an order slip (🖨 Print button). |

| **Payments** (per order) | **Agreed amount**, **Received** (every payment listed with date and mode) and **Pending** balance on each order. The orders list and dashboard show total pending payments. |
| **Worker stock (IN / OUT)** | Record material given to a worker (IN) and material or finished pieces returned (OUT), with quantity, unit and design no. A running balance shows what each worker still holds. There is an all-workers overview page. |
| **Design catalogue** | Each worker's designs, with **your own unique design no** (duplicates are blocked) and a **photo**. Typing a catalogue design no on an order fills in the type and worker, and shows the photo on the order. |
| **Worker login** | Role "Worker": the worker sees only their own current work, stock balance and ledger, and designs. They don't see prices, other workers, or anything else. |
| **Google Sheets** | Each worker gets their own Google Sheet (stock balance, ledger, current work, designs), shared view-only with only their Gmail. It syncs automatically when online, and the software works offline. Setup: `google-sheets/SETUP.md`. |
| **Barcode billing** | Every order item has a barcode (IT000123) and every order number is one too. Print labels from the order page. A Billing screen works with any USB barcode scanner: scan an order or item, or ready-stock products. GST is handled inclusive or exclusive, with the 5% / 18% slab and CGST+SGST or IGST. Advance already paid is deducted, and the received money is recorded on the order automatically. Items can be marked delivered. Prints an A4 tax invoice or an 80mm thermal receipt. The Bills list shows GST totals for filing. Products & labels covers ready items with stock. |

### Roles

* **Admin**: everything. Manages users, workers, stage flows and stores. Can delete orders, items and payments, edit or delete expenses, and download backups.
* **Staff**: creates and edits orders and items, moves stages, assigns workers, records payments, makes bills, adds expenses, stock entries, designs and products. Cannot delete anything, cancel bills or manage users.
* **Worker**: sees only their own work, stock and designs.

### Multiple stores (ready for the future)

Every record carries a `store_id`. To open a second branch, an admin with **all stores** access goes to **Admin → Stores → Add store**. The new store gets its own order prefix (for example `BR2-0001`), its own default stage flows and expense categories, and fully separate orders, workers and expenses. All-stores admins switch between stores from the sidebar. Staff users are tied to one store.

There are two ways to run several branches:
1. **One central server** (recommended): host the app on a small cloud server or VPS and have every branch open it over the internet. See "Running on the internet" below.
2. A separate copy per store on each store's LAN. This is simpler, but the data is not shared between stores.

---

## Windows software (recommended)

1. Copy `OrderTracker-Setup-1.1.0.exe` to each shop PC and run it. Windows may show "Windows protected your PC" because the installer isn't code-signed. Click **More info → Run anyway**. The installer also adds the firewall rule so the other PCs can connect.
2. **On the main PC** (the one that stays on): open Order Tracker and choose **Main PC**. Data is saved in `Documents\Order Tracker Data`, with automatic daily backups in its `backups` folder. It starts when Windows starts, and closing the window keeps it running in the tray so the other PCs stay connected. Use the tray icon → Quit to fully stop it.
3. **On every other PC**: open Order Tracker, choose **Connect to main PC**, then **Find main PC automatically**, then **Continue**. If it isn't found, type the address shown on the main PC under **File → Connect other PCs**.
4. Phones and tablets can open the same address in a browser, for example `http://192.168.1.25:3000`.
5. First login: **admin / admin123**. Change it right away under My account.

To switch a PC between Main and Connect later, use **File → Change setup…**. Your data is not deleted.

**Barcode hardware:** any USB barcode scanner works, because it types like a keyboard. Labels print on any label printer (TSC, Zebra, Xprinter…) installed in Windows. Set the label size in Admin → Billing & GST. Invoices print on A4 or an 80mm thermal printer.

## Setup without the installer (any OS, browser-based)

### 1. Install Node.js
Download and install **Node.js 22 LTS or newer** (version 22.13 or later) from https://nodejs.org. Keep the default options.

### 2. Copy the app
Copy this whole folder to the server PC, for example `C:\OrderTracker`.

### 3. Start it
* **Windows**: double-click `start-server.bat`. The first run installs what it needs, which takes about a minute and needs internet.
* **Mac/Linux**: run `./start-server.sh`

The window shows something like:

```
Order tracker running.
  On this PC:        http://localhost:3000
  Other store PCs:   http://192.168.1.25:3000
```

Keep this window open while the store is working.

### 4. First login
Open http://localhost:3000 and log in with:

* username: **admin**
* password: **admin123**

Then right away:
1. **My account → Change password.**
2. **Admin → Stores → Edit** to set the store name, phone and address.
3. **Workers → Add worker** for each karigar.
4. **Admin → Users → Add user** for each counter PC or staff member (role: Staff).

### 5. Open it on the other store PCs
On any PC or phone on the same Wi-Fi or network, open the "Other store PCs" address shown in the window (for example `http://192.168.1.25:3000`). Bookmark it or put a shortcut on the desktop.

> **If other PCs can't connect:** on Windows, the first start shows a firewall prompt. Click **Allow access** for private networks. If you missed it, open *Windows Defender Firewall → Allow an app* and allow Node.js.
>
> **Give the server PC a fixed IP:** in your Wi-Fi router's settings, reserve the server PC's IP address (often called "DHCP reservation") so the address never changes.

### Start automatically when the PC turns on (Windows)
Press `Win + R`, type `shell:startup` and press Enter, then put a shortcut to `start-server.bat` in that folder.

For a more robust background service you can use [pm2](https://pm2.keymetrics.io/):
```
npm install -g pm2 pm2-windows-startup
pm2 start src/server.js --name order-tracker --node-args="--disable-warning=ExperimentalWarning"
pm2 save
pm2-startup install
```

---

## Backups (important)

All data lives in **one file**: `data/orders.db`.

* The server **automatically saves a daily copy** to `data/backups/` and keeps the last 30 days.
* **Admin → Backup → Download backup now** saves a copy to the computer you are using. Do this weekly and keep it on a pen drive or Google Drive.
* **To restore:** stop the server, replace `data/orders.db` with the backup file (rename it to `orders.db`), and start the server again.

---

## Settings (optional)

Set these as environment variables before starting:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Web port |
| `HOST` | `0.0.0.0` | Listen address (`0.0.0.0` lets other PCs connect) |
| `DATA_DIR` | `./data` | Where the database and backups are kept |
| `ADMIN_PASSWORD` | `admin123` | Password for the first admin. Used only when the database is first created. |
| `STORE_NAME` | `Main Store` | Name of the first store. Used only when the database is first created. |

Example (Windows Command Prompt): `set PORT=8080 && npm start`

## Running on the internet (for several branches)

1. Get a small Linux VPS (any provider; 1 GB RAM is plenty) and install Node.js 22+.
2. Copy the folder, run `npm install --omit=dev`, and start it with pm2 as shown above.
3. Put it behind HTTPS with [Caddy](https://caddyserver.com/), which gets certificates automatically:
   ```
   orders.yourdomain.com {
     reverse_proxy localhost:3000
   }
   ```
4. Set `HOST=127.0.0.1` so only Caddy can reach the app directly.

Don't expose plain HTTP on port 3000 to the internet.

---

## For developers

* **Stack:** Node.js 22+, Express, SQLite through Node's built-in `node:sqlite` (no native modules to compile), and a plain HTML/CSS/JS frontend with no build step.
* `npm run dev` restarts automatically on code changes.
* `npm run app` runs the desktop app. `npm run dist:win` builds the Windows installer on Windows. `npm run dist:win:linux` builds it on Linux (needs `makensis`).
* `npm test` runs the end-to-end API tests (`test/api.test.js`) against a temporary database.
* Code layout:
  * `src/db.js`: schema, seed data (default stage flows and expense categories), first admin user
  * `src/server.js`: REST API, auth (scrypt password hashing, HTTP-only session cookie), role checks, daily backups
  * `public/`: the web app (`index.html`, `app.js`, `styles.css`)
* Main tables: `stores`, `users`, `sessions`, `workers`, `product_types`, `stage_templates`, `orders`, `order_items`, `item_stages`, `payments`, `expenses`, `expense_categories`, `activity_log`. Each item copies its stage list from the template when it is created, so editing a flow later never breaks orders already in progress.

## Assumptions made

* "Sub-order" means an **item** inside an order. One customer order can include several poshaks and sarees, each with its own design no, worker and stage progress.
* Each item has one main **assigned worker**, and each stage can also have its own worker, because the dyer and the tailor are usually different people.
* When an item is created it starts at its first stage (Dyeing). Stage completion is manual, done by staff clicking "Complete".
* Money is in ₹ and dates show as DD/MM/YYYY.

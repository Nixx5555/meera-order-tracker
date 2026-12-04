# Connect worker Google Sheets (one-time, about 10 minutes)

Order Tracker keeps every worker's stock in and out on the Main PC, so it works without internet. When the internet is on, it copies each worker's data into **their own Google Sheet** in the shop owner's Google Drive. Each sheet is shared **view-only** with **only that worker's Gmail**. Workers can open it on their phone, can't edit it, and can't see anyone else's sheet.

Each worker's sheet has 4 tabs: **Stock balance**, **Stock ledger** (every IN and OUT entry), **Current work**, and **My designs**.

You need the shop owner's Google account, the one whose Drive will hold the sheets.

## Step 1: Create the script
1. Sign in to the shop owner's Google account and open https://script.google.com.
2. Click **New project** and name it `Order Tracker sync`.
3. Delete everything in the editor and paste in the whole contents of `Code.gs` from this folder. Click **Save** 💾.

## Step 2: Set a secret key
1. In the left sidebar click **⚙️ Project Settings**.
2. Scroll to **Script properties**, click **Add script property**, and enter:
   * Property: `SECRET`
   * Value: a long password that nobody can guess, for example `shop-7Hq9-kL2m-xP4w`
3. Click **Save script properties**. Keep this value handy for step 4.

## Step 3: Deploy it
1. Click **Deploy → New deployment**.
2. Next to "Select type", click ⚙️ and choose **Web app**.
3. Set **Execute as: Me**, then set **Who has access: Anyone**. This is needed so the software can reach it. The secret key stops anyone else from using it.
4. Click **Deploy**, then **Authorize access**, and allow the permissions it asks for (Google Drive and Sheets). If you see "Google hasn't verified this app", click **Advanced → Go to Order Tracker sync**. This is safe because it's your own script.
5. Copy the **Web app URL**. It looks like `https://script.google.com/macros/s/AKfy…/exec`.

## Step 4: Connect Order Tracker
1. In Order Tracker, as admin, go to **Admin → Google Sheets**.
2. Paste the **Web app URL** and the **secret key**, tick **Turn on automatic sync**, and click **Save & test**. It should show "Connected to Google account …".
3. Go to **Workers**, edit each worker, and fill in **Gmail for their Google Sheet**.
4. Click **Sync now** in Admin → Google Sheets. Each worker gets an email from Google with a link to their sheet, and the link also appears on their worker page in Order Tracker.

From then on, changes sync automatically every 2 minutes when the internet is on, and everything is fully refreshed every hour. When the internet is off, nothing is lost: the software catches up once you're back online.

## Notes
* The sheets live in a Drive folder called `Order Tracker - <store name>` in the owner's Drive. The owner can open and edit them, but any manual edits are overwritten by the next sync. Always make changes in Order Tracker.
* If you change a worker's Gmail, the old address loses access on the next sync.
* If you edit `Code.gs` later, use **Deploy → Manage deployments → Edit → Version: New version** so that the URL stays the same.

# WhatsApp Multi‑Store MVP (Cloudflare Worker + D1)

This is a phone-friendly MVP for a WhatsApp shop platform (multi-store, categories, products, manual payment proof).
- **Platform users** browse categories/products in WhatsApp.
- **Sellers** are added via an admin command (for MVP).
- **Payments** are manual for now: user sends a screenshot as proof.
- **Owner** gets notified and can confirm/reject an order.

## 0) What you need
- Cloudflare account (Workers + D1)
- Meta Developer account + **WhatsApp Cloud API** set up (test number is fine)
- A public Worker URL (Cloudflare provides this)

## 1) Create Worker + D1 (Cloudflare)
From Termux (or any terminal with Node):
1. Install Wrangler:
   ```bash
   npm i -g wrangler
   wrangler login
   ```
2. Create a D1 DB:
   ```bash
   wrangler d1 create whatsapp_store_mvp
   ```
   Copy the **database_id** Wrangler prints.

3. Create a Worker project folder
   - You already have it (this repo).
   - Put your DB id into `wrangler.jsonc` under `database_id`.

4. Run migrations (creates tables + seeds categories):
   ```bash
   wrangler d1 migrations apply whatsapp_store_mvp --remote
   ```

## 2) Add secrets (very important)
Set these secrets for your Worker:
```bash
wrangler secret put WHATSAPP_TOKEN
wrangler secret put VERIFY_TOKEN
wrangler secret put PHONE_NUMBER_ID
wrangler secret put OWNER_PHONE
wrangler secret put ADMIN_KEY
```

**What they are**
- `WHATSAPP_TOKEN`: Meta access token with WhatsApp messaging permission (Cloud API token).
- `VERIFY_TOKEN`: any random string you choose (used in webhook verification).
- `PHONE_NUMBER_ID`: the WhatsApp Business phone number id (from Meta > WhatsApp > API Setup).
- `OWNER_PHONE`: your phone in E.164 digits (example: `2348012345678`) — no + sign.
- `ADMIN_KEY`: any random string; used to protect the `/admin/*` endpoints.

Optional (defaults are fine):
```bash
wrangler secret put GRAPH_API_VERSION   # e.g. v19.0 or whatever your app uses
```

## 3) Deploy the Worker
```bash
wrangler deploy
```
Wrangler prints your Worker URL like:
`https://your-worker.yourname.workers.dev`

## 4) Configure WhatsApp Webhook (Meta)
In Meta Developer dashboard:
1. Go to **WhatsApp** product -> **Configuration** / **Webhooks**.
2. Callback URL: `https://<your-worker-url>/webhook`
3. Verify token: the same value you stored in `VERIFY_TOKEN`
4. Subscribe to events:
   - messages

After verification succeeds, Meta will start sending POST events to your Worker.

## 5) Create stores/products (MVP admin commands)
This MVP uses **owner/admin WhatsApp commands** so you can test fast.

### Add a store
From the OWNER phone number, send to your WhatsApp bot number:
```
ADMIN ADDSTORE MyStoreName|digital
```
Categories seeded:
`digital, gaming, services, physical, auto, others`

### Add a product
```
ADMIN ADDPRODUCT <storeId>|Product name|2500|10|https://example.com/image.jpg
```
Fields:
- storeId
- name
- price (number)
- stock (number)
- image url (optional; can be empty)

### List your stores
```
ADMIN STORES
```

### List products for a store
```
ADMIN PRODUCTS <storeId>
```

## 6) Customer flow (testing)
User sends: `START`

- Browse categories -> pick category -> see products
- Pick product -> see details (image if provided) + stock
- Tap **I've Paid** -> send screenshot proof
- Owner gets an alert + can confirm/reject:
  - `CONFIRM <orderId>`
  - `REJECT <orderId>`

## Notes
- Media proofs are stored as `proof_media_id` and the Worker fetches a temporary download URL from Meta and shares it with the owner.
- Delivery is not automated yet; after confirm, it sends a “confirmed” message (you can extend delivery later).

# whatsapp-store-mvp
# whatsapp-store-mvp

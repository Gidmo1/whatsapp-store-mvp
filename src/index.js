/**
 * WhatsApp Multi‑Store MVP (Cloudflare Worker + D1)
 * - Webhook verify (GET /webhook)
 * - Webhook receive (POST /webhook)
 * - Admin commands from OWNER phone:
 *    ADMIN ADDSTORE Name|categorySlug
 *    ADMIN ADDPRODUCT storeId|name|price|stock|imageUrl(optional)
 *    ADMIN STORES
 *    ADMIN PRODUCTS <storeId>
 *    CONFIRM <orderId>
 *    REJECT <orderId>
 */

const DEFAULT_GRAPH_VERSION = "v19.0";

function json(res, status = 200, headers = {}) {
  return new Response(JSON.stringify(res, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function text(res, status = 200, headers = {}) {
  return new Response(res, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...headers },
  });
}

function nowIso() {
  return new Date().toISOString();
}

function uid(prefix = "") {
  // Short unique id for demo (not cryptographic)
  const s = Math.random().toString(16).slice(2) + Date.now().toString(16);
  return (prefix ? prefix + "_" : "") + s.slice(0, 18);
}

function normPhone(from) {
  // Meta delivers as string like "23480..." already. Keep digits only.
  return (from || "").replace(/\D/g, "");
}

async function sendWhatsApp(env, to, messagePayload) {
  const version = env.GRAPH_API_VERSION || DEFAULT_GRAPH_VERSION;
  const url = `https://graph.facebook.com/${version}/${env.PHONE_NUMBER_ID}/messages`;

  const body = {
    messaging_product: "whatsapp",
    to,
    ...messagePayload,
  };

  const resp = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    console.log("sendWhatsApp error", resp.status, data);
  }
  return { ok: resp.ok, status: resp.status, data };
}

async function getMediaUrl(env, mediaId) {
  const version = env.GRAPH_API_VERSION || DEFAULT_GRAPH_VERSION;
  const metaUrl = `https://graph.facebook.com/${version}/${mediaId}`;
  const resp = await fetch(metaUrl, {
    headers: { authorization: `Bearer ${env.WHATSAPP_TOKEN}` },
  });
  const data = await resp.json().catch(() => ({}));
  // Expected: { url: "https://lookaside.fbsbx.com/....", mime_type: "...", sha256: "...", file_size: ... }
  if (!resp.ok) {
    console.log("getMediaUrl error", resp.status, data);
    return null;
  }
  return data?.url || null;
}

function buildMainMenu() {
  return {
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: "Welcome 👋\nWhat do you want to do?" },
      action: {
        buttons: [
          { type: "reply", reply: { id: "MENU_BROWSE", title: "Browse" } },
          { type: "reply", reply: { id: "MENU_HELP", title: "Help" } },
        ],
      },
    },
  };
}

function buildHelp() {
  return {
    type: "text",
    text: {
      body:
        "Commands:\n" +
        "- Type START to open the menu\n" +
        "- Browse -> pick a category -> pick a product\n\n" +
        "For payments (MVP):\n" +
        "1) Tap 'I've Paid'\n" +
        "2) Send payment screenshot proof\n\n" +
        "Need help? Just type HELP.",
    },
  };
}

async function buildCategoryList(env) {
  const rows = await env.DB.prepare("SELECT id, name FROM categories ORDER BY name").all();
  const listRows = rows.results.map((c) => ({
    id: `CAT_${c.id}`,
    title: c.name,
    description: `Browse ${c.name}`,
  }));

  return {
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: "Choose a category:" },
      action: {
        button: "Categories",
        sections: [{ title: "Categories", rows: listRows.slice(0, 10) }],
      },
    },
  };
}

async function buildProductList(env, categoryId) {
  const q = `
    SELECT p.id, p.name, p.price, p.stock, s.name as store_name
    FROM products p
    JOIN stores s ON s.id = p.store_id
    WHERE s.category_id = ?1 AND p.active = 1
    ORDER BY p.created_at DESC
    LIMIT 10
  `;
  const rows = await env.DB.prepare(q).bind(categoryId).all();

  if (!rows.results.length) {
    return {
      type: "text",
      text: { body: "No products in this category yet. Try another category." },
    };
  }

  const listRows = rows.results.map((p) => {
    const stockTag = p.stock > 0 ? "✅ In stock" : "❌ Out";
    return {
      id: `PROD_${p.id}`,
      title: `${p.name} - ₦${p.price}`,
      description: `${stockTag} • ${p.store_name}`,
    };
  });

  return {
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: "Pick a product:" },
      action: {
        button: "Products",
        sections: [{ title: "Products", rows: listRows }],
      },
    },
  };
}

async function sendProductDetails(env, to, productId) {
  const row = await env.DB
    .prepare(
      `SELECT p.*, s.name as store_name, s.category_id
       FROM products p JOIN stores s ON s.id = p.store_id
       WHERE p.id = ?1`
    )
    .bind(productId)
    .first();

  if (!row) {
    return sendWhatsApp(env, to, { type: "text", text: { body: "Product not found." } });
  }

  const stockLine = row.stock > 0 ? "✅ In stock" : "❌ Out of stock";
  const bodyText =
    `*${row.name}*\n` +
    `Store: ${row.store_name}\n` +
    `Price: ₦${row.price}\n` +
    `Stock: ${stockLine}\n\n` +
    `Want to order?`;

  if (row.image_url) {
    await sendWhatsApp(env, to, {
      type: "image",
      image: { link: row.image_url, caption: bodyText },
    });
  } else {
    await sendWhatsApp(env, to, { type: "text", text: { body: bodyText } });
  }

  const buttons = [];
  if (row.stock > 0) {
    buttons.push({ type: "reply", reply: { id: `BUY_${row.id}`, title: "Buy" } });
  }
  buttons.push({ type: "reply", reply: { id: "MENU_BROWSE", title: "Back" } });

  return sendWhatsApp(env, to, {
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: "Choose:" },
      action: { buttons: buttons.slice(0, 3) },
    },
  });
}

async function setSession(env, userPhone, state, data = {}) {
  await env.DB.prepare(
    `INSERT INTO sessions (user_phone, state, data_json, updated_at)
     VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(user_phone) DO UPDATE SET state=excluded.state, data_json=excluded.data_json, updated_at=excluded.updated_at`
  )
    .bind(userPhone, state, JSON.stringify(data || {}), nowIso())
    .run();
}

async function getSession(env, userPhone) {
  const row = await env.DB.prepare("SELECT * FROM sessions WHERE user_phone=?1")
    .bind(userPhone)
    .first();
  if (!row) return { state: "NONE", data: {} };
  let data = {};
  try {
    data = row.data_json ? JSON.parse(row.data_json) : {};
  } catch {}
  return { state: row.state, data };
}

async function clearSession(env, userPhone) {
  await env.DB.prepare("DELETE FROM sessions WHERE user_phone=?1").bind(userPhone).run();
}

async function createOrder(env, userPhone, productId) {
  const p = await env.DB
    .prepare(
      `SELECT p.id, p.name, p.price, p.stock, p.store_id
       FROM products p WHERE p.id=?1 AND p.active=1`
    )
    .bind(productId)
    .first();

  if (!p) return { ok: false, reason: "Product not found." };
  if (p.stock <= 0) return { ok: false, reason: "Out of stock." };

  const orderId = uid("ord");
  await env.DB.prepare(
    `INSERT INTO orders (id, user_phone, product_id, store_id, qty, amount, status, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, 1, ?5, 'awaiting_proof', ?6, ?6)`
  )
    .bind(orderId, userPhone, p.id, p.store_id, p.price, nowIso())
    .run();

  // reduce stock for MVP reservation
  await env.DB.prepare(`UPDATE products SET stock = stock - 1 WHERE id=?1 AND stock>0`)
    .bind(p.id)
    .run();

  return { ok: true, orderId, productName: p.name, amount: p.price };
}

async function notifyOwnerNewOrder(env, orderId) {
  // Build a short summary for the owner
  const row = await env.DB
    .prepare(
      `SELECT o.*, p.name as product_name, s.name as store_name
       FROM orders o
       JOIN products p ON p.id=o.product_id
       JOIN stores s ON s.id=o.store_id
       WHERE o.id=?1`
    )
    .bind(orderId)
    .first();

  if (!row) return;

  const msg =
    `🧾 *New Order*\n` +
    `Order: ${row.id}\n` +
    `Customer: ${row.user_phone}\n` +
    `Store: ${row.store_name}\n` +
    `Product: ${row.product_name}\n` +
    `Amount: ₦${row.amount}\n` +
    `Status: ${row.status}\n\n` +
    `Reply:\n` +
    `CONFIRM ${row.id}\n` +
    `or\nREJECT ${row.id}`;

  await sendWhatsApp(env, env.OWNER_PHONE, { type: "text", text: { body: msg } });

  if (row.proof_media_url) {
    await sendWhatsApp(env, env.OWNER_PHONE, {
      type: "text",
      text: { body: `Payment proof link (temporary):\n${row.proof_media_url}` },
    });
  }
}

async function updateOrderStatus(env, orderId, status) {
  await env.DB.prepare(
    `UPDATE orders SET status=?2, updated_at=?3 WHERE id=?1`
  )
    .bind(orderId, status, nowIso())
    .run();
}

async function handleOwnerCommand(env, from, textBody) {
  const t = textBody.trim();

  // Confirm/Reject
  const m1 = t.match(/^(CONFIRM|REJECT)\s+(\S+)/i);
  if (m1) {
    const action = m1[1].toUpperCase();
    const orderId = m1[2];

    const order = await env.DB.prepare("SELECT * FROM orders WHERE id=?1").bind(orderId).first();
    if (!order) {
      await sendWhatsApp(env, from, { type: "text", text: { body: "Order not found." } });
      return;
    }

    if (action === "CONFIRM") {
      await updateOrderStatus(env, orderId, "confirmed");
      await sendWhatsApp(env, from, { type: "text", text: { body: `✅ Confirmed ${orderId}` } });
      await sendWhatsApp(env, order.user_phone, {
        type: "text",
        text: { body: `✅ Payment confirmed. Your order ${orderId} is confirmed. We'll deliver shortly.` },
      });
    } else {
      await updateOrderStatus(env, orderId, "rejected");
      await sendWhatsApp(env, from, { type: "text", text: { body: `❌ Rejected ${orderId}` } });
      await sendWhatsApp(env, order.user_phone, {
        type: "text",
        text: { body: `❌ Payment rejected for order ${orderId}. If you think this is a mistake, contact support.` },
      });
    }
    return;
  }

  // ADMIN commands
  if (!t.toUpperCase().startsWith("ADMIN")) {
    await sendWhatsApp(env, from, { type: "text", text: { body: "Owner commands: ADMIN ..., CONFIRM <id>, REJECT <id>" } });
    return;
  }

  const cmd = t.slice(5).trim(); // after ADMIN
  if (/^STORES$/i.test(cmd)) {
    const rows = await env.DB.prepare("SELECT id, name, category_id FROM stores ORDER BY created_at DESC LIMIT 20").all();
    if (!rows.results.length) {
      await sendWhatsApp(env, from, { type: "text", text: { body: "No stores yet." } });
      return;
    }
    const lines = rows.results.map((s) => `- ${s.id} • ${s.name} (${s.category_id})`).join("\n");
    await sendWhatsApp(env, from, { type: "text", text: { body: `Stores:\n${lines}` } });
    return;
  }

  const m2 = cmd.match(/^PRODUCTS\s+(\S+)$/i);
  if (m2) {
    const storeId = m2[1];
    const rows = await env.DB.prepare("SELECT id, name, price, stock FROM products WHERE store_id=?1 ORDER BY created_at DESC LIMIT 30")
      .bind(storeId)
      .all();
    if (!rows.results.length) {
      await sendWhatsApp(env, from, { type: "text", text: { body: "No products for that store." } });
      return;
    }
    const lines = rows.results.map((p) => `- ${p.id} • ${p.name} • ₦${p.price} • stock:${p.stock}`).join("\n");
    await sendWhatsApp(env, from, { type: "text", text: { body: `Products:\n${lines}` } });
    return;
  }

  const m3 = cmd.match(/^ADDSTORE\s+(.+)$/i);
  if (m3) {
    const parts = m3[1].split("|").map((x) => x.trim());
    const [name, category] = parts;
    if (!name || !category) {
      await sendWhatsApp(env, from, { type: "text", text: { body: "Usage: ADMIN ADDSTORE StoreName|categorySlug" } });
      return;
    }
    const cat = await env.DB.prepare("SELECT id FROM categories WHERE id=?1").bind(category).first();
    if (!cat) {
      await sendWhatsApp(env, from, { type: "text", text: { body: "Unknown category. Use one of: digital, gaming, services, physical, auto, others" } });
      return;
    }
    const storeId = uid("st");
    await env.DB.prepare("INSERT INTO stores (id, name, category_id, owner_phone, created_at) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(storeId, name, category, from, nowIso())
      .run();
    await sendWhatsApp(env, from, { type: "text", text: { body: `✅ Store created.\nID: ${storeId}\nName: ${name}\nCategory: ${category}` } });
    return;
  }

  const m4 = cmd.match(/^ADDPRODUCT\s+(.+)$/i);
  if (m4) {
    const parts = m4[1].split("|").map((x) => x.trim());
    const [storeId, name, priceStr, stockStr, imageUrl] = parts;
    if (!storeId || !name || !priceStr || !stockStr) {
      await sendWhatsApp(env, from, { type: "text", text: { body: "Usage: ADMIN ADDPRODUCT storeId|Name|Price|Stock|ImageUrl(optional)" } });
      return;
    }
    const store = await env.DB.prepare("SELECT id FROM stores WHERE id=?1").bind(storeId).first();
    if (!store) {
      await sendWhatsApp(env, from, { type: "text", text: { body: "Store not found. Use ADMIN STORES." } });
      return;
    }
    const price = parseInt(priceStr, 10);
    const stock = parseInt(stockStr, 10);
    if (!Number.isFinite(price) || !Number.isFinite(stock)) {
      await sendWhatsApp(env, from, { type: "text", text: { body: "Price and Stock must be numbers." } });
      return;
    }
    const productId = uid("pr");
    await env.DB.prepare(
      "INSERT INTO products (id, store_id, name, price, stock, image_url, active, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)"
    )
      .bind(productId, storeId, name, price, stock, imageUrl || null, nowIso())
      .run();

    await sendWhatsApp(env, from, { type: "text", text: { body: `✅ Product added.\nID: ${productId}\n${name} • ₦${price} • stock:${stock}` } });
    return;
  }

  await sendWhatsApp(env, from, {
    type: "text",
    text: {
      body:
        "Admin commands:\n" +
        "ADMIN STORES\n" +
        "ADMIN ADDSTORE Name|categorySlug\n" +
        "ADMIN PRODUCTS <storeId>\n" +
        "ADMIN ADDPRODUCT storeId|Name|Price|Stock|ImageUrl(optional)\n\n" +
        "Owner review:\nCONFIRM <orderId>\nREJECT <orderId>",
    },
  });
}

async function handleUserMessage(env, from, msg) {
  const session = await getSession(env, from);

  // Normalize incoming text (supports text messages and interactive replies)
  let textBody = null;
  let interactiveId = null;

  if (msg.type === "text") textBody = (msg.text?.body || "").trim();
  if (msg.type === "interactive") {
    const i = msg.interactive || {};
    if (i.type === "button_reply") interactiveId = i.button_reply?.id;
    if (i.type === "list_reply") interactiveId = i.list_reply?.id;
  }

  // Images (payment proof)
  if (msg.type === "image") {
    if (session.state === "AWAITING_PROOF" && session.data?.orderId) {
      const mediaId = msg.image?.id;
      const mediaUrl = mediaId ? await getMediaUrl(env, mediaId) : null;

      await env.DB.prepare(
        `UPDATE orders SET status='awaiting_review', proof_media_id=?2, proof_media_url=?3, updated_at=?4 WHERE id=?1`
      )
        .bind(session.data.orderId, mediaId || null, mediaUrl || null, nowIso())
        .run();

      await sendWhatsApp(env, from, { type: "text", text: { body: "✅ Proof received. We'll confirm shortly." } });

      await notifyOwnerNewOrder(env, session.data.orderId);

      await clearSession(env, from);
      return;
    }

    await sendWhatsApp(env, from, { type: "text", text: { body: "I got your image. Type START to browse, or HELP for help." } });
    return;
  }

  // Quick keywords
  const upper = (textBody || "").toUpperCase();
  if (upper === "START") {
    await clearSession(env, from);
    await sendWhatsApp(env, from, buildMainMenu());
    return;
  }
  if (upper === "HELP") {
    await sendWhatsApp(env, from, buildHelp());
    return;
  }

  // Menu actions
  if (interactiveId === "MENU_BROWSE" || upper === "BROWSE") {
    await setSession(env, from, "BROWSING", {});
    await sendWhatsApp(env, from, await buildCategoryList(env));
    return;
  }
  if (interactiveId === "MENU_HELP") {
    await sendWhatsApp(env, from, buildHelp());
    return;
  }

  // Category selected
  if (interactiveId && interactiveId.startsWith("CAT_")) {
    const categoryId = interactiveId.slice(4);
    await setSession(env, from, "BROWSING_CAT", { categoryId });
    await sendWhatsApp(env, from, await buildProductList(env, categoryId));
    return;
  }

  // Product selected
  if (interactiveId && interactiveId.startsWith("PROD_")) {
    const productId = interactiveId.slice(5);
    await setSession(env, from, "VIEWING_PROD", { productId });
    await sendProductDetails(env, from, productId);
    return;
  }

  // Buy pressed
  if (interactiveId && interactiveId.startsWith("BUY_")) {
    const productId = interactiveId.slice(4);
    const created = await createOrder(env, from, productId);
    if (!created.ok) {
      await sendWhatsApp(env, from, { type: "text", text: { body: `❌ ${created.reason}` } });
      return;
    }

    await setSession(env, from, "AWAITING_PROOF", { orderId: created.orderId });

    const payText =
      `🧾 *Order created*\n` +
      `Order ID: ${created.orderId}\n` +
      `Item: ${created.productName}\n` +
      `Amount: ₦${created.amount}\n\n` +
      `*Payment (Manual MVP)*\n` +
      `Send payment to the owner's provided account.\n` +
      `Then send a *payment screenshot proof* here.\n\n` +
      `Once we confirm, we will deliver.`;

    await sendWhatsApp(env, from, {
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: payText },
        action: {
          buttons: [
            { type: "reply", reply: { id: "PROOF_NOW", title: "I've Paid" } },
            { type: "reply", reply: { id: "MENU_BROWSE", title: "Browse" } },
          ],
        },
      },
    });
    return;
  }

  if (interactiveId === "PROOF_NOW") {
    await setSession(env, from, "AWAITING_PROOF", session.data || {});
    await sendWhatsApp(env, from, { type: "text", text: { body: "Send your payment screenshot proof now ✅" } });
    return;
  }

  // If owner, handle owner/admin text commands
  if (from === normPhone(env.OWNER_PHONE)) {
    if (textBody) {
      await handleOwnerCommand(env, from, textBody);
      return;
    }
  }

  // Fallback
  await sendWhatsApp(env, from, { type: "text", text: { body: "Type START to begin, or HELP." } });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Webhook verification (GET)
    if (url.pathname === "/webhook" && request.method === "GET") {
      const mode = url.searchParams.get("hub.mode");
      const token = url.searchParams.get("hub.verify_token");
      const challenge = url.searchParams.get("hub.challenge");

      if (mode === "subscribe" && token && token === env.VERIFY_TOKEN) {
        return text(challenge || "", 200);
      }
      return text("forbidden", 403);
    }

    // Webhook receiver (POST)
    if (url.pathname === "/webhook" && request.method === "POST") {
      const payload = await request.json().catch(() => null);
      if (!payload) return json({ ok: false, error: "invalid_json" }, 400);

      // WhatsApp webhook structure:
      // entry[].changes[].value.messages[]
      try {
        const entry = payload.entry?.[0];
        const change = entry?.changes?.[0];
        const value = change?.value;

        const messages = value?.messages || [];
        for (const msg of messages) {
          const from = normPhone(msg.from);
          if (!from) continue;
          await handleUserMessage(env, from, msg);
        }
      } catch (e) {
        console.log("webhook handle error", e);
      }

      return json({ ok: true });
    }

    // Small health check
    if (url.pathname === "/" && request.method === "GET") {
      return json({ ok: true, service: "whatsapp-store-mvp", time: nowIso() });
    }

    return text("Not found", 404);
  },
};

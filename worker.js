/**
 * LUZxUZUY AI Account Gateway
 * Cloudflare Workers + D1
 *
 * Required binding:
 *   DB = Cloudflare D1 database
 *
 * Required variables:
 *   AI_WORKER_URL = https://luau-agent.duy889652.workers.dev/
 *   FRONTEND_ORIGIN = https://tzuyhub.github.io
 *
 * Deploy schema.sql to D1 before deploying this Worker.
 */

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const PBKDF2_ITERATIONS = 310000;
const encoder = new TextEncoder();

function json(data, status = 200, origin = "*", extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Vary": "Origin",
      ...extra
    }
  });
}

function getOrigin(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.FRONTEND_ORIGIN || "https://tzuyhub.github.io")
    .split(",").map(x => x.trim()).filter(Boolean);
  if (allowed.includes(origin)) return origin;
  if (!origin) return allowed[0] || "null";
  return null;
}

function randomHex(bytes = 32) {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return [...data].map(x => x.toString(16).padStart(2, "0")).join("");
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}

async function derivePassword(password, saltHex) {
  const salt = new Uint8Array(saltHex.match(/.{2}/g).map(x => parseInt(x, 16)));
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256"
  }, key, 256);
  return [...new Uint8Array(bits)].map(x => x.toString(16).padStart(2, "0")).join("");
}

function bearer(request) {
  const value = request.headers.get("Authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7).trim() : "";
}

async function requireUser(request, env) {
  const token = bearer(request);
  if (!token || token.length < 40) return null;
  const tokenHash = await sha256(token);
  const now = Math.floor(Date.now() / 1000);
  return await env.DB.prepare(`
    SELECT u.id, u.username, u.email
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).bind(tokenHash, now).first();
}

async function bodyJson(request) {
  try { return await request.json(); }
  catch { return null; }
}

function validEmail(email) {
  return typeof email === "string" &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

function userView(user) {
  return { id: user.id, username: user.username, email: user.email };
}

async function createSession(env, userId) {
  const token = randomHex(32);
  const now = Math.floor(Date.now() / 1000);
  const id = crypto.randomUUID();
  await env.DB.prepare(`
    INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).bind(id, userId, await sha256(token), now + SESSION_TTL_SECONDS, now).run();
  return { token, expiresAt: now + SESSION_TTL_SECONDS };
}

async function authRegister(request, env, origin) {
  const data = await bodyJson(request);
  if (!data) return json({ error: "JSON không hợp lệ." }, 400, origin);

  const username = String(data.username || "").trim();
  const email = String(data.email || "").trim().toLowerCase();
  const password = String(data.password || "");

  if (username.length < 2 || username.length > 32)
    return json({ error: "Tên người dùng phải dài 2–32 ký tự." }, 400, origin);
  if (!validEmail(email))
    return json({ error: "Email không hợp lệ." }, 400, origin);
  if (password.length < 10 || password.length > 128)
    return json({ error: "Mật khẩu phải dài 10–128 ký tự." }, 400, origin);

  const existing = await env.DB.prepare(
    "SELECT id FROM users WHERE email = ?"
  ).bind(email).first();
  if (existing) return json({ error: "Email đã được đăng ký." }, 409, origin);

  const id = crypto.randomUUID();
  const salt = randomHex(16);
  const passwordHash = await derivePassword(password, salt);
  const now = Math.floor(Date.now() / 1000);

  try {
    await env.DB.prepare(`
      INSERT INTO users (id, username, email, password_hash, password_salt, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).bind(id, username, email, passwordHash, salt, now).run();
  } catch {
    return json({ error: "Không thể tạo tài khoản. Email có thể đã tồn tại." }, 409, origin);
  }

  const session = await createSession(env, id);
  return json({
    ok: true,
    token: session.token,
    expires_at: session.expiresAt,
    user: { id, username, email }
  }, 201, origin);
}

async function authLogin(request, env, origin) {
  const data = await bodyJson(request);
  if (!data) return json({ error: "JSON không hợp lệ." }, 400, origin);
  const email = String(data.email || "").trim().toLowerCase();
  const password = String(data.password || "");
  if (!validEmail(email) || !password)
    return json({ error: "Email hoặc mật khẩu không hợp lệ." }, 400, origin);

  const user = await env.DB.prepare(`
    SELECT id, username, email, password_hash, password_salt
    FROM users WHERE email = ?
  `).bind(email).first();

  // Perform a PBKDF2 operation even for unknown email to reduce timing differences.
  const salt = user?.password_salt || "00112233445566778899aabbccddeeff";
  const candidate = await derivePassword(password, salt);
  if (!user || candidate !== user.password_hash)
    return json({ error: "Email hoặc mật khẩu không chính xác." }, 401, origin);

  const session = await createSession(env, user.id);
  return json({
    ok: true,
    token: session.token,
    expires_at: session.expiresAt,
    user: userView(user)
  }, 200, origin);
}

async function listConversations(user, env, origin) {
  const rows = await env.DB.prepare(`
    SELECT c.id, c.title, c.created_at, c.updated_at,
      (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
    FROM conversations c
    WHERE c.user_id = ?
    ORDER BY c.updated_at DESC
    LIMIT 100
  `).bind(user.id).all();
  return json({ conversations: rows.results || [] }, 200, origin);
}

async function getConversation(id, user, env, origin) {
  const conversation = await env.DB.prepare(`
    SELECT id, title, created_at, updated_at
    FROM conversations WHERE id = ? AND user_id = ?
  `).bind(id, user.id).first();
  if (!conversation) return json({ error: "Không tìm thấy hội thoại." }, 404, origin);

  const rows = await env.DB.prepare(`
    SELECT id, role, content, sources_json, created_at
    FROM messages WHERE conversation_id = ? AND user_id = ?
    ORDER BY created_at ASC LIMIT 500
  `).bind(id, user.id).all();

  return json({
    conversation,
    messages: (rows.results || []).map(m => ({
      id: m.id, role: m.role, content: m.content,
      sources: safeJson(m.sources_json, []), created_at: m.created_at
    }))
  }, 200, origin);
}

function safeJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

async function deleteConversation(id, user, env, origin) {
  const result = await env.DB.prepare(
    "DELETE FROM conversations WHERE id = ? AND user_id = ?"
  ).bind(id, user.id).run();
  if (!result.meta?.changes) return json({ error: "Không tìm thấy hội thoại." }, 404, origin);
  return json({ ok: true }, 200, origin);
}

async function chat(request, user, env, origin) {
  const data = await bodyJson(request);
  if (!data) return json({ error: "JSON không hợp lệ." }, 400, origin);

  const message = String(data.message || "").trim();
  if (!message || message.length > 20000)
    return json({ error: "Tin nhắn phải có từ 1 đến 20.000 ký tự." }, 400, origin);

  let conversationId = String(data.conversation_id || "");
  const now = Math.floor(Date.now() / 1000);
  let conversation;

  if (conversationId) {
    conversation = await env.DB.prepare(
      "SELECT id, title FROM conversations WHERE id = ? AND user_id = ?"
    ).bind(conversationId, user.id).first();
    if (!conversation) return json({ error: "Hội thoại không tồn tại hoặc không thuộc tài khoản." }, 404, origin);
  } else {
    conversationId = crypto.randomUUID();
    const title = message.slice(0, 72);
    await env.DB.prepare(`
      INSERT INTO conversations (id, user_id, title, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).bind(conversationId, user.id, title, now, now).run();
    conversation = { id: conversationId, title };
  }

  await env.DB.prepare(`
    INSERT INTO messages (id, conversation_id, user_id, role, content, sources_json, created_at)
    VALUES (?, ?, ?, 'user', ?, '[]', ?)
  `).bind(crypto.randomUUID(), conversationId, user.id, message, now).run();

  const prior = await env.DB.prepare(`
    SELECT role, content FROM messages
    WHERE conversation_id = ? AND user_id = ?
    ORDER BY created_at ASC LIMIT 40
  `).bind(conversationId, user.id).all();

  const aiUrl = env.AI_WORKER_URL || "https://luau-agent.duy889652.workers.dev/";
  let aiResponse;
  try {
    aiResponse = await fetch(aiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({
        message,
        prompt: message,
        messages: prior.results || [],
        history: (prior.results || []).slice(0, -1),
        search: Boolean(data.search),
        web_search: Boolean(data.search),
        stream: false
      }),
      signal: AbortSignal.timeout(90000)
    });
  } catch (error) {
    return json({
      error: "Không kết nối được AI Worker.",
      detail: String(error.message || error),
      conversation_id: conversationId,
      user_message_saved: true
    }, 502, origin);
  }

  const raw = await aiResponse.text();
  let aiData;
  try { aiData = JSON.parse(raw); }
  catch { aiData = { response: raw }; }

  if (!aiResponse.ok) {
    return json({
      error: "AI Worker trả về lỗi.",
      upstream_status: aiResponse.status,
      detail: aiData,
      conversation_id: conversationId
    }, 502, origin);
  }

  let answer = aiData.answer ?? aiData.response ?? aiData.output ??
    aiData.text ?? aiData.result ?? aiData.content ??
    aiData.choices?.[0]?.message?.content;

  if (answer && typeof answer === "object") answer = JSON.stringify(answer, null, 2);
  if (!answer) answer = "AI Worker chưa trả về trường nội dung được hỗ trợ.";

  const sources = aiData.sources ?? aiData.references ??
    aiData.citations ?? aiData.search_results ?? [];
  const sourcesArray = Array.isArray(sources) ? sources : [];
  const assistantTime = Math.floor(Date.now() / 1000);

  await env.DB.prepare(`
    INSERT INTO messages (id, conversation_id, user_id, role, content, sources_json, created_at)
    VALUES (?, ?, ?, 'assistant', ?, ?, ?)
  `).bind(
    crypto.randomUUID(), conversationId, user.id,
    String(answer), JSON.stringify(sourcesArray), assistantTime
  ).run();

  await env.DB.prepare(
    "UPDATE conversations SET updated_at = ? WHERE id = ? AND user_id = ?"
  ).bind(assistantTime, conversationId, user.id).run();

  return json({
    ok: true,
    conversation_id: conversationId,
    answer: String(answer),
    sources: sourcesArray
  }, 200, origin);
}

export default {
  async fetch(request, env) {
    const origin = getOrigin(request, env);
    if (!origin) return new Response("Origin not allowed", { status: 403 });

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
          "Access-Control-Max-Age": "86400",
          "Vary": "Origin"
        }
      });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (request.method === "POST" && path === "/auth/register")
        return await authRegister(request, env, origin);

      if (request.method === "POST" && path === "/auth/login")
        return await authLogin(request, env, origin);

      if (request.method === "GET" && path === "/auth/me") {
        const user = await requireUser(request, env);
        if (!user) return json({ error: "UNAUTHENTICATED" }, 401, origin);
        return json({ user: userView(user) }, 200, origin);
      }

      if (request.method === "POST" && path === "/auth/logout") {
        const token = bearer(request);
        if (token) await env.DB.prepare(
          "DELETE FROM sessions WHERE token_hash = ?"
        ).bind(await sha256(token)).run();
        return json({ ok: true }, 200, origin);
      }

      const user = await requireUser(request, env);
      if (!user) return json({ error: "UNAUTHENTICATED" }, 401, origin);

      if (request.method === "GET" && path === "/conversations")
        return await listConversations(user, env, origin);

      if (request.method === "POST" && path === "/chat")
        return await chat(request, user, env, origin);

      const match = path.match(/^\/conversations\/([0-9a-f-]{36})$/i);
      if (match && request.method === "GET")
        return await getConversation(match[1], user, env, origin);
      if (match && request.method === "DELETE")
        return await deleteConversation(match[1], user, env, origin);

      return json({ error: "Not found" }, 404, origin);
    } catch (error) {
      console.error("Gateway error:", error);
      return json({ error: "Internal server error" }, 500, origin);
    }
  }
};

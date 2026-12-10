import { randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import { pool } from "../db.js";
import { createSession, destroySession, requireAuth } from "../auth.js";

export const api = Router();

const id = () => randomBytes(16).toString("hex");
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const allowedFormats = new Set(["Post", "Reel", "Story"]);
const allowedFilters = new Set(["Original", "Neón", "Cálido", "B&N"]);

function fail(response, status, message) {
  response.status(status).json({ error: message });
}

function accountView(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    handle: `@${user.email.split("@")[0]}`,
    avatar: "asset:aria",
    preferences: user.preferences || {}
  };
}

function parseImage(image) {
  if (!image) return { imageData: null, error: null };
  if (typeof image !== "string" || image.length > 560000) {
    return { error: "La imagen debe ser una imagen válida de 400 KB o menos." };
  }
  const match = /^data:image\/(jpeg|png|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(image);
  if (!match || Buffer.from(match[2], "base64").length > 409600) {
    return { error: "La imagen debe ser JPG, PNG, WEBP o GIF y pesar 400 KB o menos." };
  }
  return { imageData: image, error: null };
}

function postSelect() {
  return `SELECT p.id, p.user_id, p.author_name, p.author_handle, p.author_avatar_key,
                 p.body, p.image_data, p.image_key, p.format, p.filter, p.verified,
                 p.base_likes + (SELECT count(*)::int FROM post_likes l WHERE l.post_id = p.id) AS likes,
                 p.share_count AS shares, p.created_at,
                 EXISTS (SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = $1) AS liked,
                 EXISTS (SELECT 1 FROM post_saves s WHERE s.post_id = p.id AND s.user_id = $1) AS saved,
                 COALESCE((
                   SELECT json_agg(json_build_object('user', c.author_name, 'text', c.body) ORDER BY c.created_at)
                   FROM comments c WHERE c.post_id = p.id
                 ), '[]'::json) AS comments
          FROM posts p`;
}

function mapPost(row) {
  return {
    id: row.id,
    userId: row.user_id,
    author: row.author_name,
    handle: row.author_handle,
    verified: row.verified,
    avatar: `asset:${row.author_avatar_key}`,
    time: row.created_at,
    text: row.body,
    image: row.image_data || `asset:${row.image_key || "pavilion"}`,
    format: row.format,
    filter: row.filter,
    likes: Number(row.likes),
    liked: row.liked,
    comments: row.comments,
    shares: Number(row.shares),
    saved: row.saved
  };
}

function daySection(date) {
  const ageDays = (Date.now() - new Date(date).getTime()) / 86400000;
  return ageDays < 1 ? "Hoy" : ageDays < 7 ? "Esta semana" : "Anteriores";
}

api.get("/health", async (request, response) => {
  await pool.query("SELECT 1");
  response.json({ status: "ok", database: "connected" });
});

api.post("/auth/register", async (request, response) => {
  const name = typeof request.body.name === "string" ? request.body.name.trim() : "";
  const email = typeof request.body.email === "string" ? request.body.email.trim().toLowerCase() : "";
  const password = typeof request.body.password === "string" ? request.body.password : "";
  if (!name || name.length > 60 || !emailPattern.test(email) || email.length > 254 || password.length < 8 || password.length > 128) {
    fail(response, 400, "Revisa nombre, correo y contraseña. La contraseña debe tener entre 8 y 128 caracteres.");
    return;
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const user = await pool.query(
    "INSERT INTO users (id, name, email, password_hash) VALUES ($1, $2, $3, $4) RETURNING id, name, email, preferences",
    [randomUUID(), name, email, passwordHash]
  ).catch(error => {
    if (error.code === "23505") return null;
    throw error;
  });
  if (!user) {
    fail(response, 409, "Ya existe una cuenta con ese correo.");
    return;
  }
  await createSession(response, user.rows[0].id);
  response.status(201).json({ user: accountView(user.rows[0]) });
});

api.post("/auth/login", async (request, response) => {
  const email = typeof request.body.email === "string" ? request.body.email.trim().toLowerCase() : "";
  const password = typeof request.body.password === "string" ? request.body.password : "";
  if (!email || !password) {
    fail(response, 400, "Escribe tu correo y contraseña.");
    return;
  }
  const result = await pool.query(
    "SELECT id, name, email, password_hash, preferences FROM users WHERE email = $1",
    [email]
  );
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    fail(response, 401, "El correo o la contraseña no son correctos.");
    return;
  }
  await createSession(response, user.id);
  response.json({ user: accountView(user) });
});

api.post("/auth/logout", async (request, response) => {
  await destroySession(request, response);
  response.status(204).end();
});

api.get("/auth/me", requireAuth, (request, response) => {
  response.json({ user: accountView(request.user) });
});

api.get("/bootstrap", requireAuth, async (request, response) => {
  const userId = request.user.id;
  const [posts, notifications, chats, live] = await Promise.all([
    pool.query(`${postSelect()} ORDER BY p.created_at DESC LIMIT 100`, [userId]),
    pool.query(
      `SELECT n.id, n.type, n.actor_id, n.actor_name, n.body, n.post_id, n.created_at,
              (n.read_at IS NULL) AS unread,
              (n.type = 'follows' AND EXISTS (
                SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.followed_id = n.actor_id
              )) AS following,
              p.image_data, p.image_key
       FROM notifications n LEFT JOIN posts p ON p.id = n.post_id
       WHERE n.recipient_id = $1 ORDER BY n.created_at DESC LIMIT 100`,
      [userId]
    ),
    pool.query(
      `WITH contacts AS (
         SELECT DISTINCT CASE WHEN sender_id = $1 THEN recipient_id ELSE sender_id END AS user_id
         FROM messages WHERE sender_id = $1 OR recipient_id = $1
       )
       SELECT u.id, u.name, u.email, 'asset:aria' AS avatar,
              (SELECT m.body FROM messages m
               WHERE (m.sender_id = $1 AND m.recipient_id = u.id)
                  OR (m.sender_id = u.id AND m.recipient_id = $1)
               ORDER BY m.created_at DESC LIMIT 1) AS preview,
              (SELECT m.created_at FROM messages m
               WHERE (m.sender_id = $1 AND m.recipient_id = u.id)
                  OR (m.sender_id = u.id AND m.recipient_id = $1)
               ORDER BY m.created_at DESC LIMIT 1) AS last_message_at,
              (SELECT count(*)::int FROM messages m
               WHERE m.sender_id = u.id AND m.recipient_id = $1 AND m.read_at IS NULL) AS unread,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'from', CASE WHEN m.sender_id = $1 THEN 'me' ELSE 'them' END,
                  'text', m.body, 'createdAt', m.created_at
                ) ORDER BY m.created_at)
                FROM messages m
                WHERE (m.sender_id = $1 AND m.recipient_id = u.id)
                   OR (m.sender_id = u.id AND m.recipient_id = $1)
              ), '[]'::json) AS history
       FROM contacts c JOIN users u ON u.id = c.user_id
       ORDER BY last_message_at DESC`,
      [userId]
    ),
    pool.query(
      `SELECT r.title, r.gifts_sent,
              EXISTS (SELECT 1 FROM live_stage_members s WHERE s.room_id = r.id AND s.user_id = $1) AS joined,
              COALESCE((
                SELECT json_agg(json_build_object('user', u.name, 'avatar', 'asset:aria', 'text', lm.body) ORDER BY lm.created_at)
                FROM (SELECT * FROM live_messages WHERE room_id = r.id ORDER BY created_at DESC LIMIT 30) lm
                JOIN users u ON u.id = lm.user_id
              ), '[]'::json) AS messages
       FROM live_rooms r WHERE r.id = 'main'`,
      [userId]
    )
  ]);
  const notificationRows = notifications.rows.map(item => ({
    id: item.id,
    actorId: item.actor_id,
    type: item.type,
    section: daySection(item.created_at),
    user: item.actor_name,
    avatar: "asset:aria",
    badge: item.type === "follows" ? "user-plus" : item.type === "comments" ? "message-circle" : item.type === "messages" ? "message-circle" : "heart",
    badgeBg: item.type === "follows" ? "bg-blue-500" : "bg-violet-600",
    text: item.body,
    time: new Date(item.created_at).toLocaleString(),
    thumb: item.image_data || (item.image_key ? `asset:${item.image_key}` : undefined),
    following: item.type === "follows" ? item.following : undefined,
    unread: item.unread
  }));
  const liveRoom = live.rows[0];
  response.json({
    user: accountView(request.user),
    posts: posts.rows.map(mapPost),
    notifications: notificationRows,
    chats: chats.rows.map(chat => ({
      id: chat.id,
      name: chat.name,
      email: chat.email,
      avatar: chat.avatar,
      online: false,
      preview: chat.preview,
      time: chat.last_message_at ? new Date(chat.last_message_at).toLocaleString() : "",
      unread: Number(chat.unread),
      isVoice: false,
      history: chat.history
    })),
    live: {
      title: liveRoom?.title || "Tech & Design Hub",
      giftsSent: Number(liveRoom?.gifts_sent || 0),
      joinedStage: Boolean(liveRoom?.joined),
      messages: liveRoom?.messages || []
    },
    preferences: request.user.preferences || {}
  });
});

api.get("/posts", requireAuth, async (request, response) => {
  const result = await pool.query(`${postSelect()} ORDER BY p.created_at DESC LIMIT 100`, [request.user.id]);
  response.json({ posts: result.rows.map(mapPost) });
});

api.post("/posts", requireAuth, async (request, response) => {
  const body = typeof request.body.text === "string" ? request.body.text.trim() : "";
  const format = request.body.format || "Post";
  const filter = request.body.filter || "Original";
  const { imageData, error } = parseImage(request.body.imageData);
  if (!body || body.length > 2000 || !allowedFormats.has(format) || !allowedFilters.has(filter) || error) {
    fail(response, 400, error || "Revisa el texto, formato y filtro de la publicación.");
    return;
  }
  const postId = id();
  await pool.query(
    `INSERT INTO posts (id, user_id, author_name, author_handle, author_avatar_key, body, image_data, image_key, format, filter, verified)
     VALUES ($1, $2, $3, $4, 'aria', $5, $6, $7, $8, $9, false)`,
    [postId, request.user.id, request.user.name, `@${request.user.email.split("@")[0]}`, body, imageData, imageData ? null : "pavilion", format, filter]
  );
  const result = await pool.query(`${postSelect()} WHERE p.id = $2`, [request.user.id, postId]);
  response.status(201).json({ post: mapPost(result.rows[0]) });
});

api.post("/posts/:postId/like", requireAuth, async (request, response) => {
  const existing = await pool.query("DELETE FROM post_likes WHERE post_id = $1 AND user_id = $2", [request.params.postId, request.user.id]);
  const liked = !existing.rowCount;
  if (liked) {
    const inserted = await pool.query(
      "INSERT INTO post_likes (post_id, user_id) SELECT id, $2 FROM posts WHERE id = $1 ON CONFLICT DO NOTHING",
      [request.params.postId, request.user.id]
    );
    if (!inserted.rowCount) {
      fail(response, 404, "No encontramos esa publicación.");
      return;
    }
    await pool.query(
      `INSERT INTO notifications (id, recipient_id, actor_id, actor_name, type, body, post_id)
       SELECT $1, p.user_id, $2, $3, 'likes', 'le dio me gusta a tu publicación', p.id
       FROM posts p WHERE p.id = $4 AND p.user_id IS NOT NULL AND p.user_id <> $2`,
      [id(), request.user.id, request.user.name, request.params.postId]
    );
  }
  const count = await pool.query(
    "SELECT base_likes + (SELECT count(*)::int FROM post_likes WHERE post_id = posts.id) AS likes FROM posts WHERE id = $1",
    [request.params.postId]
  );
  if (!count.rowCount) {
    fail(response, 404, "No encontramos esa publicación.");
    return;
  }
  response.json({ liked, likes: Number(count.rows[0].likes) });
});

api.post("/posts/:postId/save", requireAuth, async (request, response) => {
  const removed = await pool.query("DELETE FROM post_saves WHERE post_id = $1 AND user_id = $2", [request.params.postId, request.user.id]);
  const saved = !removed.rowCount;
  if (saved) {
    const inserted = await pool.query(
      "INSERT INTO post_saves (post_id, user_id) SELECT id, $2 FROM posts WHERE id = $1 ON CONFLICT DO NOTHING",
      [request.params.postId, request.user.id]
    );
    if (!inserted.rowCount) {
      fail(response, 404, "No encontramos esa publicación.");
      return;
    }
  }
  response.json({ saved });
});

api.post("/posts/:postId/share", requireAuth, async (request, response) => {
  const result = await pool.query("UPDATE posts SET share_count = share_count + 1 WHERE id = $1 RETURNING share_count", [request.params.postId]);
  if (!result.rowCount) {
    fail(response, 404, "No encontramos esa publicación.");
    return;
  }
  response.json({ shares: Number(result.rows[0].share_count) });
});

api.post("/posts/:postId/comments", requireAuth, async (request, response) => {
  const body = typeof request.body.text === "string" ? request.body.text.trim() : "";
  if (!body || body.length > 500) {
    fail(response, 400, "El comentario debe tener entre 1 y 500 caracteres.");
    return;
  }
  const commentId = id();
  const result = await pool.query(
    `INSERT INTO comments (id, post_id, user_id, author_name, body)
     SELECT $1, p.id, $3, $4, $5 FROM posts p WHERE p.id = $2
     RETURNING author_name AS "user", body AS text, created_at`,
    [commentId, request.params.postId, request.user.id, request.user.name, body]
  );
  if (!result.rowCount) {
    fail(response, 404, "No encontramos esa publicación.");
    return;
  }
  await pool.query(
    `INSERT INTO notifications (id, recipient_id, actor_id, actor_name, type, body, post_id)
     SELECT $1, p.user_id, $2, $3, 'comments', 'comentó en tu publicación', p.id
     FROM posts p WHERE p.id = $4 AND p.user_id IS NOT NULL AND p.user_id <> $2`,
    [id(), request.user.id, request.user.name, request.params.postId]
  );
  response.status(201).json({ comment: result.rows[0] });
});

api.get("/users", requireAuth, async (request, response) => {
  const query = typeof request.query.q === "string" ? request.query.q.trim() : "";
  if (query.length < 2) {
    response.json({ users: [] });
    return;
  }
  const result = await pool.query(
    `SELECT u.id, u.name, u.email,
            EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.followed_id = u.id) AS following
     FROM users u WHERE u.id <> $1 AND (u.name ILIKE $2 OR u.email ILIKE $2)
     ORDER BY u.name LIMIT 20`,
    [request.user.id, `%${query.replace(/[%_]/g, "\\$&")}%`]
  );
  response.json({ users: result.rows.map(user => ({ ...user, avatar: "asset:aria" })) });
});

api.post("/users/:userId/follow", requireAuth, async (request, response) => {
  const followedId = request.params.userId;
  if (followedId === request.user.id) {
    fail(response, 400, "No puedes seguir tu propia cuenta.");
    return;
  }
  const target = await pool.query("SELECT id, name FROM users WHERE id = $1", [followedId]);
  if (!target.rowCount) {
    fail(response, 404, "No encontramos esa cuenta.");
    return;
  }
  const removed = await pool.query(
    "DELETE FROM follows WHERE follower_id = $1 AND followed_id = $2",
    [request.user.id, followedId]
  );
  const following = !removed.rowCount;
  if (following) {
    await pool.query("INSERT INTO follows (follower_id, followed_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [request.user.id, followedId]);
    await pool.query(
      "INSERT INTO notifications (id, recipient_id, actor_id, actor_name, type, body) VALUES ($1, $2, $3, $4, 'follows', 'comenzó a seguirte')",
      [id(), followedId, request.user.id, request.user.name]
    );
  }
  response.json({ following });
});

api.get("/notifications", requireAuth, async (request, response) => {
  const result = await pool.query(
    `SELECT n.id, n.type, n.actor_id, n.actor_name, n.body, n.post_id, n.created_at,
            (n.read_at IS NULL) AS unread,
            (n.type = 'follows' AND EXISTS (
              SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.followed_id = n.actor_id
            )) AS following,
            p.image_data, p.image_key
     FROM notifications n LEFT JOIN posts p ON p.id = n.post_id
     WHERE n.recipient_id = $1 ORDER BY n.created_at DESC LIMIT 100`,
    [request.user.id]
  );
  response.json({ notifications: result.rows });
});

api.post("/notifications/:notificationId/read", requireAuth, async (request, response) => {
  await pool.query("UPDATE notifications SET read_at = now() WHERE id = $1 AND recipient_id = $2", [request.params.notificationId, request.user.id]);
  response.status(204).end();
});

api.get("/chats", requireAuth, async (request, response) => {
  const result = await pool.query(
    `WITH contacts AS (
       SELECT DISTINCT CASE WHEN sender_id = $1 THEN recipient_id ELSE sender_id END AS user_id
       FROM messages WHERE sender_id = $1 OR recipient_id = $1
     )
     SELECT u.id, u.name, u.email, 'asset:aria' AS avatar,
            (SELECT m.body FROM messages m
             WHERE (m.sender_id = $1 AND m.recipient_id = u.id) OR (m.sender_id = u.id AND m.recipient_id = $1)
             ORDER BY m.created_at DESC LIMIT 1) AS preview,
            (SELECT m.created_at FROM messages m
             WHERE (m.sender_id = $1 AND m.recipient_id = u.id) OR (m.sender_id = u.id AND m.recipient_id = $1)
             ORDER BY m.created_at DESC LIMIT 1) AS last_message_at,
            (SELECT count(*)::int FROM messages m
             WHERE m.sender_id = u.id AND m.recipient_id = $1 AND m.read_at IS NULL) AS unread,
            COALESCE((
              SELECT json_agg(json_build_object('from', CASE WHEN m.sender_id = $1 THEN 'me' ELSE 'them' END, 'text', m.body, 'createdAt', m.created_at) ORDER BY m.created_at)
              FROM messages m
              WHERE (m.sender_id = $1 AND m.recipient_id = u.id) OR (m.sender_id = u.id AND m.recipient_id = $1)
            ), '[]'::json) AS history
     FROM contacts c JOIN users u ON u.id = c.user_id ORDER BY last_message_at DESC`,
    [request.user.id]
  );
  response.json({
    chats: result.rows.map(chat => ({
      id: chat.id, name: chat.name, email: chat.email, avatar: chat.avatar, online: false,
      preview: chat.preview, time: chat.last_message_at, unread: Number(chat.unread),
      isVoice: false, history: chat.history
    }))
  });
});

api.post("/chats/:userId/messages", requireAuth, async (request, response) => {
  const body = typeof request.body.text === "string" ? request.body.text.trim() : "";
  if (!body || body.length > 2000 || request.params.userId === request.user.id) {
    fail(response, 400, "El mensaje debe tener entre 1 y 2000 caracteres.");
    return;
  }
  const result = await pool.query(
    `INSERT INTO messages (id, sender_id, recipient_id, body)
     SELECT $1, $2, u.id, $4 FROM users u WHERE u.id = $3
     RETURNING id, body AS text, created_at`,
    [id(), request.user.id, request.params.userId, body]
  );
  if (!result.rowCount) {
    fail(response, 404, "No encontramos esa cuenta.");
    return;
  }
  await pool.query(
    "INSERT INTO notifications (id, recipient_id, actor_id, actor_name, type, body) VALUES ($1, $2, $3, $4, 'messages', 'te envió un mensaje')",
    [id(), request.params.userId, request.user.id, request.user.name]
  );
  response.status(201).json({ message: result.rows[0] });
});

api.post("/chats/:userId/read", requireAuth, async (request, response) => {
  await pool.query("UPDATE messages SET read_at = now() WHERE sender_id = $1 AND recipient_id = $2 AND read_at IS NULL", [request.params.userId, request.user.id]);
  response.status(204).end();
});

api.get("/live", requireAuth, async (request, response) => {
  const [room, messages] = await Promise.all([
    pool.query(
      `SELECT r.title, r.gifts_sent,
              EXISTS (SELECT 1 FROM live_stage_members s WHERE s.room_id = r.id AND s.user_id = $1) AS joined
       FROM live_rooms r WHERE r.id = 'main'`,
      [request.user.id]
    ),
    pool.query(
      `SELECT u.name AS "user", 'asset:aria' AS avatar, lm.body AS text, lm.created_at
       FROM live_messages lm JOIN users u ON u.id = lm.user_id
       WHERE lm.room_id = 'main' ORDER BY lm.created_at DESC LIMIT 30`
    )
  ]);
  response.json({
    ...room.rows[0],
    giftsSent: Number(room.rows[0]?.gifts_sent || 0),
    joinedStage: Boolean(room.rows[0]?.joined),
    messages: messages.rows.reverse()
  });
});

api.post("/live/messages", requireAuth, async (request, response) => {
  const body = typeof request.body.text === "string" ? request.body.text.trim() : "";
  if (!body || body.length > 240) {
    fail(response, 400, "El mensaje debe tener entre 1 y 240 caracteres.");
    return;
  }
  const result = await pool.query(
    `INSERT INTO live_messages (id, room_id, user_id, body) VALUES ($1, 'main', $2, $3)
     RETURNING body AS text, created_at`,
    [id(), request.user.id, body]
  );
  response.status(201).json({ message: { user: request.user.name, avatar: "asset:aria", ...result.rows[0] } });
});

api.post("/live/stage", requireAuth, async (request, response) => {
  const existing = await pool.query("DELETE FROM live_stage_members WHERE room_id = 'main' AND user_id = $1", [request.user.id]);
  const joined = !existing.rowCount;
  if (joined) {
    await pool.query("INSERT INTO live_stage_members (room_id, user_id) VALUES ('main', $1) ON CONFLICT DO NOTHING", [request.user.id]);
  }
  response.json({ joinedStage: joined });
});

api.post("/live/gifts", requireAuth, async (request, response) => {
  const result = await pool.query("UPDATE live_rooms SET gifts_sent = gifts_sent + 1, updated_at = now() WHERE id = 'main' RETURNING gifts_sent");
  response.json({ giftsSent: Number(result.rows[0].gifts_sent) });
});

api.patch("/live", requireAuth, async (request, response) => {
  const title = typeof request.body.title === "string" ? request.body.title.trim() : "";
  if (!title || title.length > 120) {
    fail(response, 400, "El título debe tener entre 1 y 120 caracteres.");
    return;
  }
  const result = await pool.query("UPDATE live_rooms SET title = $1, host_id = $2, updated_at = now() WHERE id = 'main' RETURNING title", [title, request.user.id]);
  response.json({ title: result.rows[0].title });
});

api.get("/preferences", requireAuth, (request, response) => {
  response.json({ preferences: request.user.preferences || {} });
});

api.patch("/preferences", requireAuth, async (request, response) => {
  const allowed = new Set(["aiModeration", "twoFactorEnabled", "privacyMessages", "privacyStories", "darkMode"]);
  const current = request.user.preferences || {};
  const changes = Object.fromEntries(Object.entries(request.body || {}).filter(([key]) => allowed.has(key)));
  if (Object.keys(changes).some(key => key === "aiModeration" || key === "twoFactorEnabled" || key === "darkMode") &&
      Object.entries(changes).some(([key, value]) => ["aiModeration", "twoFactorEnabled", "darkMode"].includes(key) && typeof value !== "boolean")) {
    fail(response, 400, "Una preferencia tiene un tipo de dato no válido.");
    return;
  }
  const privacyValues = {
    privacyMessages: ["Todos", "Amigos y conexiones", "Solo yo"],
    privacyStories: ["Todos", "Amigos", "Solo yo"]
  };
  for (const [key, values] of Object.entries(privacyValues)) {
    if (key in changes && !values.includes(changes[key])) {
      fail(response, 400, "La opción de privacidad seleccionada no es válida.");
      return;
    }
  }
  const preferences = { ...current, ...changes };
  await pool.query("UPDATE users SET preferences = $1 WHERE id = $2", [JSON.stringify(preferences), request.user.id]);
  response.json({ preferences });
});

api.get("/studio", requireAuth, async (request, response) => {
  const [posts, followers, likes] = await Promise.all([
    pool.query("SELECT count(*)::int AS count FROM posts WHERE user_id = $1", [request.user.id]),
    pool.query("SELECT count(*)::int AS count FROM follows WHERE followed_id = $1", [request.user.id]),
    pool.query(
      `SELECT COALESCE(sum(p.base_likes + (SELECT count(*) FROM post_likes l WHERE l.post_id = p.id)), 0)::int AS count
       FROM posts p WHERE p.user_id = $1`,
      [request.user.id]
    )
  ]);
  response.json({
    posts: Number(posts.rows[0].count),
    followers: Number(followers.rows[0].count),
    likes: Number(likes.rows[0].count),
    revenue: 0,
    revenueByDay: [0, 0, 0, 0, 0, 0, 0]
  });
});

api.post("/calls", requireAuth, async (request, response) => {
  const recipientId = typeof request.body.recipientId === "string" ? request.body.recipientId : "";
  const callType = request.body.callType;
  if (!["voice-call", "video-call"].includes(callType) || recipientId === request.user.id) {
    fail(response, 400, "La llamada no es válida.");
    return;
  }
  const result = await pool.query(
    `INSERT INTO call_logs (id, caller_id, recipient_id, call_type)
     SELECT $1, $2, id, $4 FROM users WHERE id = $3 RETURNING id, started_at`,
    [id(), request.user.id, recipientId, callType]
  );
  if (!result.rowCount) {
    fail(response, 404, "No encontramos esa cuenta.");
    return;
  }
  response.status(201).json({ callId: result.rows[0].id, startedAt: result.rows[0].started_at });
});

api.post("/calls/:callId/end", requireAuth, async (request, response) => {
  await pool.query(
    "UPDATE call_logs SET ended_at = now() WHERE id = $1 AND caller_id = $2 AND ended_at IS NULL",
    [request.params.callId, request.user.id]
  );
  response.status(204).end();
});

api.get("/profile/:userId", requireAuth, async (request, response) => {
  const targetId = request.params.userId === "me" ? request.user.id : request.params.userId;
  const result = await pool.query(
    `SELECT u.id, u.name, u.email,
            (SELECT count(*)::int FROM posts p WHERE p.user_id = u.id AND p.format <> 'Story') AS posts,
            (SELECT count(*)::int FROM follows f WHERE f.followed_id = u.id) AS followers,
            (SELECT count(*)::int FROM follows f WHERE f.follower_id = u.id) AS following,
            EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $2 AND f.followed_id = u.id) AS is_following
     FROM users u WHERE u.id = $1`,
    [targetId, request.user.id]
  );
  if (!result.rowCount) {
    fail(response, 404, "No encontramos ese perfil.");
    return;
  }
  response.json({ profile: { ...result.rows[0], handle: `@${result.rows[0].email.split("@")[0]}`, avatar: "asset:aria" } });
});

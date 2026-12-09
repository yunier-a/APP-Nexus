import { createHash, randomBytes } from "node:crypto";
import { pool } from "./db.js";

const COOKIE_NAME = "nexus_session";
const sessionDays = Math.min(Math.max(Number(process.env.SESSION_DAYS) || 14, 1), 90);

function readCookie(request, name) {
  const cookies = request.headers.cookie || "";
  const prefix = `${name}=`;
  const item = cookies.split(";").map(value => value.trim()).find(value => value.startsWith(prefix));
  return item ? decodeURIComponent(item.slice(prefix.length)) : null;
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function cookieOptions(maxAgeSeconds) {
  return [
    `${COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
    process.env.NODE_ENV === "production" ? "Secure" : ""
  ].filter(Boolean).join("; ");
}

export async function createSession(response, userId) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionDays * 86400000);
  await pool.query(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)",
    [randomBytes(16).toString("hex"), userId, hashToken(token), expiresAt]
  );
  response.setHeader("Set-Cookie", `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionDays * 86400}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
}

export async function destroySession(request, response) {
  const token = readCookie(request, COOKIE_NAME);
  if (token) {
    await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
  }
  response.setHeader("Set-Cookie", cookieOptions(0));
}

export async function requireAuth(request, response, next) {
  try {
    const token = readCookie(request, COOKIE_NAME);
    if (!token) {
      response.status(401).json({ error: "Inicia sesión para continuar." });
      return;
    }

    const result = await pool.query(
      `SELECT u.id, u.name, u.email, u.preferences, u.created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [hashToken(token)]
    );
    if (!result.rowCount) {
      response.setHeader("Set-Cookie", cookieOptions(0));
      response.status(401).json({ error: "La sesión expiró. Inicia sesión de nuevo." });
      return;
    }
    request.user = result.rows[0];
    next();
  } catch (error) {
    next(error);
  }
}

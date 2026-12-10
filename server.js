import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { pool } from "./db.js";
import { api } from "./routes/api.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "..");
const frontendRoot = path.join(projectRoot, "frontend");
const app = express();
const port = Number(process.env.PORT) || 3000;

app.disable("x-powered-by");
if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: "600kb", strict: true }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Demasiados intentos. Espera unos minutos y vuelve a probar." }
});
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/register", authLimiter);
app.use("/api", api);

app.get("/", (request, response) => response.sendFile(path.join(frontendRoot, "index.html")));
app.use((request, response, next) => {
  if (/^\/(?:backend|node_modules)(?:\/|$)/i.test(request.path) || request.path === "/nexus_red_social_pro.html") {
    response.sendStatus(404);
    return;
  }
  next();
});
app.use(express.static(frontendRoot, {
  dotfiles: "deny",
  index: false,
  fallthrough: true,
  setHeaders(response, filePath) {
    if (filePath.endsWith("app.js")) response.setHeader("Cache-Control", "no-cache");
  }
}));

app.use((request, response) => {
  response.status(404).json({ error: "No encontramos esa ruta." });
});

app.use((error, request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  console.error("Error en el servidor:", error);
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
  response.status(status).json({
    error: status === 500 && process.env.NODE_ENV === "production"
      ? "Ocurrió un error interno. Inténtalo más tarde."
      : error.message || "Ocurrió un error interno."
  });
});

async function start() {
  const schema = await readFile(path.join(here, "db", "schema.sql"), "utf8");
  await pool.query(schema);
  app.listen(port, "0.0.0.0", () => {
    console.log(`NEXUS listo en el puerto ${port}`);
  });
}

start().catch(error => {
  console.error("No se pudo iniciar NEXUS. Verifica DATABASE_URL y el esquema:", error);
  process.exitCode = 1;
});

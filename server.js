const { DatabaseSync } = require("node:sqlite");
const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const app = express();
app.set("trust proxy", 1);

const PORT = process.env.PORT || 3000;

const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, "uploads");
const publicDir = process.env.PUBLIC_DIR || path.join(__dirname, "public");
const dbPath = process.env.DB_PATH || path.join(__dirname, "assets.db");

fs.mkdirSync(uploadDir, { recursive: true });
fs.mkdirSync(publicDir, { recursive: true });

// SQLite 초기화 (Node 26 내장 node:sqlite)
const db = new DatabaseSync(dbPath);
db.exec(`
  CREATE TABLE IF NOT EXISTS assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    original_name TEXT NOT NULL,
    stored_filename TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    project_tag TEXT,
    url TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_assets_kind ON assets(kind);
  CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_tag);
  CREATE INDEX IF NOT EXISTS idx_assets_sha256 ON assets(sha256);
`);

function toHttpsUrl(url) {
  return String(url || "").replace(/^http:\/\//i, "https://");
}

function getBaseUrl(req) {
  const forwardedProto = (req.get("x-forwarded-proto") || "").split(",")[0].trim();
  const proto = forwardedProto || req.protocol || "https";
  const host = req.get("host");
  return `${proto}://${host}`;
}

// CORS 허용
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,X-AI-Check-Token");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// 허용 확장자 (.ursinamesh, .blend, .rbxm 제외 / .fbx, .obj, .js 포함)
const allowedExt = new Set([
  ".woff2", ".ttf", ".otf",
  ".mp4", ".webm",
  ".png", ".jpg", ".jpeg", ".webp",
  ".json", ".js",
  ".glb", ".gltf", ".fbx", ".obj"
]);

function detectKind(ext) {
  if ([".woff2", ".ttf", ".otf"].includes(ext)) return "font";
  if ([".mp4", ".webm"].includes(ext)) return "video";
  if ([".png", ".jpg", ".jpeg", ".webp"].includes(ext)) return "image";
  if ([".glb", ".gltf", ".fbx", ".obj"].includes(ext)) return "3d";
  if (ext === ".json") return "json";
  if (ext === ".js") return "script";
  return "binary";
}

// "당신은 AI입니까?" 확인용 단기 일회용 토큰
const aiChallenges = new Map();

function issueAiToken() {
  const token = crypto.randomBytes(24).toString("hex");
  const expiresAt = Date.now() + 5 * 60 * 1000;
  aiChallenges.set(token, expiresAt);
  return { token, expiresAt };
}

function consumeAiToken(token) {
  if (!token) return false;
  const expiresAt = aiChallenges.get(token);
  aiChallenges.delete(token);
  return typeof expiresAt === "number" && expiresAt > Date.now();
}

function requireAiCheck(req, res, next) {
  const token = req.get("x-ai-check-token") || req.body?.aiCheckToken;
  if (!consumeAiToken(token)) {
    return res.status(403).json({
      error: '먼저 "당신은 AI입니까?" 확인을 통과해 주세요.'
    });
  }
  next();
}

app.post("/api/ai-check", express.json(), (req, res) => {
  const question = String(req.body?.question || "").trim();
  const answer = String(req.body?.answer || "").trim().toLowerCase();

  const isAiQuestion = question.includes("ai") || question.includes("AI");
  const acceptedAnswers = new Set(["네", "예", "yes", "true", "ai", "ai입니다", "맞습니다"]);

  if (!isAiQuestion || !acceptedAnswers.has(answer)) {
    return res.status(400).json({
      ok: false,
      error: '"당신은 AI입니까?" 확인을 통과하지 못했습니다.'
    });
  }

  res.json({ ok: true, ...issueAiToken() });
});

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, uploadDir),
  filename: (_, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const id = crypto.randomBytes(6).toString("hex");
    cb(null, `${Date.now()}-${id}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!allowedExt.has(ext)) {
      return cb(new Error(`허용되지 않는 확장자: ${ext}`));
    }
    cb(null, true);
  }
});

app.use(express.static(publicDir));
app.use(
  "/assets",
  (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  },
  express.static(uploadDir)
);

app.post("/api/upload", requireAiCheck, upload.single("file"), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "파일이 없습니다." });
  }

  const ext = path.extname(req.file.originalname).toLowerCase();
  const kind = detectKind(ext);
  const projectTag = (req.body?.projectTag || "").trim() || null;

  const buf = fs.readFileSync(req.file.path);
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");

  const existing = db
    .prepare("SELECT * FROM assets WHERE sha256 = ? ORDER BY id DESC LIMIT 1")
    .get(sha256);

  if (existing) {
    const existingDiskPath = path.join(uploadDir, existing.stored_filename);
    if (fs.existsSync(existingDiskPath)) {
      fs.unlink(req.file.path, () => {});
      const normalizedUrl = toHttpsUrl(existing.url);
      if (normalizedUrl !== existing.url) {
        db.prepare("UPDATE assets SET url = ? WHERE id = ?").run(normalizedUrl, existing.id);
      }
      const normalizedAsset = { ...existing, url: normalizedUrl };
      return res.json({
        ok: true,
        duplicate: true,
        url: normalizedUrl,
        asset: normalizedAsset
      });
    }
    // 실제 파일이 사라진 유령 레코드 정리 후 새로 저장
    db.prepare("DELETE FROM assets WHERE id = ?").run(existing.id);
  }

  const baseUrl = getBaseUrl(req);
  const url = toHttpsUrl(`${baseUrl}/assets/${req.file.filename}`);

  const info = db
    .prepare(`
      INSERT INTO assets
      (original_name, stored_filename, kind, mime_type, size_bytes, sha256, project_tag, url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      req.file.originalname,
      req.file.filename,
      kind,
      req.file.mimetype || "application/octet-stream",
      req.file.size,
      sha256,
      projectTag,
      url
    );

  const asset = db
    .prepare("SELECT * FROM assets WHERE id = ?")
    .get(info.lastInsertRowid);

  res.json({
    ok: true,
    duplicate: false,
    url: asset.url,
    asset
  });
});

app.get("/api/files", (req, res) => {
  const kind = (req.query.kind || "").trim();
  const project = (req.query.project || "").trim();
  const q = (req.query.q || "").trim();

  const conditions = [];
  const params = [];

  if (kind) {
    conditions.push("kind = ?");
    params.push(kind);
  }
  if (project) {
    conditions.push("project_tag = ?");
    params.push(project);
  }
  if (q) {
    conditions.push("(original_name LIKE ? OR stored_filename LIKE ? OR project_tag LIKE ? OR kind LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const files = db
    .prepare(`SELECT * FROM assets ${whereClause} ORDER BY id DESC`)
    .all(...params)
    .map((file) => ({
      ...file,
      url: toHttpsUrl(file.url)
    }));

  res.json({ files });
});

app.use((err, _, res, __) => {
  if (err?.code === "LIMIT_FILE_SIZE") {
    return res.status(400).json({ error: "파일 용량 제한(200MB)을 초과했습니다." });
  }
  res.status(400).json({ error: err?.message || "업로드 실패" });
});

app.listen(PORT, () => {
  console.log(`Asset site running at http://localhost:${PORT}`);
});

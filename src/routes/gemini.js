import { Router } from 'express';
import fetch from 'node-fetch';
import path from 'path';
import Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { authMiddleware } from '../middleware/auth.js';
import { JWT_SECRET } from '../index.js';

const GCLI_URL = process.env.GEMINI_BACKEND_URL || 'http://127.0.0.1:7861';
const GCLI_TOKEN = process.env.GEMINI_ADMIN_TOKEN || '';
const GCLI_DB_PATH = process.env.GEMINI_CREDENTIALS_DB || '/opt/gcli2api/data/creds/credentials.db';

function ensureGeminiBackendKey(db, userId) {
  let row = db.prepare('SELECT backend_key FROM backend_keys WHERE user_id = ? AND platform = ?').get(userId, 'gemini');
  if (row) return row.backend_key;
  const key = `sk-${uuidv4().replace(/-/g, '')}`;
  db.prepare('INSERT OR REPLACE INTO backend_keys (user_id, platform, backend_key) VALUES (?, ?, ?)')
    .run(userId, 'gemini', key);
  return key;
}

function setGeminiCredentialOwner(filePath, mode, ownerKey) {
  const filename = path.basename(filePath || '');
  if (!filename || !filename.endsWith('.json')) {
    throw new Error('gcli2api 未返回有效凭证文件名');
  }
  const table = mode === 'antigravity' ? 'antigravity_credentials' : 'credentials';
  const gdb = new Database(GCLI_DB_PATH);
  try {
    const info = gdb.prepare(`UPDATE ${table} SET owner_key = ? WHERE filename = ?`).run(ownerKey, filename);
    if (info.changes < 1) {
      throw new Error(`未找到刚保存的 Gemini 凭证: ${filename}`);
    }
  } finally {
    gdb.close();
  }
  return filename;
}

export function geminiRouter(db) {
  const router = Router();

  // Start OAuth flow
  router.post('/start', authMiddleware(JWT_SECRET), async (req, res) => {
    try {
      const mode = req.body.mode || 'geminicli';
      ensureGeminiBackendKey(db, req.user.id);
      const resp = await fetch(`${GCLI_URL}/auth/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${GCLI_TOKEN}`
        },
        body: JSON.stringify({ mode, project_id: req.body.project_id || '' })
      });
      const data = await resp.json();
      if (!resp.ok) return res.status(resp.status).json(data);
      res.json({ auth_url: data.auth_url, state: data.state });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Complete OAuth via callback URL (user pastes the redirect URL)
  router.post('/callback-url', authMiddleware(JWT_SECRET), async (req, res) => {
    try {
      const { callback_url, mode, project_id } = req.body;
      const credMode = mode || 'geminicli';
      if (!callback_url) return res.status(400).json({ error: '请提供回调URL' });

      const ownerKey = ensureGeminiBackendKey(db, req.user.id);
      const resp = await fetch(`${GCLI_URL}/auth/callback-url`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${GCLI_TOKEN}`
        },
        body: JSON.stringify({ callback_url, mode: credMode, project_id: project_id || '' })
      });
      const data = await resp.json();
      if (!resp.ok) return res.status(resp.status).json(data);

      const filename = setGeminiCredentialOwner(data.file_path, credMode, ownerKey);

      db.prepare(
        "INSERT INTO credentials (user_id, platform, label, credential_data, status) VALUES (?, 'gemini', ?, ?, 'active')"
      ).run(req.user.id, `Gemini (${credMode})`, JSON.stringify({ file_path: filename, mode: credMode }));

      res.json({ message: '认证成功，凭证已保存并已绑定到你的账号', file_path: filename });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // User-visible status: count only credentials owned by this user
  router.get('/status', authMiddleware(JWT_SECRET), async (req, res) => {
    try {
      const ownerKey = ensureGeminiBackendKey(db, req.user.id);
      const gdb = new Database(GCLI_DB_PATH);
      try {
        const cli = gdb.prepare('SELECT COUNT(*) AS c FROM credentials WHERE owner_key = ?').get(ownerKey).c;
        const ag = gdb.prepare('SELECT COUNT(*) AS c FROM antigravity_credentials WHERE owner_key = ?').get(ownerKey).c;
        res.json({ total_credentials: cli + ag, geminicli: cli, antigravity: ag });
      } finally {
        gdb.close();
      }
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

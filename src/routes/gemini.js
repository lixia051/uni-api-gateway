import { Router } from 'express';
import fetch from 'node-fetch';
import { authMiddleware } from '../middleware/auth.js';
import { JWT_SECRET } from '../index.js';

const GCLI_URL = process.env.GEMINI_BACKEND_URL || 'http://127.0.0.1:7861';
const GCLI_TOKEN = process.env.GEMINI_ADMIN_TOKEN || '';

export function geminiRouter(db) {
  const router = Router();

  // Start OAuth flow
  router.post('/start', authMiddleware(JWT_SECRET), async (req, res) => {
    try {
      const mode = req.body.mode || 'geminicli';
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
      if (!callback_url) return res.status(400).json({ error: '请提供回调URL' });

      const resp = await fetch(`${GCLI_URL}/auth/callback-url`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${GCLI_TOKEN}`
        },
        body: JSON.stringify({ callback_url, mode: mode || 'geminicli', project_id: project_id || '' })
      });
      const data = await resp.json();
      if (!resp.ok) return res.status(resp.status).json(data);

      // Mark user as having gemini credential
      const existing = db.prepare(
        "SELECT id FROM credentials WHERE user_id = ? AND platform = 'gemini' AND status = 'active'"
      ).get(req.user.id);
      
      if (!existing) {
        db.prepare(
          "INSERT INTO credentials (user_id, platform, label, credential_data, status) VALUES (?, 'gemini', ?, ?, 'active')"
        ).run(req.user.id, `Gemini (${mode})`, JSON.stringify({ file_path: data.file_path, mode }));
      }

      res.json({ message: '认证成功，凭证已保存', file_path: data.file_path });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Get credential count (user's view - just show total available)
  router.get('/status', authMiddleware(JWT_SECRET), async (req, res) => {
    try {
      const resp = await fetch(`${GCLI_URL}/creds/status?offset=0&limit=1&status_filter=all&mode=geminicli`, {
        headers: { 'Authorization': `Bearer ${GCLI_TOKEN}` }
      });
      const data = await resp.json();
      res.json({ total_credentials: data.total || 0 });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

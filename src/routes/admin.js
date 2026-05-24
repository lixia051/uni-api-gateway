import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';

export function adminRouter(db) {
  const router = Router();

  // Get current user info + API key
  router.get('/me', (req, res) => {
    const user = db.prepare('SELECT id, username, api_key, is_admin, created_at FROM users WHERE id = ?').get(req.user.id);
    res.json(user);
  });

  // Regenerate API key
  router.post('/regenerate-key', (req, res) => {
    const newKey = `sk-${uuidv4().replace(/-/g, '')}`;
    db.prepare('UPDATE users SET api_key = ? WHERE id = ?').run(newKey, req.user.id);
    res.json({ api_key: newKey });
  });

  // Admin: list all users
  router.get('/users', (req, res) => {
    if (!req.user.is_admin) return res.status(403).json({ error: '无权限' });
    const users = db.prepare('SELECT id, username, api_key, is_admin, created_at FROM users').all();
    res.json(users);
  });

  // Admin: list all credentials (with username)
  router.get('/all-credentials', (req, res) => {
    if (!req.user.is_admin) return res.status(403).json({ error: '无权限' });
    const creds = db.prepare(`
      SELECT c.id, c.platform, c.label, c.status, c.last_used_at, c.last_error, c.created_at, u.username
      FROM credentials c JOIN users u ON c.user_id = u.id
      ORDER BY c.created_at DESC
    `).all();
    res.json(creds);
  });

  return router;
}

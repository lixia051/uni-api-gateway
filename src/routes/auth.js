import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { v4 as uuidv4 } from 'uuid';
import { JWT_SECRET } from '../index.js';

export function authRouter(db) {
  const router = Router();

  // Register
  router.post('/register', (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: '用户名和密码不能为空' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: '密码至少6位' });
    }

    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existing) {
      return res.status(409).json({ error: '用户名已存在' });
    }

    const hash = bcrypt.hashSync(password, 10);
    const apiKey = `sk-${uuidv4().replace(/-/g, '')}`;
    
    // First user is admin
    const userCount = db.prepare('SELECT COUNT(*) as cnt FROM users').get().cnt;
    const isAdmin = userCount === 0 ? 1 : 0;

    db.prepare('INSERT INTO users (username, password_hash, api_key, is_admin) VALUES (?, ?, ?, ?)')
      .run(username, hash, apiKey, isAdmin);

    const user = db.prepare('SELECT id, username, is_admin FROM users WHERE username = ?').get(username);
    const token = jwt.sign({ id: user.id, username: user.username, is_admin: user.is_admin }, JWT_SECRET, { expiresIn: '7d' });

    res.json({ token, api_key: apiKey, user: { id: user.id, username: user.username, is_admin: user.is_admin } });
  });

  // Login
  router.post('/login', (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: '用户名和密码不能为空' });
    }

    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      return res.status(401).json({ error: '用户名或密码错误' });
    }

    const token = jwt.sign({ id: user.id, username: user.username, is_admin: user.is_admin }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, api_key: user.api_key, user: { id: user.id, username: user.username, is_admin: user.is_admin } });
  });

  return router;
}

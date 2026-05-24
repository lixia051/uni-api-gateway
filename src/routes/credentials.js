import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import fetch from 'node-fetch';
import { readFileSync, writeFileSync, appendFileSync } from 'fs';
import { execFileSync } from 'child_process';

// Backend endpoints (from environment variables)
const BACKENDS = {
  deepseek: { url: process.env.DS_BACKEND_URL || 'http://127.0.0.1:22219', adminKey: process.env.DS_ADMIN_KEY || '' },
  kimi: { url: process.env.KIMI_BACKEND_URL || 'http://127.0.0.1:8000', adminPassword: process.env.KIMI_ADMIN_PASSWORD || '' },
  glm: { url: process.env.GLM_BACKEND_URL || 'http://127.0.0.1:8002', adminKey: process.env.GLM_ADMIN_KEY || '' },
  gemini: { url: process.env.GEMINI_BACKEND_URL || 'http://127.0.0.1:7861', adminToken: process.env.GEMINI_ADMIN_TOKEN || '' },
};

// Data file paths (configurable)
const KIMI_ACCOUNTS_FILE = process.env.KIMI_ACCOUNTS_FILE || '/opt/kimi2api/data/kimi_accounts.json';
const KIMI_APIKEYS_FILE = process.env.KIMI_APIKEYS_FILE || '/opt/kimi2api/data/api_keys.json';
const GLM_TOKENS_FILE = process.env.GLM_TOKENS_FILE || '/opt/zai2api/data/tokens.txt';
const GLM_APIKEYS_FILE = process.env.GLM_APIKEYS_FILE || '/opt/zai2api/data/api_keys.json';

// Platform credential field definitions
const PLATFORM_FIELDS = {
  deepseek: {
    name: 'DeepSeek',
    fields: [
      { key: 'email', label: '邮箱', type: 'text', required: true },
      { key: 'password', label: '密码', type: 'password', required: true }
    ]
  },
  kimi: {
    name: 'Kimi (Moonshot)',
    fields: [
      { key: 'refresh_token', label: 'Refresh Token', type: 'text', required: true },
      { key: 'name', label: '账号名称', type: 'text', required: false }
    ]
  },
  glm: {
    name: 'GLM (智谱)',
    fields: [
      { key: 'refresh_token', label: 'Refresh Token (z.ai JWT)', type: 'text', required: true }
    ]
  },
  gemini: {
    name: 'Gemini (Google)',
    fields: [],
    note: '需要通过 OAuth 登录添加，点击下方按钮跳转',
    oauth_panel_url: '/gemini-auth'
  }
};

// --- Safe file-based backend operations (no shell injection) ---

function readJsonFile(path, fallback) {
  try { return JSON.parse(readFileSync(path, 'utf-8')); }
  catch { return fallback; }
}

function writeJsonFile(path, data) {
  writeFileSync(path, JSON.stringify(data, null, 2));
}

function kimiCreateKey(key, name) {
  const keys = readJsonFile(KIMI_APIKEYS_FILE, []);
  if (keys.find(k => k.key === key)) return;
  keys.push({ key, name, created_at: Date.now() / 1000, last_used: 0, request_count: 0, accounts: [] });
  writeJsonFile(KIMI_APIKEYS_FILE, keys);
}

function kimiAddAccountAndBind(backendKey, refreshToken, accountName) {
  // Add account to kimi_accounts.json
  const data = readJsonFile(KIMI_ACCOUNTS_FILE, { version: 1, accounts: [], updated_at: 0 });
  const accountId = uuidv4().replace(/-/g, '');
  const deviceId = String(Math.floor(Math.random() * 9e18) + 1e18);
  data.accounts.push({
    id: accountId,
    name: accountName,
    raw_token: refreshToken,
    enabled: true,
    max_concurrency: 2,
    min_interval_seconds: 0.5,
    device_id: deviceId,
    created_at: Date.now() / 1000,
    updated_at: Date.now() / 1000,
    cached_access_token: "",
    cached_access_expires_at: 0,
    cached_access_updated_at: 0,
  });
  data.updated_at = Date.now() / 1000;
  writeJsonFile(KIMI_ACCOUNTS_FILE, data);

  // Bind account to key in api_keys.json
  const keys = readJsonFile(KIMI_APIKEYS_FILE, []);
  const keyObj = keys.find(k => k.key === backendKey);
  if (keyObj) {
    if (!keyObj.accounts) keyObj.accounts = [];
    keyObj.accounts.push(accountId);
    writeJsonFile(KIMI_APIKEYS_FILE, keys);
  }

  return accountId;
}

function glmCreateKey(key, name) {
  const keys = readJsonFile(GLM_APIKEYS_FILE, []);
  if (keys.find(k => k.key === key)) return;
  keys.push({ key, name, tokens: [] });
  writeJsonFile(GLM_APIKEYS_FILE, keys);
}

function glmAddTokenAndBind(backendKey, token) {
  // Append token to tokens.txt
  const content = readFileSync(GLM_TOKENS_FILE, 'utf-8').trim();
  const lines = content.split('\n').filter(l => l.trim() && !l.startsWith('#'));
  if (!lines.includes(token)) {
    appendFileSync(GLM_TOKENS_FILE, '\n' + token + '\n');
  }

  // Bind token to key
  const keys = readJsonFile(GLM_APIKEYS_FILE, []);
  const keyObj = keys.find(k => k.key === backendKey);
  if (keyObj) {
    if (!keyObj.tokens) keyObj.tokens = [];
    if (!keyObj.tokens.includes(token)) keyObj.tokens.push(token);
    writeJsonFile(GLM_APIKEYS_FILE, keys);
  }
}

/**
 * Ensure user has a backend key for the given platform.
 */
async function ensureBackendKey(db, userId, platform) {
  let row = db.prepare('SELECT backend_key FROM backend_keys WHERE user_id = ? AND platform = ?').get(userId, platform);
  if (row) return row.backend_key;

  const key = `sk-${uuidv4().replace(/-/g, '')}`;

  if (platform === 'kimi') {
    kimiCreateKey(key, `user-${userId}`);
  } else if (platform === 'glm') {
    glmCreateKey(key, `user-${userId}`);
  } else if (platform === 'deepseek') {
    const user = db.prepare('SELECT api_key FROM users WHERE id = ?').get(userId);
    db.prepare('INSERT OR REPLACE INTO backend_keys (user_id, platform, backend_key) VALUES (?, ?, ?)')
      .run(userId, platform, user.api_key);
    return user.api_key;
  }

  db.prepare('INSERT OR REPLACE INTO backend_keys (user_id, platform, backend_key) VALUES (?, ?, ?)')
    .run(userId, platform, key);
  return key;
}

/**
 * Bind a credential to the user's backend key (safe, no shell exec)
 */
async function bindCredentialToBackend(db, userId, platform, credData) {
  const backendKey = await ensureBackendKey(db, userId, platform);

  if (platform === 'kimi') {
    const token = credData.refresh_token;
    const name = credData.name || `user-${userId}-${Date.now()}`;
    // Input validation
    if (!token || typeof token !== 'string' || token.length > 4096) {
      throw new Error('无效的 Refresh Token');
    }
    const accountId = kimiAddAccountAndBind(backendKey, token, name);
    execFileSync('docker', ['restart', 'kimi2api'], { timeout: 15000 });
    return { account_id: accountId, backend_key: backendKey };

  } else if (platform === 'glm') {
    const token = credData.refresh_token;
    if (!token || typeof token !== 'string' || token.length > 4096) {
      throw new Error('无效的 Token');
    }
    glmAddTokenAndBind(backendKey, token);
    execFileSync('docker', ['restart', 'zai2api'], { timeout: 15000 });
    return { backend_key: backendKey };

  } else if (platform === 'deepseek') {
    const resp = await fetch(`${BACKENDS.deepseek.url}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: credData.email, password: credData.password })
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error?.message || '注册失败');
    const dsKey = data.api_key || data.key || backendKey;
    db.prepare('INSERT OR REPLACE INTO backend_keys (user_id, platform, backend_key) VALUES (?, ?, ?)')
      .run(userId, 'deepseek', dsKey);
    return { backend_key: dsKey };
  }

  return { backend_key: backendKey };
}

export function credentialRouter(db) {
  const router = Router();

  // Get platform definitions
  router.get('/platforms', (req, res) => {
    const result = {};
    for (const [key, val] of Object.entries(PLATFORM_FIELDS)) {
      result[key] = { name: val.name, fields: val.fields };
      if (val.note) result[key].note = val.note;
      if (val.oauth_panel_url) result[key].oauth_panel_url = val.oauth_panel_url;
    }
    res.json(result);
  });

  // List user's credentials
  router.get('/', (req, res) => {
    const creds = db.prepare(
      'SELECT id, platform, label, status, last_used_at, last_error, created_at FROM credentials WHERE user_id = ? ORDER BY created_at DESC'
    ).all(req.user.id);
    res.json(creds);
  });

  // Add credential
  router.post('/', async (req, res) => {
    const { platform, label, credential_data } = req.body;

    if (!platform || !PLATFORM_FIELDS[platform]) {
      return res.status(400).json({ error: '不支持的平台' });
    }
    if (!credential_data || typeof credential_data !== 'object') {
      return res.status(400).json({ error: '凭证数据不能为空' });
    }

    const fields = PLATFORM_FIELDS[platform].fields;
    for (const field of fields) {
      if (field.required && !credential_data[field.key]) {
        return res.status(400).json({ error: `${field.label} 不能为空` });
      }
    }

    let backendRef = null;
    try {
      backendRef = await bindCredentialToBackend(db, req.user.id, platform, credential_data);
    } catch (err) {
      return res.status(500).json({ error: `后端绑定失败: ${err.message}` });
    }

    // Don't store raw credentials in local DB, only metadata
    const safeMeta = { platform, label: label || '', _backend_ref: backendRef };
    const result = db.prepare(
      'INSERT INTO credentials (user_id, platform, label, credential_data) VALUES (?, ?, ?, ?)'
    ).run(req.user.id, platform, label || `${PLATFORM_FIELDS[platform].name} 账号`, JSON.stringify(safeMeta));

    res.json({ id: result.lastInsertRowid, message: '添加成功' });
  });

  // Delete credential
  router.delete('/:id', (req, res) => {
    const cred = db.prepare('SELECT * FROM credentials WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!cred) return res.status(404).json({ error: '凭证不存在' });
    db.prepare('DELETE FROM credentials WHERE id = ?').run(req.params.id);
    res.json({ message: '删除成功' });
  });

  // Update credential status
  router.patch('/:id/status', (req, res) => {
    const { status, last_error } = req.body;
    const cred = db.prepare('SELECT id FROM credentials WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!cred) return res.status(404).json({ error: '凭证不存在' });
    db.prepare('UPDATE credentials SET status = ?, last_error = ? WHERE id = ?')
      .run(status, last_error || null, req.params.id);
    res.json({ message: '更新成功' });
  });

  return router;
}

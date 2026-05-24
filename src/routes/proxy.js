import { Router } from 'express';
import fetch from 'node-fetch';

// Model → platform + backend mapping
const MODEL_ROUTES = {
  // DeepSeek
  'deepseek-chat': { platform: 'deepseek', backend: 'http://127.0.0.1:22219', model: 'deepseek-chat' },
  'deepseek-default': { platform: 'deepseek', backend: 'http://127.0.0.1:22219', model: 'deepseek-default' },
  'deepseek-expert': { platform: 'deepseek', backend: 'http://127.0.0.1:22219', model: 'deepseek-expert' },
  // Kimi
  'kimi': { platform: 'kimi', backend: 'http://127.0.0.1:8000', model: 'kimi' },
  'kimi-k2': { platform: 'kimi', backend: 'http://127.0.0.1:8000', model: 'k2' },
  'kimi-k2.6': { platform: 'kimi', backend: 'http://127.0.0.1:8000', model: 'kimi-k2.6' },
  'kimi-thinking': { platform: 'kimi', backend: 'http://127.0.0.1:8000', model: 'kimi-thinking' },
  // GLM
  'glm-4-plus': { platform: 'glm', backend: 'http://127.0.0.1:8002', model: 'glm-4-plus' },
  'glm-4-flash': { platform: 'glm', backend: 'http://127.0.0.1:8002', model: 'glm-4-flash' },
  'glm-z1-flash': { platform: 'glm', backend: 'http://127.0.0.1:8002', model: 'glm-z1-flash' },
  // Gemini (use user's gateway api_key as auth - gcli2api filters by owner_key)
  'gemini-2.5-pro': { platform: 'gemini', backend: 'http://127.0.0.1:7861', model: 'gemini-2.5-pro' },
  'gemini-2.5-flash': { platform: 'gemini', backend: 'http://127.0.0.1:7861', model: 'gemini-2.5-flash' },
  'gemini-2.0-flash': { platform: 'gemini', backend: 'http://127.0.0.1:7861', model: 'gemini-2.0-flash' },
  'gemini-3-flash-preview': { platform: 'gemini', backend: 'http://127.0.0.1:7861', model: 'gemini-3-flash-preview' },
};

export function proxyRouter(db) {
  const router = Router();

  // Model list
  router.get('/models', (req, res) => {
    const models = Object.keys(MODEL_ROUTES).map(id => ({
      id,
      object: 'model',
      owned_by: MODEL_ROUTES[id].platform,
      created: Math.floor(Date.now() / 1000)
    }));
    res.json({ object: 'list', data: models });
  });

  // Chat completions proxy
  router.post('/chat/completions', async (req, res) => {
    // Auth via API key
    const apiKey = req.headers.authorization?.replace('Bearer ', '');
    if (!apiKey) return res.status(401).json({ error: { message: 'Missing API key' } });

    const user = db.prepare('SELECT * FROM users WHERE api_key = ?').get(apiKey);
    if (!user) return res.status(401).json({ error: { message: 'Invalid API key' } });

    const model = req.body.model;
    if (!model) return res.status(400).json({ error: { message: 'Missing model field' } });

    // Find route
    const route = MODEL_ROUTES[model];
    if (!route) {
      return res.status(400).json({ 
        error: { message: `Unknown model: ${model}. Available: ${Object.keys(MODEL_ROUTES).join(', ')}` }
      });
    }

    // Check user has credential for this platform
    const cred = db.prepare(
      "SELECT * FROM credentials WHERE user_id = ? AND platform = ? AND status = 'active' LIMIT 1"
    ).get(user.id, route.platform);

    if (!cred) {
      return res.status(400).json({ 
        error: { message: `没有可用的 ${route.platform} 凭证，请先在管理面板添加` }
      });
    }

    // Get user's backend key for this platform
    const backendKeyRow = db.prepare(
      'SELECT backend_key FROM backend_keys WHERE user_id = ? AND platform = ?'
    ).get(user.id, route.platform);

    if (!backendKeyRow) {
      return res.status(500).json({ 
        error: { message: `后端 Key 未创建，请重新添加凭证` }
      });
    }

    try {
      const backendUrl = `${route.backend}/v1/chat/completions`;
      const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${backendKeyRow.backend_key}`,
      };
      if (route.platform === 'gemini') {
        headers['Authorization'] = `Bearer ${process.env.GEMINI_ADMIN_TOKEN || ''}`;
        headers['X-Owner-Key'] = backendKeyRow.backend_key;
      }

      const body = { ...req.body, model: route.model };

      // Update last used
      db.prepare('UPDATE credentials SET last_used_at = datetime("now") WHERE id = ?').run(cred.id);

      const backendRes = await fetch(backendUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });

      // Stream or JSON response
      if (req.body.stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        backendRes.body.pipe(res);

        backendRes.body.on('error', () => {
          db.prepare("UPDATE credentials SET status = 'error', last_error = ? WHERE id = ?")
            .run('Stream interrupted', cred.id);
        });
      } else {
        const data = await backendRes.json();
        if (backendRes.status !== 200) {
          if (backendRes.status === 401 || backendRes.status === 403) {
            db.prepare("UPDATE credentials SET status = 'expired', last_error = ? WHERE id = ?")
              .run(JSON.stringify(data), cred.id);
          }
        }
        res.status(backendRes.status).json(data);
      }
    } catch (err) {
      console.error(`[proxy] Error for ${model}:`, err.message);
      db.prepare("UPDATE credentials SET last_error = ? WHERE id = ?")
        .run(err.message, cred.id);
      res.status(502).json({ error: { message: `Backend error: ${err.message}` } });
    }
  });

  return router;
}

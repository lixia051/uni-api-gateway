import { Router } from 'express';
import fetch from 'node-fetch';

// Error translation: backend English → user-friendly Chinese
function translateError(msg, platform) {
  const m = msg.toLowerCase();
  if (m.includes('no available') || m.includes('not configured') || m.includes('no valid'))
    return `${platform} 当前没有可用的凭证，可能全部被封或过期，请检查凭证状态`;
  if (m.includes('rate_limited') || m.includes('429') || m.includes('too many'))
    return `${platform} 请求过于频繁，已被限流，请稍后再试`;
  if (m.includes('banned') || m.includes('disabled') || m.includes('suspended'))
    return `${platform} 账号已被封禁，请更换凭证`;
  if (m.includes('token_refresh_failed') || m.includes('refresh') && m.includes('fail'))
    return `${platform} 凭证刷新失败，Token 可能已过期，请重新添加`;
  if (m.includes('unauthorized') || m.includes('invalid api key') || m.includes('401'))
    return `${platform} 认证失败，凭证无效或已过期`;
  if (m.includes('forbidden') || m.includes('403'))
    return `${platform} 访问被拒绝，账号权限不足或已被限制`;
  if (m.includes('timeout') || m.includes('timed out'))
    return `${platform} 响应超时，上游服务可能繁忙，请重试`;
  if (m.includes('network') || m.includes('econnrefused') || m.includes('econnreset'))
    return `${platform} 网络连接失败，上游服务暂时不可用`;
  if (m.includes('model') && (m.includes('not found') || m.includes('not available')))
    return `${platform} 不支持该模型，请检查模型名称`;
  if (m.includes('content_filter') || m.includes('safety'))
    return `${platform} 内容被安全过滤器拦截，请修改输入内容`;
  if (m.includes('quota') || m.includes('exceeded'))
    return `${platform} 配额已用完，请等待重置或更换凭证`;
  if (m.includes('server_error') || m.includes('500') || m.includes('internal'))
    return `${platform} 上游服务内部错误，请稍后重试`;
  // Fallback: return original with platform prefix
  return `${platform} 错误: ${msg}`;
}

// Backend definitions
const BACKENDS = {
  deepseek: { url: 'http://127.0.0.1:22219' },
  kimi: { url: 'http://127.0.0.1:8000' },
  glm: { url: 'http://127.0.0.1:8002' },
  gemini: { url: 'http://127.0.0.1:7861' },
};

// Backend admin keys for fetching model lists
const BACKEND_ADMIN_KEYS = {
  deepseek: process.env.DS_ADMIN_KEY || '',
  kimi: process.env.KIMI_ADMIN_KEY || '',
  glm: process.env.GLM_ADMIN_KEY || '',
  gemini: process.env.GEMINI_ADMIN_TOKEN || '',
};

// Model cache (refreshed periodically)
let modelCache = { data: [], lastFetch: 0 };
const CACHE_TTL = 60_000; // 1 minute

async function fetchAllModels() {
  if (Date.now() - modelCache.lastFetch < CACHE_TTL && modelCache.data.length > 0) {
    return modelCache.data;
  }

  const allModels = [];
  for (const [platform, cfg] of Object.entries(BACKENDS)) {
    try {
      const adminKey = BACKEND_ADMIN_KEYS[platform];
      const headers = adminKey ? { 'Authorization': `Bearer ${adminKey}` } : {};
      const resp = await fetch(`${cfg.url}/v1/models`, { headers });
      if (resp.ok) {
        const data = await resp.json();
        const models = (data.data || []).map(m => ({
          id: m.id,
          object: 'model',
          owned_by: platform,
          created: m.created || Math.floor(Date.now() / 1000),
        }));
        allModels.push(...models);
      }
    } catch (e) {
      console.error(`[models] Failed to fetch from ${platform}: ${e.message}`);
    }
  }

  modelCache = { data: allModels, lastFetch: Date.now() };

  // Fallback: add known models for backends that returned empty (e.g. kimi with no accounts)
  const FALLBACK_MODELS = {
    kimi: ['kimi', 'kimi-k2', 'kimi-k2.6', 'kimi-thinking', 'kimi-k2.6-search', 'kimi-research'],
    deepseek: ['deepseek-default', 'deepseek-expert', 'deepseek-chat'],
  };
  for (const [platform, models] of Object.entries(FALLBACK_MODELS)) {
    const hasModels = allModels.some(m => m.owned_by === platform);
    if (!hasModels) {
      for (const id of models) {
        allModels.push({ id, object: 'model', owned_by: platform, created: Math.floor(Date.now() / 1000) });
      }
    }
  }

  modelCache.data = allModels;
  return allModels;
}

function resolveBackend(modelId) {
  // Try exact match from cache
  const cached = modelCache.data.find(m => m.id === modelId);
  if (cached) {
    return { platform: cached.owned_by, backend: BACKENDS[cached.owned_by].url, model: modelId };
  }
  // Fallback: prefix matching
  if (modelId.startsWith('deepseek')) return { platform: 'deepseek', backend: BACKENDS.deepseek.url, model: modelId };
  if (modelId.startsWith('kimi') || modelId.startsWith('k2')) return { platform: 'kimi', backend: BACKENDS.kimi.url, model: modelId };
  if (modelId.startsWith('glm') || modelId.startsWith('chatglm')) return { platform: 'glm', backend: BACKENDS.glm.url, model: modelId };
  if (modelId.startsWith('gemini') || modelId.includes('claude') || modelId.includes('流式') || modelId.includes('假流式')) {
    return { platform: 'gemini', backend: BACKENDS.gemini.url, model: modelId };
  }
  return null;
}

export function proxyRouter(db) {
  const router = Router();

  // Dynamic model list - filtered by user's available platforms
  router.get('/models', async (req, res) => {
    const allModels = await fetchAllModels();
    
    // If user provides API key, filter to only platforms they have credentials for
    const apiKey = req.headers.authorization?.replace('Bearer ', '');
    if (apiKey) {
      const user = db.prepare('SELECT id FROM users WHERE api_key = ?').get(apiKey);
      if (user) {
        const userPlatforms = db.prepare(
          "SELECT DISTINCT platform FROM credentials WHERE user_id = ? AND status = 'active'"
        ).all(user.id).map(r => r.platform);
        
        if (userPlatforms.length > 0) {
          const filtered = allModels.filter(m => userPlatforms.includes(m.owned_by));
          return res.json({ object: 'list', data: filtered });
        }
      }
    }
    
    // No auth or no credentials: return all (for discovery)
    res.json({ object: 'list', data: allModels });
  });

  // Chat completions proxy
  router.post('/chat/completions', async (req, res) => {
    const apiKey = req.headers.authorization?.replace('Bearer ', '');
    if (!apiKey) return res.status(401).json({ error: { message: '缺少 API Key，请在请求头添加 Authorization: Bearer <你的Key>' } });

    const user = db.prepare('SELECT * FROM users WHERE api_key = ?').get(apiKey);
    if (!user) return res.status(401).json({ error: { message: 'API Key 无效，请检查是否正确' } });

    const model = req.body.model;
    if (!model) return res.status(400).json({ error: { message: '请求缺少 model 字段' } });

    // Ensure model cache is populated
    await fetchAllModels();

    const route = resolveBackend(model);
    if (!route) {
      return res.status(400).json({
        error: { message: `不支持的模型: ${model}，请通过 /v1/models 查看可用模型列表` }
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

    // Get user's backend key
    const backendKeyRow = db.prepare(
      'SELECT backend_key FROM backend_keys WHERE user_id = ? AND platform = ?'
    ).get(user.id, route.platform);

    if (!backendKeyRow) {
      return res.status(500).json({
        error: { message: '后端 Key 未创建，请重新添加凭证' }
      });
    }

    try {
      const backendUrl = `${route.backend}/v1/chat/completions`;
      const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${backendKeyRow.backend_key}`,
      };
      // Gemini: use admin token for auth, owner key for isolation
      if (route.platform === 'gemini') {
        headers['Authorization'] = `Bearer ${process.env.GEMINI_ADMIN_TOKEN || ''}`;
        headers['X-Owner-Key'] = backendKeyRow.backend_key;
      }

      const body = { ...req.body, model: route.model };

      db.prepare('UPDATE credentials SET last_used_at = datetime("now") WHERE id = ?').run(cred.id);

      const backendRes = await fetch(backendUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });

      if (req.body.stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        backendRes.body.pipe(res);
        backendRes.body.on('error', () => {
          db.prepare("UPDATE credentials SET status = 'error', last_error = ? WHERE id = ?")
            .run('流式传输中断', cred.id);
        });
      } else {
        const data = await backendRes.json();
        if (backendRes.status !== 200) {
          if (backendRes.status === 401 || backendRes.status === 403) {
            db.prepare("UPDATE credentials SET status = 'expired', last_error = ? WHERE id = ?")
              .run('凭证已失效', cred.id);
          }
          // Translate common backend errors to Chinese
          const msg = data?.error?.message || JSON.stringify(data);
          data.error = { message: translateError(msg, route.platform), type: data?.error?.type || 'api_error' };
        }
        res.status(backendRes.status).json(data);
      }
    } catch (err) {
      console.error(`[proxy] Error for ${model}:`, err.message);
      db.prepare("UPDATE credentials SET last_error = ? WHERE id = ?").run(err.message, cred.id);
      res.status(502).json({ error: { message: `后端连接失败: ${err.message}` } });
    }
  });

  return router;
}

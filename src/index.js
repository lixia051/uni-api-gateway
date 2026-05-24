import express from 'express';
import { initDb } from './db.js';
import { authRouter } from './routes/auth.js';
import { credentialRouter } from './routes/credentials.js';
import { proxyRouter } from './routes/proxy.js';
import { adminRouter } from './routes/admin.js';
import { geminiRouter } from './routes/gemini.js';
import { authMiddleware } from './middleware/auth.js';
import { serveFrontend } from './frontend.js';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 8800;
const JWT_SECRET = process.env.JWT_SECRET || 'uni-api-gateway-secret-key';

// Init database
const db = initDb();

app.use(express.json());

// CORS
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// Public routes
app.use('/api/auth', authRouter(db));

// Protected API routes
app.use('/api/credentials', authMiddleware(JWT_SECRET), credentialRouter(db));
app.use('/api/admin', authMiddleware(JWT_SECRET), adminRouter(db));
app.use('/api/gemini', geminiRouter(db));

// OpenAI-compatible proxy endpoint (uses Bearer token = user's API key)
app.use('/v1', proxyRouter(db));

// Frontend
serveFrontend(app, path.join(__dirname, '../public'));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[uni-api-gateway] running on :${PORT}`);
});

export { JWT_SECRET };

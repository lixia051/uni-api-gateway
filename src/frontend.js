import express from 'express';
import path from 'path';
import { existsSync } from 'fs';

export function serveFrontend(app, publicDir) {
  if (existsSync(publicDir)) {
    app.use(express.static(publicDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/v1/')) return next();
      res.sendFile(path.join(publicDir, 'index.html'));
    });
  }
}

import { handleApi, sendJson } from '../lib/apiHandler.js';

export default async function handler(req, res) {
  try {
    const urlObj = new URL(req.url, 'http://localhost');
    await handleApi(req, res, urlObj.pathname);
  } catch (err) {
    console.error('Vercel API error:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || 'Ichki server xatosi' });
    } else {
      res.end();
    }
  }
}

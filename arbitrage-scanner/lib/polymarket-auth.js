import { createHmac } from 'crypto';

export function polyAuthHeaders(method, requestPath, body = '') {
  const apiKey = process.env.POLY_API_KEY;
  const secret = process.env.POLY_SECRET;
  const passphrase = process.env.POLY_PASSPHRASE;
  if (!apiKey || !secret || !passphrase) return {};

  const timestamp = Math.floor(Date.now() / 1000).toString();
  const msgString = timestamp + method.toUpperCase() + requestPath + body;

  try {
    const signature = createHmac('sha256', secret)
      .update(msgString)
      .digest('base64');
    return {
      'POLY-API-KEY': apiKey,
      'POLY-PASSPHRASE': passphrase,
      'POLY-TIMESTAMP': timestamp,
      'POLY-SIGNATURE': signature,
    };
  } catch (err) {
    console.warn('[polymarket-auth] signing failed:', err.message);
    return {};
  }
}

export const hasPolyAuth = () => !!(
  process.env.POLY_API_KEY &&
  process.env.POLY_SECRET &&
  process.env.POLY_PASSPHRASE
);

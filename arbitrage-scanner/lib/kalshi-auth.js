import { createSign, constants } from 'crypto';
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';

let _privateKey = null;

function getPrivateKey() {
  if (_privateKey) return _privateKey;
  const keyFile = process.env.KALSHI_PRIVATE_KEY_FILE;
  if (!keyFile) return null;
  const absPath = resolve(keyFile);
  if (!existsSync(absPath)) {
    console.warn(`[kalshi-auth] key file not found: ${absPath}`);
    return null;
  }
  try {
    _privateKey = readFileSync(absPath, 'utf8');
    return _privateKey;
  } catch (err) {
    console.warn('[kalshi-auth] could not read key file:', err.message);
    return null;
  }
}

export function kalshiAuthHeaders(method, fullPath) {
  const keyId = process.env.KALSHI_ACCESS_KEY;
  const privateKey = getPrivateKey();
  if (!keyId || !privateKey) return {};

  const timestamp = Date.now().toString();
  const pathWithoutQuery = fullPath.split('?')[0];
  const msgString = timestamp + method + pathWithoutQuery;

  try {
    const sign = createSign('RSA-SHA256');
    sign.update(msgString);
    sign.end();
    const signature = sign.sign({
      key: privateKey,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    });
    return {
      'KALSHI-ACCESS-KEY': keyId,
      'KALSHI-ACCESS-TIMESTAMP': timestamp,
      'KALSHI-ACCESS-SIGNATURE': signature.toString('base64'),
    };
  } catch (err) {
    console.warn('[kalshi-auth] signing failed:', err.message);
    return {};
  }
}

export const hasKalshiAuth = () => !!(process.env.KALSHI_ACCESS_KEY && getPrivateKey());

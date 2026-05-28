export function roundUpToCent(amount) {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.ceil(amount * 100 - 1e-9) / 100;
}

export function kalshiTakerFee(price, contracts = 1) {
  if (!Number.isFinite(price) || !Number.isFinite(contracts) || contracts <= 0) return 0;
  return roundUpToCent(0.07 * contracts * price * (1 - price));
}

export function polymarketFeeRate(category = 'other') {
  const c = String(category || '').toLowerCase();
  if (/geo|war|iran|israel|russia|ukraine|china|military|conflict/.test(c)) return 0;
  if (/crypto/.test(c)) return 0.07;
  if (/sport/.test(c)) return 0.03;
  if (/finance|politic|mention|tech/.test(c)) return 0.04;
  return 0.05;
}

export function polymarketTakerFee(price, contracts = 1, category = 'other') {
  if (!Number.isFinite(price) || !Number.isFinite(contracts) || contracts <= 0) return 0;
  return roundUpToCent(polymarketFeeRate(category) * contracts * price * (1 - price));
}

import { incrementSearchQuota, searchQuota } from '../db.js';

let lastQueryAt = 0;

export async function search(db, query, opts = {}) {
  const key = process.env.BRAVE_SEARCH_API_KEY;
  if (!key) throw new Error('BRAVE_SEARCH_API_KEY is required for SEARCH_BACKEND=brave');
  const quota = searchQuota(db);
  if (quota.queries >= 1800) {
    console.warn('[discovery] Brave quota >= 1800 this month; skipping discovery until next month');
    return [];
  }
  const wait = Math.max(0, 2000 - (Date.now() - lastQueryAt));
  if (wait) await new Promise(resolve => setTimeout(resolve, wait));
  lastQueryAt = Date.now();
  incrementSearchQuota(db);
  const url = new URL('https://api.search.brave.com/res/v1/web/search');
  url.searchParams.set('q', query);
  url.searchParams.set('count', String(opts.count || 20));
  url.searchParams.set('country', opts.country || 'US');
  url.searchParams.set('safesearch', opts.safesearch || 'moderate');
  const res = await fetch(url, { headers: { 'X-Subscription-Token': key, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Brave search HTTP ${res.status}`);
  const data = await res.json();
  return (data.web?.results || []).map(r => ({
    url: r.url,
    title: r.title,
    snippet: r.description,
    displayed_url: r.profile?.long_name || r.url,
  }));
}

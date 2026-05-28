import { search as braveSearch } from './brave.js';

export function getSearchBackend(db) {
  const backend = (process.env.SEARCH_BACKEND || 'none').toLowerCase();
  if (backend === 'none') {
    return { name: 'none', enabled: false, async search() { return []; } };
  }
  if (backend === 'brave') {
    if (!process.env.BRAVE_SEARCH_API_KEY) {
      console.warn('[discovery] SEARCH_BACKEND=brave but BRAVE_SEARCH_API_KEY is missing; discovery disabled');
      return { name: 'brave', enabled: false, async search() { return []; } };
    }
    return { name: 'brave', enabled: true, search: (q, opts) => braveSearch(db, q, opts) };
  }
  return { name: backend, enabled: false, async search() { throw new Error(`SEARCH_BACKEND=${backend} is not implemented`); } };
}

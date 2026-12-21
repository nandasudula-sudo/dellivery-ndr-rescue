const host = 'https://d2fx6o52qv8n2b.cloudfront.net';
const clients = new Map();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const routes = {
  feed: '/v1/ndr', pincode: '/v1/pincodes/{pincode}',
  reattempt: '/v1/shipments/{awb}/reattempt', address_update: '/v1/shipments/{awb}/address',
  rto: '/v1/shipments/{awb}/rto', prepaid: '/v1/shipments/{awb}/payment-mode',
  opt_out: '/v1/shipments/{awb}/opt-out'
};

export class TmsError extends Error {
  constructor(status) {
    super('TMS request failed');
    this.status = status;
  }
}

export class TmsClient {
  constructor(key, { base = process.env.TMS_BASE_URL || host, interval = 2050,
    backoff = 300, paths = JSON.parse(process.env.TMS_PATHS_JSON || '{}'),
    methods = JSON.parse(process.env.TMS_METHODS_JSON || '{}') } = {}) {
    this.key = key;
    this.base = base;
    this.interval = interval;
    this.backoff = backoff;
    this.paths = { ...routes, ...paths };
    this.methods = methods;
    const bucket = JSON.stringify([base, key]);
    if (!clients.has(bucket)) clients.set(bucket, { next: 0, queue: Promise.resolve() });
    this.bucket = clients.get(bucket);
  }

  takeTurn() {
    const next = this.bucket.queue.then(async () => {
      await delay(Math.max(0, this.bucket.next - Date.now()));
      this.bucket.next = Date.now() + this.interval;
    });
    this.bucket.queue = next;
    return next;
  }

  async request(route, params = {}, { query, body, writeKey } = {}) {
    const path = this.paths[route].replace(/\{(\w+)\}/g, (_, name) => encodeURIComponent(params[name]));
    const url = new URL(path, this.base);
    if (url.origin !== new URL(this.base).origin) throw new Error('Invalid TMS route');
    for (const [name, value] of Object.entries(query || {})) url.searchParams.set(name, value);
    for (let attempt = 0; attempt < 4; attempt++) {
      await this.takeTurn();
      let response;
      try {
        const headers = { Authorization: 'Bearer ' + this.key, Accept: 'application/json' };
        if (writeKey) {
          headers['Idempotency-Key'] = writeKey;
          headers['Content-Type'] = 'application/json';
        }
        response = await fetch(url, {
          method: writeKey ? (this.methods[route] || 'POST') : 'GET', headers,
          body: writeKey ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(6000), redirect: 'error'
        });
        if (response.ok) {
          if (response.status === 204) return {};
          const raw = await response.text();
          return raw ? JSON.parse(raw) : {};
        }
        await response.body?.cancel();
      } catch {
        response = undefined;
      }
      const status = response?.status || 503;
      if (attempt === 3 || (status < 500 && ![408, 429].includes(status))) throw new TmsError(status);
      const header = response?.headers.get('Retry-After');
      const retryAfter = header && (/^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now());
      const wait = Math.max(retryAfter || 0, this.backoff * (2 ** attempt) * (1 + Math.random() / 4));
      // Defer long throttles to the next polling or write retry, including all callers on this key.
      if (status === 429) this.bucket.next = Math.max(this.bucket.next, Date.now() + wait);
      if (wait > 15000) throw new TmsError(status);
      await delay(wait);
    }
  }

  async *events(awb, status = 'open') {
    let page = 1;
    let cursor;
    const seen = new Set();
    do {
      const query = { status, per_page: 50, ...(cursor ? { cursor } : { page }) };
      if (awb) query.awb = awb;
      const payload = await this.request('feed', {}, { query });
      const collection = payload.data ?? payload;
      const rows = Array.isArray(collection) ? collection : collection.events ?? collection.items ?? collection.ndrs ?? collection.results;
      if (!Array.isArray(rows)) throw new TmsError(502);
      yield rows;
      const paging = payload.pagination ?? collection.pagination ?? payload;
      const next = paging.next_cursor ?? paging.nextCursor;
      if (next && seen.has(next)) throw new TmsError(502);
      if (next) seen.add(next);
      cursor = next;
      if (Number(paging.next_page) > page) {
        page = Number(paging.next_page);
        continue;
      }
      if (!cursor && !(paging.has_more ?? paging.hasMore ?? (page < (paging.total_pages ?? 0)))) break;
      page++;
    } while (page <= 500);
  }

  async shipment(awb) {
    for (const status of ['open', 'closed']) {
      let latest;
      for await (const rows of this.events(awb, status)) {
        for (const row of rows) {
          if (row.awb === awb && (!latest || (row.attempted_at || '') > (latest.attempted_at || ''))) latest = row;
        }
      }
      if (latest) return latest;
    }
    throw new TmsError(404);
  }

  async serviceable(pincode) {
    try {
      const response = await this.request('pincode', { pincode });
      const fields = response.data ?? response;
      const result = fields.serviceable ?? fields.is_serviceable;
      if (typeof result !== 'boolean') throw new TmsError(502);
      return result;
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  write({ awb, city }, { action, fields, key }) {
    const body = {
      reattempt: () => ({ ...fields, note: 'Customer confirmed a new delivery slot in chat' }),
      address_update: () => ({ ...fields, city }),
      prepaid: () => ({ mode: 'prepaid' }),
      rto: () => ({ reason: 'Customer confirmed refusal in chat' }),
      opt_out: () => ({})
    }[action]();
    return this.request(action, { awb }, { body, writeKey: key });
  }
}

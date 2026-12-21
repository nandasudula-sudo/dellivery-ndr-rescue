import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Store } from './store.js';
import { Rescue, digest, terminal } from './rescue.js';
import { TmsClient, TmsError } from './tms.js';
import { DemoTms, demoShipments } from './demo.js';

const assets = {
  '/': ['index.html', 'text/html'], '/chat': ['chat.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'], '/chat.js': ['chat.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css']
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function json(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'Send application/json');
  }
  let raw = '';
  for await (const part of req.setEncoding('utf8')) {
    raw += part;
    if (raw.length > 16384) {
      req.resume();
      throw new HttpError(413, 'Request too large');
    }
  }
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, 'Invalid JSON object');
  }
}

function nonempty(value, max = 2000) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function authorize(req, token) {
  if (!token) return;
  const actual = Buffer.from(req.headers.authorization || '');
  const expected = Buffer.from('Bearer ' + token);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new HttpError(401, 'Enter your ops access token');
  }
}

function publicCase(c, detailed) {
  const { id, shipment, status, language, created, contactedAt, repliedAt, resolvedAt, outcome } = c;
  return {
    id, shipment, status, language, created, contactedAt, repliedAt, resolvedAt, outcome,
    updated: c.timeline.at(-1)?.at || created,
    ...(detailed ? { messages: c.messages, timeline: c.timeline, outcomeFields: c.outcomeFields } : {})
  };
}

function metrics(list, cost) {
  const contacted = list.filter(c => c.contactedAt);
  const resolved = contacted.filter(c => c.resolvedAt);
  const rescued = resolved.filter(c => c.outcome === 'reattempt' || c.outcome === 'address_update');
  const times = resolved.map(c => (c.resolvedAt - c.created) / 60000).sort((a, b) => a - b);
  const middle = Math.floor(times.length / 2);
  const medianMinutes = !times.length ? null : times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
  return {
    contacted: contacted.length, resolved: resolved.length, rescued: rescued.length,
    rescueRate: contacted.length ? rescued.length * 100 / contacted.length : null,
    medianMinutes, costPerRescue: rescued.length ? contacted.length * cost / rescued.length : null
  };
}

export async function createApp({
  store = new Store(process.env.DB_PATH || 'data/rescue.sqlite'),
  demo = process.env.DEMO_MODE === 'true' || (!process.env.TMS_API_KEY && process.env.DEMO_MODE !== 'false'),
  evalEnabled = process.env.ENABLE_EVAL_HOOKS === 'true',
  apiKey = process.env.TMS_API_KEY, opsToken = process.env.OPS_TOKEN,
  makeClient = key => new TmsClient(key), background = true, rescueOptions = {}
} = {}) {
  if (!demo && !opsToken) throw new Error('Set OPS_TOKEN outside demo mode');
  const config = process.env.BRAND_CONFIG_PATH ? JSON.parse(await readFile(process.env.BRAND_CONFIG_PATH, 'utf8')) : {};
  const rescue = new Rescue(store, {
    reminderMs: Number(process.env.REMINDER_MINUTES || 60) * 60000,
    handoffMs: Number(process.env.HANDOFF_MINUTES || 60) * 60000, brands: config, ...rescueOptions
  });
  const live = apiKey && !demo ? makeClient(apiKey) : null;
  const tenant = live && digest(apiKey);
  if (live) rescue.clients.set(tenant, live);
  if (demo) {
    const fake = new DemoTms();
    for (const event of demoShipments) await rescue.start(event, fake, 'demo', 'ops');
  }

  let pollState = { state: live ? 'pending' : demo ? 'demo' : 'unconfigured', lastSyncedAt: null };
  let polling;
  async function poll() {
    if (!live || polling) return polling;
    polling = (async () => {
      try {
        for await (const events of live.events()) {
          for (const event of events) {
            if (event.awb && (!event.status || /^(open|active|pending|new|failed)$/i.test(event.status))) {
              await rescue.start(event, live, tenant, 'ops');
            }
          }
        }
        pollState = { state: 'connected', lastSyncedAt: Date.now() };
      } catch {
        pollState = { ...pollState, state: 'retrying' };
      }
    })();
    try { await polling; } finally { polling = undefined; }
  }

  let ticking = false;
  const timers = [];
  if (background) {
    if (live) {
      void poll();
      timers.push(setInterval(poll, Number(process.env.POLL_SECONDS || 120) * 1000));
    }
    timers.push(setInterval(async () => {
      if (ticking) return;
      ticking = true;
      try { await rescue.tick(); }
      catch { console.error('Reminder or writeback worker failed'); }
      finally { ticking = false; }
    }, 15000));
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    try {
      const url = new URL(req.url, 'http://localhost');
      const { pathname } = url;
      const method = req.method;
      if (method === 'GET' && assets[pathname]) {
        const [file, type] = assets[pathname];
        const content = await readFile(new URL('../public/' + file, import.meta.url));
        res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
        return res.end(content);
      }
      if (method === 'GET' && pathname === '/api/health') return send(res, 200, { ok: true });

      if (evalEnabled && method === 'POST' && pathname === '/api/eval/conversations') {
        const { awb, tms_api_key } = await json(req);
        if (!nonempty(awb, 128) || !nonempty(tms_api_key, 512)) throw new HttpError(400, 'AWB and TMS API key required');
        const client = makeClient(tms_api_key);
        const raw = await client.shipment(awb.trim());
        const c = await rescue.start(raw, client, digest(tms_api_key), 'eval');
        const messages = store.optedOut(c.contact) ? []
          : c.messages.filter(m => m.role === 'agent').slice(0, 1).map(({ text }) => ({ text }));
        return send(res, 200, { conversation_id: c.id, messages });
      }
      const evalMessage = /^\/api\/eval\/conversations\/([\w-]+)\/messages$/.exec(pathname);
      if (evalEnabled && method === 'POST' && evalMessage) {
        const [, id] = evalMessage;
        if (store.get(id)?.mode !== 'eval') throw new HttpError(404, 'Conversation not found');
        const { text } = await json(req);
        if (!nonempty(text)) throw new HttpError(400, 'Message text required');
        return send(res, 200, { messages: await rescue.inbound(id, text.trim()) });
      }

      if (pathname.startsWith('/api/ops/')) {
        authorize(req, opsToken);
        if (method === 'GET' && pathname === '/api/ops/cases') {
          const list = store.list().filter(c => c.mode === 'ops');
          return send(res, 200, {
            cases: list.map(c => publicCase(c)),
            metrics: metrics(list, Number(process.env.COST_PER_CONTACT_INR || 0)),
            tms: pollState
          });
        }
        const match = /^\/api\/ops\/cases\/([\w-]+)(?:\/(takeover|release|reply))?$/.exec(pathname);
        if (match) {
          const [, id, action] = match;
          const c = store.get(id);
          if (c?.mode !== 'ops') throw new HttpError(404, 'Conversation not found');
          if (method === 'GET' && !action) return send(res, 200, publicCase(c, true));
          if (method === 'POST' && action) {
            const text = action === 'reply' ? (await json(req)).text : '';
            if (action === 'reply' && !nonempty(text)) throw new HttpError(400, 'Message text required');
            const result = await rescue.operate(id, action, text.trim());
            if (!result) throw new HttpError(409, 'That action is unavailable for this conversation');
            return send(res, 200, publicCase(result, true));
          }
        }
      }

      const chat = /^\/api\/chat\/([\w-]+)(\/messages)?$/.exec(pathname);
      if (chat) {
        const [, id, isMessage] = chat;
        const c = store.get(id);
        if (c?.mode !== 'ops') throw new HttpError(404, 'Conversation not found');
        if (method === 'GET' && !isMessage) {
          const closed = terminal.has(c.status) || store.optedOut(c.contact);
          return send(res, 200, { brand: c.shipment.brand, messages: c.messages, closed });
        }
        if (method === 'POST' && isMessage) {
          const { text } = await json(req);
          if (!nonempty(text)) throw new HttpError(400, 'Message text required');
          return send(res, 200, { messages: await rescue.inbound(id, text.trim()) });
        }
      }
      send(res, 404, { error: 'Page not found' });
    } catch (error) {
      if (error instanceof HttpError) return send(res, error.status, { error: error.message });
      if (error instanceof TmsError) {
        const status = [401, 403, 404, 429].includes(error.status) ? error.status : 502;
        return send(res, status, { error: status === 404 ? 'Shipment not found in TMS' : 'TMS request failed' });
      }
      console.error('Application request failed');
      return send(res, 500, { error: 'Request failed' });
    }
  });
  server.on('close', () => timers.forEach(clearInterval));
  return { server, store, rescue, poll };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server } = await createApp();
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || (process.env.DEMO_MODE === 'false' || process.env.TMS_API_KEY ? '0.0.0.0' : '127.0.0.1');
  server.listen(port, host, () => console.log(`Dellivery NDR Rescue is listening at http://${host}:${port}`));
}

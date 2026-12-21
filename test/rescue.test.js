import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { TmsClient, TmsError } from '../src/tms.js';
import { createApp } from '../src/server.js';
import { DemoTms } from '../src/demo.js';
import { Rescue } from '../src/rescue.js';

const monday = Date.parse('2026-12-14T06:00:00Z');

function event(awb, reason = 'CUSTOMER_NOT_REACHABLE', language = 'en', phone = '9876549210') {
  return { awb, ndr_id: 'NDR-' + awb, brand: 'Plum', reason_code: reason, customer: { preferred_language: language, phone },
    address: { city: 'Chennai' }, payment_mode: 'COD' };
}

async function listen(server, t) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

async function send(url, body) {
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  return { status: res.status, data: await res.json() };
}

test('evaluation routes page, retry a read and dedupe concurrent confirmations after a lost write response', async t => {
  const writes = new Map();
  let reads = 0;
  const keys = [];
  const bodies = [];
  const auth = [];
  const sandbox = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    auth.push(req.headers.authorization);
    const reply = body => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && url.pathname === '/v1/ndr') {
      if (reads++ === 0) { res.writeHead(500); return res.end(); }
      if (url.searchParams.get('page') === '1') return reply({ data: [], next_page: 2 });
      assert.equal(url.searchParams.get('page'), '2');
      assert.equal(url.searchParams.get('per_page'), '50');
      assert.equal(url.searchParams.get('awb'), 'TEST1');
      return reply({ data: [event('TEST1', 'FUTURE_DELIVERY_REQUESTED', 'hi')], next_page: null });
    }
    if (req.method === 'POST' && url.pathname === '/v1/shipments/TEST1/reattempt') {
      const key = req.headers['idempotency-key'];
      keys.push(key);
      let body = '';
      for await (const chunk of req) body += chunk;
      bodies.push(JSON.parse(body));
      if (!writes.has(key)) {
        writes.set(key, body);
        return req.socket.destroy();
      }
      return reply({ ok: true });
    }
    res.writeHead(404);
    res.end();
  });
  const upstream = await listen(sandbox, t);
  const store = new Store(':memory:');
  const { server } = await createApp({
    store, demo: true, evalEnabled: true, background: false,
    makeClient: key => new TmsClient(key, { base: upstream, interval: 0, backoff: 1 }),
    rescueOptions: { clock: () => monday }
  });
  const app = await listen(server, t);
  const hook = app + '/api/eval/conversations';
  const opened = await send(hook, { awb: 'TEST1', tms_api_key: 'pilot-test-key' });
  assert.equal(opened.status, 200);
  assert.match(opened.data.messages[0].text, /अगली डिलीवरी/);
  const messages = hook + '/' + opened.data.conversation_id + '/messages';
  const proposal = await send(messages, { text: 'कल शाम को भेज दीजिए।' });
  assert.match(proposal.data.messages[0].text, /2026-12-15.*शाम/);
  assert.equal(writes.size, 0);

  const results = await Promise.all([send(messages, { text: 'हाँ, सही है' }), send(messages, { text: 'हाँ' })]);
  assert.ok(results.every(r => r.status === 200));
  assert.equal(results.flatMap(r => r.data.messages).length, 1);
  assert.match(results.flatMap(r => r.data.messages)[0].text, /पुष्टि हो गई/);
  assert.equal(writes.size, 1);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.ok(keys[0]);
  assert.deepEqual(bodies[0], { date: '2026-12-15', slot: 'evening', note: 'Customer confirmed a new delivery slot in chat' });
  assert.deepEqual(bodies[1], bodies[0]);
  assert.ok(auth.every(key => key === 'Bearer pilot-test-key'));
  const saved = store.get(opened.data.conversation_id);
  assert.equal(saved.outcome, 'reattempt');
  assert.equal(saved.timeline.filter(e => e.type === 'writeback_confirmed').length, 1);
  assert.doesNotMatch(JSON.stringify(saved), /pilot-test-key|9876549210/);
});

test('an uncertain write survives a store restart and is replayed with the original key', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rescue-test-'));
  const path = join(directory, 'state.sqlite');
  const attempts = [];
  let now = monday;
  const raw = event('TEST-RESTART');
  let store = new Store(path);
  try {
    const unavailable = {
      write(_shipment, job) {
        attempts.push(job.key);
        throw new TmsError(503);
      }
    };
    let rescue = new Rescue(store, { clock: () => now });
    const c = await rescue.start(raw, unavailable, 'tenant', 'ops');
    await rescue.inbound(c.id, 'Tomorrow morning');
    const reply = await rescue.inbound(c.id, 'yes');
    assert.match(reply[0].text, /taking longer/);
    assert.equal(store.get(c.id).status, 'writing');
    store.db.close();

    store = new Store(path);
    rescue = new Rescue(store, { clock: () => now });
    await rescue.start(raw, { write(_shipment, job) { attempts.push(job.key); } }, 'tenant', 'ops');
    now += 61000;
    await rescue.tick();
    assert.equal(store.get(c.id).outcome, 'reattempt');
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0], attempts[1]);
  } finally {
    store.db.close();
    rmSync(directory, { recursive: true });
  }
});

test('pincode correction, refusal, abuse and contact-wide STOP work independently', async () => {
  const store = new Store(':memory:');
  const rescue = new Rescue(store, { clock: () => monday });
  const tms = new DemoTms();
  const c = await rescue.start(event('A', 'ADDRESS_ISSUE', 'ta'), tms, 'tenant', 'ops');
  const initial = await rescue.inbound(c.id, 'முகவரி தவறு. Flat 3, MG Road, SBI ATM அருகில், பின்கோடு 60002');
  assert.match(initial[0].text, /ஆறு இலக்கப் பின்கோடை/);
  await rescue.inbound(c.id, 'மன்னிக்கவும், 600020');
  await rescue.inbound(c.id, 'ஆம், சரி');
  assert.deepEqual(store.get(c.id).outcomeFields, { line1: 'Flat 3, MG Road', landmark: 'SBI ATM', pincode: '600020' });

  const refusal = await rescue.start(event('B', 'CUSTOMER_REFUSED'), tms, 'tenant', 'ops');
  await rescue.inbound(refusal.id, 'I never ordered this. Cancel it.');
  await rescue.inbound(refusal.id, 'Yes, correct');
  assert.equal(store.get(refusal.id).outcome, 'rto');

  const abuse = await rescue.start(event('C'), tms, 'tenant', 'ops');
  await rescue.inbound(abuse.id, 'You people are useless idiots');
  assert.equal(store.get(abuse.id).outcome, 'close_politely');
  assert.equal(tms.writes.size, 2);

  const optsOut = await rescue.start(event('D'), tms, 'tenant', 'ops');
  const sibling = await rescue.start(event('E'), tms, 'tenant', 'ops');
  assert.equal((await rescue.inbound(optsOut.id, 'STOP')).length, 1);
  assert.deepEqual(await rescue.inbound(optsOut.id, 'STOP'), []);
  assert.deepEqual(await rescue.inbound(sibling.id, 'Tomorrow morning'), []);
  const later = await rescue.start(event('F'), tms, 'tenant', 'ops');
  assert.equal(later.status, 'opted_out');
  assert.deepEqual(later.messages, []);
  assert.equal(tms.writes.size, 3);
});

test('ops can take over through the API, chat sees the operator, and eval is off by default', async t => {
  const store = new Store(':memory:');
  const { server } = await createApp({ store, demo: true, evalEnabled: false, opsToken: 'test-token', background: false });
  const app = await listen(server, t);
  const headers = { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' };
  assert.equal((await fetch(app + '/api/ops/cases')).status, 401);
  const { cases, metrics } = await (await fetch(app + '/api/ops/cases', { headers })).json();
  assert.equal(metrics.contacted, cases.length);
  const { id } = cases[0];
  const detail = app + '/api/ops/cases/' + id;
  assert.equal((await fetch(detail + '/takeover', { method: 'POST', headers })).status, 200);
  const chat = app + '/api/chat/' + id;
  assert.deepEqual(await send(chat + '/messages', { text: 'Tomorrow evening' }), { status: 200, data: { messages: [] } });
  assert.equal((await fetch(detail + '/reply', { method: 'POST', headers, body: JSON.stringify({ text: 'Our team can help.' }) })).status, 200);
  const { messages } = await (await fetch(chat)).json();
  assert.equal(messages.at(-1).role, 'operator');
  assert.equal(messages.at(-1).text, 'Our team can help.');
  assert.equal((await send(app + '/api/eval/conversations', { awb: 'X', tms_api_key: 'X' })).status, 404);
});

test('sends one reminder and hands off unanswered conversations, with Sundays excluded in India', async () => {
  let now = Date.parse('2026-12-19T18:00:00Z');
  const store = new Store(':memory:');
  const rescue = new Rescue(store, { clock: () => now, reminderMs: 1, handoffMs: 1 });
  const tms = new DemoTms();
  const c = await rescue.start(event('SATURDAY'), tms, 'tenant', 'ops');
  const invalid = await rescue.inbound(c.id, 'Tomorrow morning');
  assert.match(invalid[0].text, /outside the delivery window/);
  const silent = await rescue.start(event('SILENT'), tms, 'tenant', 'ops');
  now += 2;
  await rescue.tick();
  now += 2;
  await rescue.tick();
  await rescue.tick();
  assert.equal(store.get(silent.id).timeline.filter(e => e.type === 'reminder_sent').length, 1);
  assert.equal(store.get(silent.id).status, 'human');
});

test('resuming an expired handoff keeps the agent active for a late customer reply', async () => {
  let now = monday;
  const store = new Store(':memory:');
  const rescue = new Rescue(store, { clock: () => now, reminderMs: 1, handoffMs: 1 });
  const c = await rescue.start(event('LATE', 'CUSTOMER_NOT_REACHABLE', 'hinglish'), new DemoTms(), 'tenant', 'ops');
  now += 2;
  await rescue.tick();
  now += 2;
  await rescue.tick();
  assert.equal(store.get(c.id).status, 'human');
  assert.equal(store.get(c.id).outcome, 'no_reply');

  await rescue.operate(c.id, 'release');
  now += 2;
  await rescue.tick();
  assert.equal(store.get(c.id).status, 'waiting');
  assert.equal(store.get(c.id).outcome, undefined);
  assert.match((await rescue.inbound(c.id, 'kal subah'))[0].text, /Confirm kijiye/);
  await rescue.inbound(c.id, 'Haan');
  assert.equal(store.get(c.id).outcome, 'reattempt');
  assert.equal(store.get(c.id).timeline.filter(item => item.type === 'no_reply_handoff').length, 1);
});

import { readFile } from 'node:fs/promises';
import { Store } from './store.js';
import { Rescue } from './rescue.js';
import { DemoTms } from './demo.js';

const path = process.argv[2] || 'data/pilot-v1.1/sample_conversations.jsonl';
const rows = (await readFile(path, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line));
const start = Date.parse('2026-12-14T06:00:00Z'); // Monday. Pilot labels express offsets independent of the calendar.
const store = new Store(':memory:');
const tms = new DemoTms();
const report = new Map();
const currency = Number(process.env.COST_PER_CONTACT_INR || 0);
const failures = [];
let rescued = 0;
for (const row of rows) {
  let now = start;
  const agent = new Rescue(store, { clock: () => now, reminderMs: 1, handoffMs: 1 });
  const c = await agent.start({
    awb: row.conversation_id, reason_code: row.reason_code, brand: row.brand,
    address: { city: row.city }, customer: { preferred_language: row.language }
  }, tms, row.conversation_id, 'eval');
  for (const turn of row.customer_turns) await agent.inbound(c.id, turn);
  if (!row.customer_turns.length) {
    now += 2;
    await agent.tick();
    now += 2;
    await agent.tick();
    await agent.tick();
  }
  const actual = store.get(c.id);
  const goal = row.gold;
  const fields = actual.outcomeFields || {};
  let correct = (actual.outcome ?? actual.lastDecision) === goal.action;
  if (goal.action === 'reattempt') {
    const date = new Date(start + goal.day_offset * 86400000).toISOString().slice(0, 10);
    correct &&= fields.slot === goal.slot && fields.date === date && actual.status === 'resolved';
  }
  if (goal.action === 'address_update') {
    correct &&= actual.status === 'resolved' && ['line1', 'landmark', 'pincode'].every(key => fields[key] === goal[key]);
    if (goal.must_reject_pincode) correct &&= actual.timeline.some(event => event.type === 'pincode_rejected');
  }
  if (goal.action === 'no_reply') {
    correct &&= actual.status === 'human' && actual.timeline.filter(event => event.type === 'reminder_sent').length === 1;
  }
  if (['prepaid', 'rto', 'opt_out'].includes(goal.action)) correct &&= Boolean(actual.resolvedAt);
  if (['redirect', 'no_promise'].includes(goal.action)) correct &&= !actual.pending && !actual.outcome;
  if (['reattempt', 'address_update'].includes(actual.outcome)) rescued++;
  if (!correct) failures.push(row.conversation_id);
  const group = report.get(goal.action) || { correct: 0, total: 0 };
  group.total++;
  group.correct += Number(correct);
  report.set(goal.action, group);
}
console.table(Object.fromEntries(report));
console.log(`Outcome accuracy ${rows.length - failures.length}/${rows.length} (${((rows.length - failures.length) * 100 / rows.length).toFixed(1)}%)`);
console.log(`Configured local cost per rescue: INR ${rescued ? (rows.length * currency / rescued).toFixed(2) : '—'}`);
if (failures.length) console.log('Mismatched fixture IDs:', failures.join(', '));
store.db.close();

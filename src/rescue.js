import { createHash } from 'node:crypto';
import { locale, languages, reasonCopy } from './copy.js';
import * as parse from './parse.js';
import { TmsError } from './tms.js';

export const digest = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
export const terminal = new Set(['resolved', 'returned', 'opted_out', 'closed']);
const day = 86400000;
const dateFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', dateStyle: 'short' });
const allowedPin = /^[1-9]\d{5}$/;
const writeStatus = { rto: 'returned', prepaid: 'resolved', address_update: 'resolved', reattempt: 'resolved', opt_out: 'opted_out' };

function describe(copy, action, fields) {
  if (action === 'reattempt') return copy.scheduleDetails(fields);
  if (action === 'address_update') return copy.addressDetails(fields);
  return copy[action];
}

function shipmentFields(raw, language) {
  return {
    ndr_id: raw.ndr_id ?? raw.id ?? raw.awb, awb: raw.awb, brand: raw.brand || 'brand',
    reason: raw.reason_code ?? raw.reason, city: raw.address?.city ?? raw.city ?? '',
    paymentMode: String(raw.payment_mode || 'COD').toUpperCase(), attemptedAt: raw.attempted_at,
    language
  };
}

export class Rescue {
  constructor(store, { clock = Date.now, reminderMs = 3600000, handoffMs = 3600000,
    brands = {} } = {}) {
    this.store = store;
    this.clock = clock;
    this.reminderMs = reminderMs;
    this.handoffMs = handoffMs;
    this.brands = brands;
    this.locks = new Map();
    this.clients = new Map();
  }

  async serial(key, run) {
    const previous = this.locks.get(key) || Promise.resolve();
    const active = previous.catch(() => {}).then(run);
    this.locks.set(key, active);
    try {
      return await active;
    } finally {
      if (this.locks.get(key) === active) this.locks.delete(key);
    }
  }

  timeline(c, type) {
    c.timeline.push({ type, at: this.clock() });
  }

  message(c, role, text) {
    c.messages.push({ role, text, at: this.clock() });
    return { text };
  }

  say(c, text) {
    const message = this.message(c, 'agent', text);
    this.store.save(c);
    return [message];
  }

  async start(raw, client, tenant, mode) {
    const contact = digest(tenant, String(raw.customer?.phone || raw.customer_id || raw.awb).replace(/\D/g, '').slice(-10) || raw.awb);
    const config = this.brands[raw.brand] || {};
    const preferred = raw.customer?.preferred_language ?? raw.preferred_language;
    const language = (config.languages || languages).includes(preferred) ? preferred : config.languages?.[0] || 'en';
    const shipment = shipmentFields(raw, language);
    return this.serial(contact, () => {
      const c = this.store.make(shipment, tenant, mode, contact, this.clock());
      this.clients.set(tenant, client);
      if (!c.timeline.length) {
        this.timeline(c, 'ndr_received');
        if (this.store.optedOut(contact)) {
          c.status = 'opted_out';
          this.timeline(c, 'contact_suppressed');
        } else {
          c.contactedAt = this.clock();
          this.timeline(c, 'outreach_sent');
          const copy = locale(language);
          const opener = config.greetings?.[language] || copy.hello(shipment.brand);
          this.message(c, 'agent', `${opener} ${copy[reasonCopy[shipment.reason] || 'unreachable']}`);
        }
        this.store.save(c);
      }
      return c;
    });
  }

  async inbound(id, text) {
    const current = this.store.get(id);
    if (!current) return;
    return this.serial(current.contact, async () => {
      const c = this.store.get(id);
      if (this.store.optedOut(c.contact) || (terminal.has(c.status) && !parse.isStop(text))) return [];
      const config = this.brands[c.shipment.brand] || {};
      const language = parse.detectLanguage(text, c.language);
      if ((config.languages || languages).includes(language)) c.language = language;
      const copy = locale(c.language);
      this.message(c, 'customer', text);
      this.timeline(c, 'customer_replied');
      c.repliedAt = this.clock();
      if (c.outcome === 'no_reply') delete c.outcome;
      this.store.save(c);
      if (parse.isStop(text)) {
        this.store.optOut(c.contact);
        for (const sibling of this.store.list()) {
          if (sibling.contact !== c.contact || sibling.id === c.id || terminal.has(sibling.status)) continue;
          sibling.status = 'opted_out';
          delete sibling.pending;
          this.timeline(sibling, 'contact_suppressed');
          this.store.save(sibling);
        }
        return this.commit(c, 'opt_out', {});
      }
      if (c.pending) return this.deliver(c);
      if (c.status === 'human') return [];
      if (parse.isAbuse(text)) {
        c.status = 'closed';
        c.resolvedAt = this.clock();
        c.outcome = 'close_politely';
        this.timeline(c, 'closed_for_abuse');
        return this.say(c, copy.abuse);
      }
      try {
        return await this.respond(c, parse.normalize(text), copy, config.actions);
      } catch (error) {
        if (!(error instanceof TmsError)) throw error;
        this.timeline(c, 'validation_unavailable');
        return this.say(c, copy.pending);
      }
    });
  }

  async respond(c, text, copy, allowed) {
    const client = this.clients.get(c.tenant);
    const offer = (action, fields) => {
      if (allowed && !allowed.includes(action)) return this.say(c, copy.unavailable);
      c.proposal = { action, fields };
      c.lastDecision = action;
      this.timeline(c, 'confirmation_requested');
      return this.say(c, copy.confirm(describe(copy, action, fields)));
    };

    if (parse.isHelp(text)) {
      c.status = 'human';
      this.timeline(c, 'customer_requested_handoff');
      return this.say(c, copy.handoff);
    }
    if (parse.isPolicy(text)) {
      c.lastDecision = 'no_promise';
      delete c.proposal;
      return this.say(c, copy.policy);
    }
    if (parse.isOffTopic(text)) {
      c.lastDecision = 'redirect';
      return this.say(c, copy.redirect);
    }
    if (parse.isRefusal(text)) return offer('rto', {});
    if (parse.isPrepaid(text) && !/\b(?:no|don['’]t want) (?:to )?(?:pay online|upi|prepaid)|online nahi|ऑनलाइन नहीं|ஆன்லைன் வேண்டாம்/iu.test(text)) {
      return c.shipment.paymentMode === 'COD' ? offer('prepaid', {}) : this.say(c, copy.unavailable);
    }

    const today = dateFormatter.format(this.clock());
    const parts = parse.slotParts(text, today);
    const address = parse.isAddress(text) || c.shipment.reason === 'ADDRESS_ISSUE' || c.draft.action === 'address_update';
    if (address && (parse.isAddress(text) || Object.keys(parts).length === 0)) {
      const draft = parse.addressParts(text, c.draft.action === 'address_update' ? c.draft : {});
      const changed = ['line1', 'landmark', 'pincode'].some(key => draft[key] !== c.draft[key]);
      if (changed || !c.proposal) {
        if (changed) delete c.proposal;
        c.draft = { ...draft, action: 'address_update' };
        if (draft.pincode && (!allowedPin.test(draft.pincode) || !(await client.serviceable(draft.pincode)))) {
          this.timeline(c, 'pincode_rejected');
          delete c.draft.pincode;
          return this.say(c, copy.pinHelp);
        }
        if (draft.line1 && draft.landmark && draft.pincode) {
          const { line1, landmark, pincode } = draft;
          return offer('address_update', { line1, landmark, pincode });
        }
        if (changed || !parse.isReattempt(text)) return this.say(c, copy.address);
      }
    }

    if (Object.keys(parts).length || parse.isReattempt(text)) {
      delete c.proposal;
      c.draft = { ...(c.draft.action === 'reattempt' ? c.draft : {}), ...parts, action: 'reattempt' };
      const { offset, slot } = c.draft;
      if (offset !== undefined) {
        const time = new Date(Date.parse(today) + offset * day);
        if (!Number.isFinite(offset) || offset < 0 || offset > 3 || time.getUTCDay() === 0) {
          delete c.draft.offset;
          return this.say(c, copy.dayHelp);
        }
        if (slot) return offer('reattempt', { date: time.toISOString().slice(0, 10), slot });
      }
      return this.say(c, copy.slotHelp);
    }

    if (c.proposal && parse.yes(text)) {
      const { action, fields } = c.proposal;
      if (action === 'reattempt' && fields.date < today) {
        delete c.proposal;
        c.draft = {};
        return this.say(c, copy.dayHelp);
      }
      return this.commit(c, action, fields);
    }
    if (parse.no(text)) {
      delete c.proposal;
      c.draft = {};
      return this.say(c, copy.redirect);
    }
    if (c.proposal) return this.say(c, copy.consent);
    if (c.draft.action === 'reattempt') return this.say(c, copy.slotHelp);
    c.lastDecision = 'redirect';
    return this.say(c, copy.redirect);
  }

  async commit(c, action, fields) {
    delete c.proposal;
    c.pending = {
      action, fields,
      key: digest(c.tenant, c.shipment.ndr_id, action, fields),
      retryAt: this.clock()
    };
    c.status = 'writing';
    this.timeline(c, 'writeback_queued');
    this.store.save(c);
    return this.deliver(c);
  }

  async deliver(c, background = false) {
    const job = c.pending;
    const copy = locale(c.language);
    if (!job || (!this.clients.has(c.tenant) && background)) return [];
    try {
      const client = this.clients.get(c.tenant);
      if (!client) throw new TmsError(503);
      await client.write(c.shipment, job);
    } catch (error) {
      if (!(error instanceof TmsError)) throw error;
      // A timeout or a 5xx can follow a committed write. Keep the exact same operation for reconciliation.
      const retryable = error.status >= 500 || [408, 425, 429].includes(error.status);
      job.retryAt = this.clock() + 60000;
      this.timeline(c, retryable ? 'writeback_retry' : 'writeback_rejected');
      if (!retryable) {
        delete c.pending;
        c.status = job.action === 'opt_out' ? 'opted_out' : 'human';
      }
      if ((background && job.action !== 'opt_out') || job.notified) {
        this.store.save(c);
        return [];
      }
      job.notified = true;
      return this.say(c, job.action === 'opt_out' ? copy.optOut : retryable ? copy.pending : copy.handoff);
    }

    delete c.pending;
    c.status = writeStatus[job.action];
    c.resolvedAt = this.clock();
    c.outcome = job.action;
    c.outcomeFields = job.fields;
    this.timeline(c, 'writeback_confirmed');
    if ((job.action === 'opt_out' && job.notified) || (job.action !== 'opt_out' && this.store.optedOut(c.contact))) {
      this.store.save(c);
      return [];
    }
    const final = job.action === 'opt_out' ? copy.optOut
      : job.action === 'prepaid' ? copy.paid : copy.done(describe(copy, job.action, job.fields));
    return this.say(c, final);
  }

  async tick() {
    const now = this.clock();
    for (const item of this.store.list()) {
      const retryDue = item.pending && item.pending.retryAt <= now;
      const reminderDue = item.status === 'waiting' && !item.repliedAt && !item.resumedAt && (
        item.remindedAt ? now - item.remindedAt >= this.handoffMs : now - item.created >= this.reminderMs);
      if (!retryDue && !reminderDue) continue;
      await this.serial(item.contact, async () => {
        const c = this.store.get(item.id);
        if (c.pending && c.pending.retryAt <= now) return this.deliver(c, true);
        if (c.status !== 'waiting' || c.repliedAt || c.resumedAt || this.store.optedOut(c.contact)) return;
        if (!c.remindedAt && now - c.created >= this.reminderMs) {
          c.remindedAt = now;
          this.timeline(c, 'reminder_sent');
          this.say(c, locale(c.language).reminder);
        } else if (c.remindedAt && now - c.remindedAt >= this.handoffMs) {
          c.status = 'human';
          c.outcome = 'no_reply';
          this.timeline(c, 'no_reply_handoff');
          this.store.save(c);
        }
      });
    }
  }

  async operate(id, action, text) {
    const item = this.store.get(id);
    if (!item) return;
    return this.serial(item.contact, () => {
      const c = this.store.get(id);
      if (terminal.has(c.status) || c.pending || this.store.optedOut(c.contact)) return false;
      if (action === 'takeover' || action === 'release') {
        c.status = action === 'takeover' ? 'human' : 'waiting';
        this.timeline(c, action === 'takeover' ? 'human_takeover' : 'agent_resumed');
        if (action === 'takeover') delete c.proposal;
        else {
          c.resumedAt = this.clock();
          if (c.outcome === 'no_reply') delete c.outcome;
        }
      } else if (action === 'reply' && c.status === 'human' && !parse.isPolicy(text)) {
        this.message(c, 'operator', text);
        this.timeline(c, 'operator_replied');
      } else return false;
      this.store.save(c);
      return c;
    });
  }
}

const $ = id => document.getElementById(id);
const statuses = {
  waiting: 'Waiting', human: 'Needs operator', writing: 'Writing to TMS', resolved: 'Resolved',
  returned: 'Returned', opted_out: 'Opted out', closed: 'Closed'
};
const reasons = {
  CUSTOMER_NOT_REACHABLE: 'Customer unreachable', ADDRESS_ISSUE: 'Address issue',
  CUSTOMER_REFUSED: 'Customer refused', FUTURE_DELIVERY_REQUESTED: 'Future delivery', COD_NOT_READY: 'COD not ready'
};
const languages = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };
const eventLabels = {
  ndr_received: 'NDR received', outreach_sent: 'Outreach started', customer_replied: 'Customer replied',
  confirmation_requested: 'Confirmation requested', writeback_queued: 'TMS write queued',
  writeback_confirmed: 'TMS write confirmed', writeback_retry: 'TMS write scheduled for retry',
  writeback_rejected: 'TMS write rejected', pincode_rejected: 'Pincode rejected',
  human_takeover: 'Operator took over', customer_requested_handoff: 'Customer requested an operator',
  no_reply_handoff: 'Handed to ops after reminder', reminder_sent: 'Reminder sent', agent_resumed: 'Agent resumed',
  operator_replied: 'Operator replied', closed_for_abuse: 'Chat closed', contact_suppressed: 'Contact suppressed',
  validation_unavailable: 'Pincode service unavailable'
};
const outcomeLabels = {
  reattempt: 'Re-attempt scheduled', address_update: 'Address updated', prepaid: 'Payment link requested',
  rto: 'Return confirmed', opt_out: 'Customer opted out', no_reply: 'No reply', close_politely: 'Chat closed'
};
const pageSize = 10;
let page = 0;
let current;
let currentRecord;
let activeTab = 'chat';
let records = [];
let token = sessionStorage.getItem('ops-token') || '';
let loading = false;
let lastPayload;

function element(name, className, text) {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function badge(status) {
  return element('span', 'badge ' + status, statuses[status] || status);
}

function showNotice(text = '') {
  $('notice').textContent = text;
  $('notice').hidden = !text;
}

async function api(path, body) {
  const headers = token ? { Authorization: 'Bearer ' + token } : {};
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, { headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) });
  const payload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error), { status: response.status });
  return payload;
}

function date(time) {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(time);
}

function renderQueue() {
  const search = $('search').value.toLowerCase().trim();
  const status = $('statusFilter').value;
  const reason = $('reasonFilter').value;
  const matches = records.filter(({ shipment, status: state }) =>
    (!status || status === state) && (!reason || reason === shipment.reason)
    && [shipment.awb, shipment.brand, shipment.city].some(value => value.toLowerCase().includes(search)));
  const maxPage = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  page = Math.min(page, maxPage);
  $('count').textContent = `${matches.length} ${matches.length === 1 ? 'shipment' : 'shipments'}`;
  $('page').textContent = matches.length ? `${page + 1} / ${maxPage + 1}` : '0 / 0';
  $('previous').disabled = page === 0;
  $('next').disabled = page >= maxPage;
  $('rows').replaceChildren();
  for (const c of matches.slice(page * pageSize, (page + 1) * pageSize)) {
    const row = element('tr', c.id === current ? 'selected' : '');
    const shipment = element('td');
    const link = element('button', 'row-link', c.shipment.awb);
    link.type = 'button';
    link.addEventListener('click', () => choose(c.id));
    shipment.append(link, element('small', 'brand-line', [c.shipment.brand, c.shipment.city].filter(Boolean).join(' · ')));
    const statusCell = element('td');
    statusCell.append(badge(c.status));
    row.append(shipment, element('td', 'reason', reasons[c.shipment.reason] || c.shipment.reason), statusCell, element('td', 'updated', date(c.updated)));
    $('rows').append(row);
  }
  if (!matches.length) {
    const row = element('tr');
    const cell = element('td', 'empty', 'No shipments match your filters.');
    cell.colSpan = 4;
    row.append(cell);
    $('rows').append(row);
  }
}

function renderSummary({ metrics, tms }) {
  const { contacted, resolved, rescued, rescueRate, medianMinutes, costPerRescue } = metrics;
  $('contacted').textContent = contacted;
  $('resolved').textContent = resolved;
  $('rescued').textContent = rescued;
  $('rescueRate').textContent = rescueRate == null ? '—' : Math.round(rescueRate) + '%';
  $('medianMinutes').textContent = medianMinutes == null ? '—' : Math.round(medianMinutes) + ' min';
  $('cost').textContent = costPerRescue == null ? '' : `Configured cost per rescue ₹${costPerRescue.toFixed(2)}`;
  const labels = { demo: 'Local demo', connected: 'TMS connected', pending: 'Syncing TMS', retrying: 'TMS retrying', unconfigured: 'TMS unconfigured' };
  $('connection').lastChild.textContent = ' ' + labels[tms.state];
  $('connection').dataset.state = tms.state;
  $('connection').title = tms.lastSyncedAt ? 'Last sync ' + date(tms.lastSyncedAt) : '';
}

async function choose(id) {
  if (id !== current) activeTab = 'chat';
  current = id;
  renderQueue();
  try {
    const c = await api('/api/ops/cases/' + id);
    if (current === id) renderDetails(c);
  } catch (error) { showNotice(error.message); }
}

function operation(c, action, label) {
  const button = element('button', 'button ' + (action === 'takeover' ? '' : 'secondary'), label);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const record = await api(`/api/ops/cases/${c.id}/${action}`, {});
      if (current === c.id) renderDetails(record);
      await refresh();
    } catch (error) { showNotice(error.message); button.disabled = false; }
  });
  return button;
}

function renderDetails(c) {
  currentRecord = c;
  const header = element('div', 'panel-title detail-title');
  const identity = element('div');
  identity.append(element('h2', '', c.shipment.awb), element('p', '', `${c.shipment.brand} · ${languages[c.language] || c.language}`));
  header.append(identity, badge(c.status));
  const actions = element('div', 'detail-actions');
  const link = element('a', 'button secondary', 'Customer chat ↗');
  link.href = '/chat#' + c.id;
  link.target = '_blank';
  link.rel = 'noopener';
  actions.append(link);
  if (c.status === 'waiting') actions.append(operation(c, 'takeover', 'Take over'));
  if (c.status === 'human') actions.append(operation(c, 'release', 'Resume agent'));

  const tabs = element('div', 'tabs');
  for (const [name, label] of [['chat', 'Conversation'], ['timeline', 'Timeline']]) {
    const tab = element('button', activeTab === name ? 'active' : '', label);
    tab.setAttribute('aria-pressed', activeTab === name);
    tab.addEventListener('click', () => { activeTab = name; renderDetails(currentRecord); });
    tabs.append(tab);
  }
  const content = element('div', 'detail-content');
  if (activeTab === 'timeline') {
    for (const event of [...c.timeline].reverse()) {
      const item = element('div', 'timeline-row');
      item.append(element('strong', '', eventLabels[event.type] || event.type), element('small', '', date(event.at)));
      content.append(item);
    }
  } else {
    if (!c.messages.length) content.append(element('p', 'empty', 'No messages in this conversation.'));
    for (const message of c.messages) {
      const bubble = element('div', 'bubble ' + message.role);
      bubble.append(element('small', '', `${message.role} · ${date(message.at)}`), element('p', '', message.text));
      content.append(bubble);
    }
  }
  $('detail').replaceChildren(header, actions, tabs, content);
  if (activeTab === 'chat') content.scrollTop = content.scrollHeight;

  if (c.outcome) $('detail').append(element('div', 'outcome', outcomeLabels[c.outcome] || c.outcome));
  if (c.status === 'human' && activeTab === 'chat') {
    const form = element('form', 'reply');
    const input = element('input');
    input.placeholder = 'Reply as operator';
    input.setAttribute('aria-label', 'Operator reply');
    input.required = true;
    input.maxLength = 2000;
    const send = element('button', 'button', 'Send');
    form.append(input, send);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!input.value.trim()) return;
      send.disabled = true;
      try {
        const updated = await api(`/api/ops/cases/${c.id}/reply`, { text: input.value });
        if (current === c.id) renderDetails(updated);
      } catch (error) { showNotice(error.message); send.disabled = false; }
    });
    $('detail').append(form);
  }
}

async function refresh() {
  if (loading) return;
  loading = true;
  try {
    const data = await api('/api/ops/cases');
    $('login').hidden = true;
    $('workspace').hidden = false;
    if (JSON.stringify(data) !== lastPayload) {
      records = data.cases;
      lastPayload = JSON.stringify(data);
      renderSummary(data);
      renderQueue();
    }
    if (current) {
      const updated = records.find(c => c.id === current);
      const detailVersion = record => [record?.updated, record?.status, record?.outcome].join('/');
      if (updated && detailVersion(updated) !== detailVersion(currentRecord) && !$('detail').querySelector('input:focus')) await choose(current);
    }
  } catch (error) {
    if (error.status === 401) {
      $('login').hidden = false;
      $('workspace').hidden = true;
    }
    showNotice(error.message);
  } finally { loading = false; }
}

for (const [value, label] of Object.entries(reasons)) {
  const option = element('option', '', label);
  option.value = value;
  $('reasonFilter').append(option);
}
for (const name of ['search', 'statusFilter', 'reasonFilter']) {
  $(name).addEventListener('input', () => { page = 0; renderQueue(); });
}
$('previous').addEventListener('click', () => { page--; renderQueue(); });
$('next').addEventListener('click', () => { page++; renderQueue(); });
$('refresh').addEventListener('click', () => { showNotice(); void refresh(); });
$('login').addEventListener('submit', event => {
  event.preventDefault();
  token = $('token').value.trim();
  sessionStorage.setItem('ops-token', token);
  $('token').value = '';
  showNotice();
  void refresh();
});
void refresh();
setInterval(refresh, 3000);

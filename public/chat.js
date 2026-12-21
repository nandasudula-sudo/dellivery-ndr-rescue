const $ = id => document.getElementById(id);
const id = location.hash.slice(1);
const base = '/api/chat/' + encodeURIComponent(id);
let rendered = null;
let loading = false;
let sending = false;

function notice(text) {
  $('chat-notice').textContent = text || '';
  $('chat-notice').hidden = !text;
}

async function load() {
  if (!id) return notice('This chat link is incomplete.');
  if (loading) return;
  loading = true;
  try {
    const response = await fetch(base);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    $('brand').textContent = result.brand + ' shipment';
    $('composer').hidden = result.closed;
    notice(result.closed ? 'This conversation has ended.' : '');
    const signature = JSON.stringify(result.messages);
    if (rendered === signature) return;
    rendered = signature;
    const bubbles = result.messages.map(({ role, text, at }) => {
      const bubble = document.createElement('article');
      bubble.className = 'bubble ' + role;
      const message = document.createElement('p');
      message.textContent = text;
      const time = document.createElement('small');
      time.textContent = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(at);
      bubble.append(message, time);
      return bubble;
    });
    $('thread').replaceChildren(...bubbles);
    $('thread').scrollTop = $('thread').scrollHeight;
  } catch (error) { notice(error.message); }
  finally { loading = false; }
}

$('composer').addEventListener('submit', async event => {
  event.preventDefault();
  if (sending) return;
  const input = $('text');
  const text = input.value.trim();
  if (!text) return;
  sending = true;
  const button = event.submitter;
  button.disabled = true;
  try {
    const response = await fetch(base + '/messages', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text })
    });
    if (!response.ok) throw new Error((await response.json()).error);
    if (input.value.trim() === text) input.value = '';
    await load();
    input.focus();
  } catch (error) { notice(error.message); }
  finally { sending = false; button.disabled = false; }
});

void load();
if (id) setInterval(load, 2500);

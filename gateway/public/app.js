// Text from the server or the model is only ever set with textContent, never innerHTML,
// so it cannot inject HTML or scripts into the page.
const $ = (id) => document.getElementById(id);
let token = sessionStorage.getItem('token');
let conversationId = null;
let shownOrders = '';
let shownRefunds = '';
let refundStates = new Map();
let ticketStates = new Map();
let shownQuestions = '';
const drafts = new Map(); // half-typed replies survive a refresh of the list
const waiting = { refunds: 0, questions: 0 };
let storeTitle = document.title;
let lastQuestion = '';

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (res.status === 401 && token) logout();
  if (!res.ok) {
    throw new Error(data?.error || 'Request failed');
  }
  return data;
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function show(view) {
  for (const id of ['login-view', 'customer-view', 'admin-view']) $(id).hidden = id !== view;
  $('account').hidden = view === 'login-view';
}

function logout() {
  token = null;
  conversationId = null;
  shownOrders = '';
  shownRefunds = '';
  refundStates = new Map();
  ticketStates = new Map();
  shownQuestions = '';
  lastQuestion = '';
  drafts.clear();
  Object.assign(waiting, { refunds: 0, questions: 0 });
  updateTitle();
  $('human-dialog').close();
  for (const id of ['tickets', 'questions']) $(id).replaceChildren();
  sessionStorage.removeItem('token');
  for (const id of ['orders', 'refunds', 'policies']) $(id).replaceChildren();
  $('policy-form').reset();
  $('policy-status').textContent = '';
  $('import-form').reset();
  $('import-status').textContent = '';
  $('password-dialog').close();
  show('login-view');
}

async function enter() {
  const user = await api('/auth/me');
  $('who').textContent = user.name;
  $('role').textContent = user.role;
  $('avatar').textContent = user.name.charAt(0).toUpperCase();
  if (user.role === 'admin') {
    show('admin-view');
    await Promise.all([loadRefunds(), loadQuestions(), loadPolicies()]);
  } else {
    show('customer-view');
    greet(user.name);
    await loadHistory();
    await loadOrders();
    await loadTickets();
  }
}

function greet(name) {
  $('messages').replaceChildren();
  addBubble(`Hi ${name.split(' ')[0]} 👋 How can I help? Pick a question below or type your own.`, 'bot');
}

// Shows the last chat again, for example after the page is reloaded.
async function loadHistory() {
  $('send').disabled = true;
  try {
    const { conversation_id: id, messages } = await api('/chat/history');
    conversationId = id;
    for (const m of messages) addBubble(m.text, m.role === 'user' ? 'user' : 'bot');
  } catch (err) {
    addBubble(err.message, 'failed');
  } finally {
    $('send').disabled = false;
  }
}

// The admin sees how much is waiting even from another browser tab.
function updateTitle() {
  const count = waiting.refunds + waiting.questions;
  document.title = count ? `(${count}) ${storeTitle}` : storeTitle;
}

async function loadTickets() {
  const tickets = await api('/tickets');
  for (const t of tickets) {
    if (ticketStates.get(t.id) === 'open' && t.status === 'answered') {
      addBubble(`Our team replied: ${t.reply}`, 'bot');
    }
  }
  ticketStates = new Map(tickets.map((t) => [t.id, t.status]));
  $('tickets-title').hidden = !tickets.length;
  $('tickets').replaceChildren(...tickets.map((t) => {
    const item = el('li');
    item.append(el('span', t.status === 'open' ? 'Waiting' : 'Answered', `badge ${t.status === 'open' ? 'pending' : 'approved'}`), el('p', t.message));
    if (t.reply) item.append(el('p', `Reply: ${t.reply}`, 'muted'));
    return item;
  }));
}

async function loadQuestions() {
  const questions = await api('/admin/tickets');
  waiting.questions = questions.filter((q) => q.status === 'open').length;
  updateTitle();
  if (JSON.stringify(questions) === shownQuestions) return;
  shownQuestions = JSON.stringify(questions);
  const typing = document.activeElement?.dataset.ticket;
  $('questions').replaceChildren(...questions.map((q) => {
    const item = el('li');
    item.append(el('strong', `${q.customer} (${q.email})`), el('p', q.message));
    if (q.status === 'answered') {
      item.append(el('p', `Your reply: ${q.reply}`, 'muted'));
      return item;
    }
    const box = el('textarea');
    box.rows = 2;
    box.maxLength = 2000;
    box.placeholder = 'Type your reply';
    box.dataset.ticket = q.id;
    box.value = drafts.get(q.id) || '';
    box.addEventListener('input', () => drafts.set(q.id, box.value));
    const button = el('button', 'Send reply', 'primary');
    const error = el('p', '', 'error');
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await api(`/admin/tickets/${q.id}/reply`, { reply: box.value });
        drafts.delete(q.id);
        await loadQuestions();
      } catch (err) {
        error.textContent = err.message;
        button.disabled = false;
      }
    });
    item.append(box, button, error);
    return item;
  }));
  if (!questions.length) $('questions').append(el('li', 'No questions waiting.', 'muted'));
  if (typing) document.querySelector(`[data-ticket="${typing}"]`)?.focus();
}

function ask(question) {
  if ($('send').disabled) return;
  $('message').value = question;
  $('chat-form').requestSubmit();
}

function suggest(orders) {
  const questions = ['What is your return policy?', 'How long does a refund take?'];
  if (orders.length) questions.unshift(`Where is order ${orders[0].id}?`, `Can I return order ${orders[0].id}?`);
  $('suggestions').replaceChildren(...questions.map((question) => {
    const chip = el('button', question);
    chip.type = 'button';
    chip.addEventListener('click', () => ask(question));
    return chip;
  }));
}

async function loadOrders() {
  const orders = await api('/orders');
  for (const o of orders) { // tell the customer when the admin has decided
    if (refundStates.get(o.id) === 'pending' && o.refund_status !== 'pending') {
      addBubble(`Update: your refund request for order ${o.id} was ${o.refund_status}.`, 'bot');
    }
  }
  refundStates = new Map(orders.map((o) => [o.id, o.refund_status]));
  if (JSON.stringify(orders) === shownOrders) return;
  shownOrders = JSON.stringify(orders);
  $('orders').replaceChildren(...orders.map((o) => {
    const item = el('li', undefined, 'order');
    const top = el('div', undefined, 'row');
    top.append(el('strong', `Order ${o.id}`), el('span', o.status, `badge ${o.status}`));
    const button = el('button', 'Ask about this', 'soft');
    button.addEventListener('click', () => ask(`Can I return order ${o.id}?`));
    item.append(
      top,
      el('p', o.items || 'Items not listed'),
      el('p', `₹${o.total} · ordered ${new Date(o.created_at).toLocaleDateString()}`, 'muted'),
      button,
    );
    if (o.refund_status) {
      button.before(el('p', `Refund ${o.refund_status}`, `badge ${o.refund_status}`));
    }
    return item;
  }));
  if (!orders.length) $('orders').append(el('li', 'No orders yet. You can still ask about store policies.', 'muted'));
  suggest(orders);
}

function addBubble(text, kind) {
  const bubble = el('div', text, `bubble ${kind}`);
  $('messages').append(bubble);
  $('messages').scrollTop = $('messages').scrollHeight;
  return bubble;
}

async function loadRefunds() {
  const refunds = await api('/admin/refunds');
  if (JSON.stringify(refunds) === shownRefunds) return;
  shownRefunds = JSON.stringify(refunds);
  $('refunds').replaceChildren(...refunds.map((r) => {
    const row = el('tr');
    for (const value of [r.id, r.order_id, r.customer, `₹${r.amount}`, r.reason]) {
      row.append(el('td', value));
    }
    const status = el('td');
    status.append(el('span', r.status, `badge ${r.status}`));
    row.append(status);
    const actions = el('td');
    if (r.status === 'pending') {
      for (const [label, approve, className] of [['Approve', true, 'success'], ['Reject', false, 'danger']]) {
        const button = el('button', label, className);
        button.addEventListener('click', () => decide(r, approve, actions));
        actions.append(button);
      }
    }
    row.append(actions);
    return row;
  }));
  waiting.refunds = refunds.filter((r) => r.status === 'pending').length;
  updateTitle();
  for (const state of ['pending', 'approved', 'rejected']) {
    $(`count-${state}`).textContent = refunds.filter((r) => r.status === state).length;
  }
  if (!refunds.length) {
    const cell = el('td', 'No refund requests yet.');
    cell.colSpan = 7;
    const row = el('tr');
    row.append(cell);
    $('refunds').append(row);
  }
}

async function decide(refund, approve, cell) {
  if (!confirm(`${approve ? 'Approve' : 'Reject'} the ₹${refund.amount} refund for order ${refund.order_id}?`)) return;
  for (const button of cell.children) button.disabled = true;
  let failure = '';
  try {
    await api(`/admin/refunds/${refund.id}/decision`, { approve });
  } catch (err) {
    failure = err.message;
  }
  shownRefunds = ''; // redraw even if nothing changed, to re-enable the buttons
  await loadRefunds();
  $('admin-error').textContent = failure;
}

function policyStatus(text, failed = false) {
  $('policy-status').textContent = text;
  $('policy-status').className = failed ? 'error' : 'muted';
}

async function loadPolicies() {
  try {
    const policies = await api('/admin/policies');
    $('policies').replaceChildren(...policies.map((policy) => {
      const item = el('li');
      item.className = 'row';
      const edit = el('button', 'Edit', 'soft');
      edit.addEventListener('click', () => {
        $('policy-title').value = policy.title;
        $('policy-body').value = policy.body;
        $('policy-body').focus();
      });
      const remove = el('button', 'Delete', 'danger');
      remove.addEventListener('click', async () => {
        if (!confirm(`Delete the policy "${policy.title}"?`)) return;
        try {
          await api('/admin/policies/delete', { title: policy.title });
          await loadPolicies();
          policyStatus('Deleted.');
        } catch (err) {
          policyStatus(err.message, true);
        }
      });
      const actions = el('span');
      actions.append(edit, ' ', remove);
      item.append(el('span', policy.title), actions);
      return item;
    }));
    if (!policies.length) $('policies').append(el('li', 'No policies yet. Add your first one below.'));
  } catch (err) {
    policyStatus(err.message, true);
  }
}

const MAX_POLICY = 500000;
const titleOf = (file) => file.name.replace(/\.(pdf|docx|txt|md)$/i, '').slice(0, 100);

// Text files are read here; PDF and Word files are sent to the server to be read.
async function textOf(file) {
  if (!/\.(pdf|docx)$/i.test(file.name)) return file.text();
  if (file.size > 10_000_000) throw new Error('over 10 MB');
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('could not be read'));
    reader.readAsDataURL(file);
  });
  return (await api('/admin/policies/extract', { name: file.name, data: dataUrl.split(',')[1] })).text;
}

// One file is loaded into the form to check first. Several are saved straight away.
$('policy-file').addEventListener('change', async () => {
  const files = [...$('policy-file').files];
  if (!files.length) return;
  if (files.length === 1) {
    policyStatus('Reading the file…');
    let text;
    try {
      text = await textOf(files[0]);
    } catch (err) {
      return policyStatus(err.message, true);
    }
    if (text.length > MAX_POLICY) return policyStatus('File is over 500,000 characters. Split it into smaller files.', true);
    $('policy-title').value = titleOf(files[0]);
    $('policy-body').value = text;
    return policyStatus('File loaded. Check it, then save.');
  }
  $('policy-file').disabled = true;
  const failed = [];
  for (const [i, file] of files.entries()) {
    policyStatus(`Saving ${i + 1} of ${files.length}: ${file.name}`);
    try {
      const body = await textOf(file);
      if (body.length > MAX_POLICY) throw new Error('over 500,000 characters');
      await api('/admin/policies', { title: titleOf(file), body });
    } catch (err) {
      failed.push(`${file.name} (${err.message})`);
    }
  }
  $('policy-file').disabled = false;
  $('policy-form').reset();
  await loadPolicies();
  const saved = `Saved ${files.length - failed.length} of ${files.length} files.`;
  policyStatus(failed.length ? `${saved} Failed: ${failed.join(', ')}` : saved, failed.length > 0);
});

$('policy-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  policyStatus('Saving…');
  try {
    await api('/admin/policies', { title: $('policy-title').value, body: $('policy-body').value });
    $('policy-form').reset();
    await loadPolicies();
    policyStatus('Saved.');
  } catch (err) {
    policyStatus(err.message, true);
  }
});

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('login-error').textContent = '';
  try {
    ({ token } = await api('/auth/login', { email: $('email').value, password: $('password').value }));
    sessionStorage.setItem('token', token);
    $('password').value = '';
    await enter();
  } catch (err) {
    $('login-error').textContent = err.message;
  }
});

$('import-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = $('import-status');
  const read = (id) => $(id).files[0]?.text() ?? '';
  $('import-button').disabled = true;
  status.className = 'muted';
  status.textContent = 'Importing… large files can take a few minutes.';
  try {
    const result = await api('/admin/import', { customers: await read('customers-file'), orders: await read('orders-file') });
    $('import-form').reset();
    status.textContent = `Imported ${result.customers} customers and ${result.orders} orders.`;
  } catch (err) {
    status.className = 'error';
    status.textContent = err.message;
  } finally {
    $('import-button').disabled = false;
  }
});

$('human').addEventListener('click', () => {
  $('human-message').value = lastQuestion;
  $('human-status').textContent = '';
  $('human-dialog').showModal();
});
$('human-close').addEventListener('click', () => $('human-dialog').close());
$('human-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/tickets', { message: $('human-message').value });
    $('human-dialog').close();
    addBubble('Sent to our team. Their reply will appear here.', 'bot');
    await loadTickets();
  } catch (err) {
    $('human-status').textContent = err.message;
  }
});

$('change-password').addEventListener('click', () => {
  $('password-form').reset();
  $('password-status').textContent = '';
  $('password-dialog').showModal();
});
$('password-close').addEventListener('click', () => $('password-dialog').close());
$('password-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/auth/password', { current: $('current-password').value, next: $('new-password').value });
    $('password-form').reset();
    $('password-status').className = 'muted';
    $('password-status').textContent = 'Password changed.';
  } catch (err) {
    $('password-status').className = 'error';
    $('password-status').textContent = err.message;
  }
});

function showTab(name) {
  for (const tab of ['login', 'signup']) {
    $(`${tab}-form`).hidden = tab !== name;
    $(`tab-${tab}`).classList.toggle('active', tab === name);
  }
}
$('tab-login').addEventListener('click', () => showTab('login'));
$('tab-signup').addEventListener('click', () => showTab('signup'));

$('signup-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('signup-error').textContent = '';
  try {
    ({ token } = await api('/auth/register', {
      name: $('signup-name').value,
      email: $('signup-email').value,
      password: $('signup-password').value,
    }));
    sessionStorage.setItem('token', token);
    $('signup-form').reset();
    showTab('login');
    await enter();
  } catch (err) {
    $('signup-error').textContent = err.message;
  }
});

$('show-password').addEventListener('change', () => {
  const type = $('show-password').checked ? 'text' : 'password';
  $('password').type = type;
  $('signup-password').type = type;
});

for (const [button, email] of [['demo-customer', 'asha@example.com'], ['demo-admin', 'admin@example.com']]) {
  $(button).addEventListener('click', () => {
    $('email').value = email;
    $('password').value = 'Password123!';
    $('login-form').requestSubmit();
  });
}

$('chat-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const message = $('message').value.trim();
  if (!message || $('send').disabled) return;
  lastQuestion = message;
  addBubble(message, 'user');
  $('message').value = '';
  $('send').disabled = true;
  const pendingBubble = addBubble('Checking your order and our policies…', 'bot thinking');
  try {
    const data = await api('/chat', { message, ...(conversationId && { conversation_id: conversationId }) });
    conversationId = data.conversation_id;
    pendingBubble.textContent = data.reply;
    pendingBubble.className = 'bubble bot';
    if (data.agents.length) {
      const trace = el('div', undefined, 'trace');
      trace.append(...data.agents.map((agent) => el('span', agent.replace('_', ' '))));
      pendingBubble.append(trace);
    }
    $('messages').scrollTop = $('messages').scrollHeight;
    await loadOrders();
  } catch (err) {
    pendingBubble.textContent = err.message;
    pendingBubble.className = 'bubble failed';
  } finally {
    $('send').disabled = false;
    $('message').focus();
  }
});

$('new-chat').addEventListener('click', () => {
  conversationId = null;
  greet($('who').textContent);
});
$('refresh').addEventListener('click', () => { $('admin-error').textContent = ''; loadRefunds().catch((err) => { $('admin-error').textContent = err.message; }); });

// New requests and decisions appear without reloading the page.
setInterval(() => {
  if (!token || (document.hidden && $('admin-view').hidden)) return;
  if (!$('admin-view').hidden) Promise.all([loadRefunds(), loadQuestions()]).catch(() => {});
  if (!$('customer-view').hidden) Promise.all([loadOrders(), loadTickets()]).catch(() => {});
}, 10_000);
$('logout').addEventListener('click', logout);

// Sign up and demo logins exist only in demo mode.
fetch('/config').then((res) => res.json()).then(({ storeName, demo }) => {
  $('store').textContent = storeName;
  storeTitle = `${storeName} Support`;
  updateTitle();
  $('demo').hidden = !demo;
  $('auth-tabs').hidden = !demo;
}).catch(() => {});

// A link from the store's website signs the customer in.
async function start() {
  const ticket = new URLSearchParams(location.hash.slice(1)).get('sso');
  if (ticket) {
    history.replaceState(null, '', location.pathname);
    logout();
    try {
      ({ token } = await api('/auth/sso', { ticket }));
      sessionStorage.setItem('token', token);
    } catch (err) {
      $('login-error').textContent = err.message;
    }
  }
  if (token) enter().catch(logout);
  else show('login-view');
}
start();

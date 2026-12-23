const STATUSES = {
  request: ['New', 'Approved', 'In Progress', 'Delivered', 'Cancelled'],
  problem: ['Open', 'Investigating', 'Fix Deployed', 'Resolved', 'Cancelled'],
};
const DONE = { request: 'Delivered', problem: 'Resolved' };
const CANCELLED = 'Cancelled';
// finished one way or the other: never overdue, no "new update" tick
const isClosed = (t) => t.status === DONE[t.type] || t.status === CANCELLED;
const NOTE_LABEL = { request: 'Delivery notes', problem: 'Resolution notes' };

// The four board columns, and which real status each one stands for per type.
// Dropping a ticket in a column applies that column's first status.
const COLUMNS = ['open', 'inprogress', 'done', 'cancelled'];
const COLUMN_LABEL = { open: 'Open', inprogress: 'In Progress', done: 'Done', cancelled: 'Cancelled' };
const COLUMN_STATUSES = {
  request: { open: ['New', 'Approved'], inprogress: ['In Progress'], done: ['Delivered'], cancelled: ['Cancelled'] },
  problem: { open: ['Open'], inprogress: ['Investigating', 'Fix Deployed'], done: ['Resolved'], cancelled: ['Cancelled'] },
};

function columnOf(task) {
  for (const col of COLUMNS) {
    if (COLUMN_STATUSES[task.type][col].includes(task.status)) return col;
  }
  return 'open';
}

const $ = (id) => document.getElementById(id);
const body = $('taskBody');

let allTasks = [];      // what the server returned for the current filters
let tasks = [];         // allTasks after the on-page filters (overdue / new updates)
let updatesOnly = false;
let currentType = 'request';
let drawnViews = new Set();   // views that already played their entry animation
let justMovedId = null;
const savedView = sessionStorage.getItem('itView');
let view = ['board', 'table'].includes(savedView) ? savedView : 'board';
let dragId = null;

/* --------------------------------------------------------------- helpers -- */
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtDate(d) {
  if (!d) return '';
  const dt = new Date(d + 'T00:00:00');
  return dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function isOverdue(t) {
  return t.due_date && !isClosed(t) &&
    new Date(t.due_date + 'T23:59:59') < new Date();
}

// "Due today", "Due in 3 days", "2 days overdue"... with the full date as tooltip
function dueInfo(t) {
  if (!t.due_date) return { text: 'No due date', cls: '', title: '' };
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const due = new Date(t.due_date + 'T00:00:00');
  const days = Math.round((due - today) / 86400000);
  const title = fmtDate(t.due_date);
  if (isClosed(t)) return { text: 'Due ' + title, cls: '', title };
  if (days < 0) return { text: `${-days} day${days === -1 ? '' : 's'} overdue`, cls: 'is-overdue', title };
  if (days === 0) return { text: 'Due today', cls: 'is-soon', title };
  if (days === 1) return { text: 'Due tomorrow', cls: 'is-soon', title };
  if (days <= 6) return { text: `Due in ${days} days`, cls: '', title };
  return { text: 'Due ' + title, cls: '', title };
}

// requester initials in a colour that stays the same for the same name
const AVATAR_COLORS = ['#0a4a48', '#806038', '#9e3b2e', '#2f7a55', '#1f5fae', '#6b4f8a', '#a06a1c', '#3d6b7a'];
function avatar(name) {
  const n = String(name || '').trim();
  if (!n) return '<span class="avatar is-empty" aria-hidden="true">?</span>';
  const parts = n.split(/\s+/);
  const initials = (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  let h = 0;
  for (const ch of n.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `<span class="avatar" style="--av:${AVATAR_COLORS[h % AVATAR_COLORS.length]}" aria-hidden="true">${esc(initials)}</span>`;
}

/* ------------------------------------------------------ browser identity -- */
function stored(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch (e) { return fallback; }
}
function store(key, value) {
  try { localStorage.setItem(key, value); } catch (e) { /* storage blocked */ }
}
const CLIENT_ID = stored('itClientId', null) || (() => {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
  store('itClientId', id);
  return id;
})();
let userName = stored('itUserName', '');

/* ------------------------------------------------------ new-update tick --- */
// Each browser remembers the newest comment it has seen per ticket. A ticket
// that is not done and has a newer comment than that gets a tick until opened.
const SEEN_KEY = 'itSeenUpdates';
let seen = null;   // null = this browser has never stored anything yet

try {
  const raw = localStorage.getItem(SEEN_KEY);
  if (raw) seen = JSON.parse(raw) || {};
} catch (e) { seen = null; }

function saveSeen() {
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch (e) { /* storage blocked */ }
}

function markSeen(id, stamp) {
  if (!stamp) return;
  seen = seen || {};
  if ((seen[id] || '') >= stamp) return;
  seen[id] = stamp;
  saveSeen();
}

function hasNewUpdate(t) {
  return !!(seen && t.last_comment_at && !isClosed(t) &&
    t.last_comment_at > (seen[t.id] || ''));
}

function fmtAgo(iso) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (!(mins > 0)) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

// ids that already had their badge on screen, so only newly arrived badges pop in
let shownUpdates = new Set();
let prevShownUpdates = new Set();

function updateTick(t) {
  if (!hasNewUpdate(t)) return '';
  const fresh = !prevShownUpdates.has(t.id);
  shownUpdates.add(t.id);
  return `<button type="button" class="chip chip-update${fresh ? ' is-fresh' : ''}"
      data-act="open" data-id="${t.id}" data-update-id="${t.id}"
      title="Posted ${fmtStamp(t.last_comment_at)} - click to read">
      <span class="update-dot"></span><span class="update-text">New update</span>
      <span class="update-ago">${fmtAgo(t.last_comment_at)}</span>
    </button>`;
}

function toast(msg, isError = false, kind = '') {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.toggle('toast-update', kind === 'update');
  el.classList.remove('hidden');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), 2600);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      // who is making the change, so teammates (not you) get notified
      'X-Client-Id': CLIENT_ID,
      'X-User-Name': encodeURIComponent(userName),
      ...(opts.headers || {}),
    },
    ...opts,
  });
  if (res.status === 401) { location.href = '/login'; return null; }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const detail = typeof err.detail === 'string' ? err.detail : 'Request failed';
    throw new Error(detail);
  }
  return res.status === 204 ? null : res.json();
}

/* ----------------------------------------------------------------- load --- */
async function load() {
  const p = new URLSearchParams();
  if ($('fType').value) p.set('type', $('fType').value);
  if ($('fBranch').value) p.set('branch', $('fBranch').value);
  if ($('fStatus').value) p.set('status', $('fStatus').value);
  if ($('fSearch').value.trim()) p.set('q', $('fSearch').value.trim());
  try {
    allTasks = (await api('/api/tasks?' + p)) || [];
    // First visit from this browser: treat existing comments as already seen,
    // so only updates posted from now on get a tick.
    if (seen === null) {
      seen = {};
      for (const t of allTasks) if (t.last_comment_at) seen[t.id] = t.last_comment_at;
      saveSeen();
    }
    render();
  } catch (e) {
    toast(e.message, true);
  }
}

function setStat(id, value) {
  const el = $(id);
  if (el.textContent === String(value)) return;
  el.textContent = value;
  el.classList.remove('bump');
  void el.offsetWidth;          // restart the animation
  el.classList.add('bump');
}

function renderStats() {
  const cols = { open: 0, inprogress: 0, done: 0, cancelled: 0 };
  for (const t of allTasks) cols[columnOf(t)]++;
  setStat('statOpen', cols.open);
  setStat('statProgress', cols.inprogress);
  setStat('statDone', cols.done);
  setStat('statCancelled', cols.cancelled);
  setStat('statOverdue', allTasks.filter(isOverdue).length);
  setStat('statUpdates', allTasks.filter(hasNewUpdate).length);
  $('statOverdueBtn').classList.toggle('active', $('fOverdue').checked);
  $('statUpdatesBtn').classList.toggle('active', updatesOnly);
}

function render() {
  tasks = allTasks;
  if ($('fOverdue').checked) tasks = tasks.filter(isOverdue);
  if (updatesOnly) tasks = tasks.filter(hasNewUpdate);
  renderStats();

  const n = tasks.length;
  $('empty').textContent = allTasks.length ? 'No tickets match your filters.' : 'No tickets yet.';
  $('empty').classList.toggle('hidden', n > 0);
  $('count').textContent = n ? `${n} task${n > 1 ? 's' : ''}` : '';

  $('board').classList.toggle('hidden', view !== 'board');
  $('tableWrap').classList.toggle('hidden', view !== 'table');

  prevShownUpdates = shownUpdates;
  shownUpdates = new Set();
  // play the slide-in only the first time a view is drawn with tickets
  const animate = n > 0 && !drawnViews.has(view);
  if (animate) drawnViews.add(view);
  if (view === 'board') renderBoard(animate);
  else renderTable(animate);
  justMovedId = null;
}

function cardElement(t, compact) {
  const overdue = isOverdue(t);
  const due = dueInfo(t);
  const done = t.status === DONE[t.type];
  const cancelled = t.status === CANCELLED;
  const card = document.createElement('article');
  card.className = `card card-${t.type}${overdue ? ' overdue' : ''}${done ? ' done' : ''}${cancelled ? ' cancelled' : ''}${hasNewUpdate(t) ? ' has-update' : ''}`;
  if (compact) {
    card.classList.add('board-card');
    card.draggable = true;
    card.dataset.id = String(t.id);
  }
  // board cards are moved by dragging and edited from the detail view, so they
  // only carry the comments button; Edit/Delete stay on the wide card layout
  const actions = [`<button class="btn btn-ghost btn-sm comments-btn" data-act="open" data-id="${t.id}">Comments (${t.comment_count || 0})</button>`];
  if (!compact) {
    actions.push(
      `<button class="btn btn-ghost btn-sm" data-act="edit" data-id="${t.id}">Edit</button>`,
      `<button class="btn btn-ghost btn-sm danger" data-act="del" data-id="${t.id}">Delete</button>`);
  }
  card.innerHTML = `
      <div class="card-head">
        ${compact ? '<span class="drag-handle" title="Drag to another column" aria-hidden="true">&#8942;&#8942;</span>' : ''}
        <span class="badge badge-${t.type}">${t.type === 'request' ? 'Request' : 'Problem'}</span>
        ${overdue ? '<span class="chip chip-overdue">Overdue</span>' : ''}
        ${updateTick(t)}
        <span class="card-id">#${t.id}</span>
      </div>

      <h3 class="card-title" data-act="open" data-id="${t.id}" title="${esc(t.description || '')}">${esc(t.title)}</h3>
      ${t.description ? `<p class="card-desc">${esc(t.description)}</p>` : ''}

      <div class="card-meta">
        <span class="meta" title="Branch">${esc(t.branch)}</span>
        <span class="meta meta-person" title="Requested / reported by">${avatar(t.requester)}${t.requester ? esc(t.requester) : 'Unassigned'}</span>
        <span class="meta due ${due.cls}" title="${due.title}">${due.text}</span>
      </div>

      ${t.resolution_note
        ? `<div class="card-note"><strong>${NOTE_LABEL[t.type]}:</strong> ${esc(t.resolution_note)}</div>`
        : ''}

      <div class="card-foot">
        <label class="card-status">Status ${statusControl(t)}</label>
        <div class="card-actions">${actions.join('')}</div>
      </div>`;
  return card;
}

function renderBoard(animate) {
  for (const col of COLUMNS) {
    const bodyEl = document.querySelector(`.column-body[data-column="${col}"]`);
    bodyEl.innerHTML = '';
    const inCol = tasks.filter((t) => columnOf(t) === col);
    const countEl = document.querySelector(`.col-count[data-count="${col}"]`);
    countEl.textContent = inCol.length;
    // "N new" pill beside the column count
    let pill = countEl.parentElement.querySelector('.col-new');
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'col-new';
      countEl.before(pill);
    }
    const newCount = inCol.filter(hasNewUpdate).length;
    pill.textContent = `${newCount} new`;
    pill.title = `${newCount} ticket${newCount === 1 ? '' : 's'} with updates you have not opened`;
    pill.classList.toggle('hidden', !newCount);
    if (!inCol.length) {
      const ph = document.createElement('p');
      ph.className = 'col-empty';
      ph.textContent = 'Drop a ticket here';
      bodyEl.appendChild(ph);
      continue;
    }
    inCol.forEach((t, i) => {
      const card = cardElement(t, true);
      if (animate) { card.classList.add('enter'); card.style.setProperty('--i', i); }
      if (t.id === justMovedId) card.classList.add('just-moved');
      bodyEl.appendChild(card);
    });
  }
}

function renderTable(animate) {
  body.innerHTML = '';
  tasks.forEach((t, i) => {
    const overdue = isOverdue(t);
    const done = isClosed(t);
    const tr = document.createElement('tr');
    if (animate) { tr.classList.add('enter'); tr.style.setProperty('--i', Math.min(i, 20)); }
    if (overdue) tr.classList.add('overdue');
    if (done) tr.classList.add('done');
    if (t.status === CANCELLED) tr.classList.add('cancelled');
    if (hasNewUpdate(t)) tr.classList.add('has-update');

    tr.innerHTML = `
      <td><span class="badge badge-${t.type}">${t.type === 'request' ? 'Request' : 'Problem'}</span></td>
      <td class="cell-title">${hasNewUpdate(t) ? `<div class="cell-flag">${updateTick(t)}</div>` : ''}<span data-act="open" data-id="${t.id}" class="link">${esc(t.title)}</span>
        ${t.description ? `<div class="cell-desc">${esc(t.description)}</div>` : ''}
      </td>
      <td>${esc(t.branch)}</td>
      <td>${t.requester ? `<span class="cell-person">${avatar(t.requester)}${esc(t.requester)}</span>` : '<span class="muted">-</span>'}</td>
      <td class="due ${overdue ? 'is-overdue' : ''}">${t.due_date ? fmtDate(t.due_date) : '<span class="muted">-</span>'}
        ${t.due_date && !done ? `<div class="cell-desc">${dueInfo(t).text}</div>` : ''}</td>
      <td>${statusControl(t)}</td>
      <td class="cell-notes">${t.resolution_note ? esc(t.resolution_note) : '<span class="muted">-</span>'}
        <div class="cell-desc">${t.comment_count || 0} comment${(t.comment_count || 0) === 1 ? '' : 's'}</div></td>
      <td class="cell-actions">
        <button class="btn btn-ghost btn-sm" data-act="open" data-id="${t.id}">Open</button>
        <button class="btn btn-ghost btn-sm" data-act="edit" data-id="${t.id}">Edit</button>
        <button class="btn btn-ghost btn-sm danger" data-act="del" data-id="${t.id}">Delete</button>
      </td>`;
    body.appendChild(tr);
  });
}

function statusControl(t) {
  // Always list the ticket's whole status flow, on the board and the table, so
  // every status stays reachable. Choosing one that lives in another column
  // moves the card there when the list reloads.
  const opts = STATUSES[t.type]
    .map((s) => `<option value="${s}" ${s === t.status ? 'selected' : ''}>${s}</option>`)
    .join('');
  const cls = t.status === DONE[t.type] ? 'status-select status-final'
    : t.status === CANCELLED ? 'status-select status-cancelled' : 'status-select';
  return `<select class="${cls}" data-act="status" data-id="${t.id}">${opts}</select>`;
}

/* ---------------------------------------------------------------- modal --- */
function modalHeading() {
  const label = currentType === 'problem' ? 'problem' : 'request';
  $('modalTitle').textContent = `${$('taskId').value ? 'Edit' : 'New'} ${label}`;
}

function setType(type) {
  currentType = type;
  document.querySelectorAll('.type-toggle .seg').forEach((b) =>
    b.classList.toggle('active', b.dataset.type === type));
  const keep = $('inStatus').value;
  $('inStatus').innerHTML = STATUSES[type]
    .map((s) => `<option value="${s}">${s}</option>`)
    .join('');
  if (keep && STATUSES[type].includes(keep)) $('inStatus').value = keep;
  $('noteLabel').textContent = NOTE_LABEL[type];
  $('inDescription').placeholder = type === 'problem'
    ? 'What is happening? Affected users/systems...'
    : 'What is being requested?';
  modalHeading();
}

function openModal(type, task = null) {
  $('mailHint').classList.add('hidden');
  $('modal').classList.remove('hidden');
  $('formError').textContent = '';
  $('taskId').value = task ? task.id : '';
  setType(task ? task.type : type);

  $('inTitle').value = task?.title || '';
  $('inDescription').value = task?.description || '';
  $('inBranch').value = task?.branch || '';
  $('inRequester').value = task?.requester || '';
  $('inDue').value = task?.due_date || '';
  $('inStatus').value = task?.status || STATUSES[currentType][0];
  $('inNote').value = task?.resolution_note || '';
  setTimeout(() => $('inTitle').focus(), 30);
}

function closeModal() { $('modal').classList.add('hidden'); }

/* ------------------------------------------------------- add from email --- */
const MAIL_HINT = {
  yes: 'Filled in from the email. Please check it, then save.',
  unsure: 'Not sure this email is a task. Save it only if it is.',
  no: 'This does not look like an IT task. Save it only if it is.',
};

function openMail() {
  $('inMail').value = '';
  $('mailError').textContent = '';
  $('mailModal').classList.remove('hidden');
  setTimeout(() => $('inMail').focus(), 30);
}

function closeMail() { $('mailModal').classList.add('hidden'); }

async function readMail(e) {
  e.preventDefault();
  const text = $('inMail').value.trim();
  if (!text) { $('mailError').textContent = 'Paste the email text first.'; return; }
  $('mailError').textContent = '';
  $('btnReadMail').disabled = true;
  try {
    const s = await api('/api/parse-email', { method: 'POST', body: JSON.stringify({ text }) });
    if (!s || $('mailModal').classList.contains('hidden')) return;   // closed meanwhile
    closeMail();
    openModal(s.type, { ...s, id: '' });      // no id: saving creates a new ticket
    $('mailHint').textContent = MAIL_HINT[s.decision] + (s.branch ? '' : ' Choose the branch: the email does not say it clearly.');
    $('mailHint').classList.toggle('is-warn', s.decision !== 'yes' || !s.branch);
    $('mailHint').classList.remove('hidden');
  } catch (err) {
    $('mailError').textContent = err.message;
  } finally {
    $('btnReadMail').disabled = false;
  }
}

/* ------------------------------------------------------- ticket details --- */
let detailId = null;
let detailPrevSeen = '';        // what this browser had seen before opening
const ownComments = new Set();  // comments posted from here are never "new"

function fmtStamp(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
    + ' at ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

function openDetail(id) {
  const t = tasks.find((x) => x.id === Number(id));
  if (!t) return;
  detailId = t.id;
  const overdue = isOverdue(t);
  detailPrevSeen = (seen && seen[t.id]) || '';
  if (hasNewUpdate(t)) {
    // let the badge fade out, then redraw without it
    document.querySelectorAll(`[data-update-id="${t.id}"]`).forEach((b) => {
      b.classList.add('is-leaving');
      const card = b.closest('.card, tr');
      if (card) card.classList.add('update-clearing');
    });
    markSeen(t.id, t.last_comment_at);
    setTimeout(render, 380);
  } else {
    detailPrevSeen = '￿';  // nothing unread: highlight no comments
  }

  $('detailModal').classList.remove('hidden');
  $('detailTitle').textContent = `#${t.id} ${t.title}`;
  $('detailMeta').innerHTML = `
    <span class="badge badge-${t.type}">${t.type === 'request' ? 'Request' : 'Problem'}</span>
    <span class="meta">${esc(t.branch)}</span>
    <span class="meta meta-person">${avatar(t.requester)}${t.requester ? esc(t.requester) : 'Unassigned'}</span>
    <span class="meta due ${dueInfo(t).cls}" title="${dueInfo(t).title}">${dueInfo(t).text}</span>
    <span class="meta">Status: <strong>${esc(t.status)}</strong></span>`;
  $('detailDesc').textContent = t.description || 'No description given.';

  const note = $('detailNote');
  note.classList.toggle('hidden', !t.resolution_note);
  if (t.resolution_note) {
    note.innerHTML = `<strong>${NOTE_LABEL[t.type]}:</strong> ${esc(t.resolution_note)}`;
  }

  $('inComment').value = '';
  $('commentError').textContent = '';
  loadComments();
  setTimeout(() => $('inComment').focus(), 40);
}

function closeDetail() { $('detailModal').classList.add('hidden'); detailId = null; }

async function loadComments() {
  if (!detailId) return;
  try {
    renderComments((await api(`/api/tasks/${detailId}/comments`)) || []);
  } catch (e) {
    $('commentError').textContent = e.message;
  }
}

function renderComments(list) {
  // anything shown here (including your own new comment) counts as seen
  if (detailId && list.length) {
    markSeen(detailId, list.reduce((m, c) => (c.created_at > m ? c.created_at : m), ''));
  }
  $('commentCount').textContent = `(${list.length})`;
  $('commentList').innerHTML = list.length
    ? list.map((c) => {
        const isNew = c.created_at > detailPrevSeen && !ownComments.has(c.id);
        return `
        <div class="comment${isNew ? ' comment-new' : ''}">
          <p class="comment-body">${esc(c.body).replace(/\n/g, '<br>')}</p>
          <div class="comment-stamp">
            <span>${isNew ? '<span class="comment-new-tag">New</span>' : ''}${fmtStamp(c.created_at)}</span>
            <button type="button" class="comment-del" data-cid="${c.id}">Remove</button>
          </div>
        </div>`;
      }).join('')
    : '<p class="muted">No comments yet — the team will see updates posted here.</p>';
}

async function postComment(e) {
  e.preventDefault();
  if (!detailId) return;
  const body = $('inComment').value.trim();
  if (!body) { $('commentError').textContent = 'Write something first.'; return; }
  $('commentError').textContent = '';
  try {
    const posted = await api(`/api/tasks/${detailId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    });
    if (posted) ownComments.add(posted.id);
    $('inComment').value = '';
    await loadComments();
    load();          // refresh the comment counts on the cards / table
  } catch (err) {
    $('commentError').textContent = err.message;
  }
}

async function deleteComment(cid) {
  if (!confirm('Remove this comment?')) return;
  try {
    await api(`/api/comments/${cid}`, { method: 'DELETE' });
    await loadComments();
    load();
  } catch (err) {
    toast(err.message, true);
  }
}

async function save(e) {
  e.preventDefault();
  const id = $('taskId').value;
  const payload = {
    type: currentType,
    title: $('inTitle').value.trim(),
    description: $('inDescription').value.trim(),
    branch: $('inBranch').value,
    requester: $('inRequester').value.trim(),
    due_date: $('inDue').value || null,
    status: $('inStatus').value,
    resolution_note: $('inNote').value.trim(),
  };
  if (!payload.title || !payload.branch) {
    $('formError').textContent = 'Title and branch are required.';
    return;
  }
  if (payload.status === DONE[payload.type] && !payload.resolution_note) {
    $('formError').textContent = `Please fill in ${NOTE_LABEL[payload.type].toLowerCase()}: how was it done?`;
    $('inNote').focus();
    return;
  }
  try {
    if (id) {
      await api(`/api/tasks/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      toast('Task updated');
    } else {
      await api('/api/tasks', { method: 'POST', body: JSON.stringify(payload) });
      toast(`${payload.type === 'problem' ? 'Problem' : 'Request'} added`);
    }
    closeModal();
    load();
  } catch (err) {
    $('formError').textContent = err.message;
  }
}

/* ------------------------------------------------------------- actions ---- */
// Moving a ticket to Delivered / Resolved first asks how it was done.
let donePending = null;   // { task, status }

function askHowDone(t, status) {
  donePending = { task: t, status };
  $('doneTitle').textContent = t.type === 'problem' ? 'How was it resolved?' : 'How was it delivered?';
  $('doneTicket').textContent = `#${t.id} ${t.title}`;
  $('doneLabel').innerHTML = `${NOTE_LABEL[t.type]} <span class="req">*</span>`;
  $('inDoneNote').value = t.resolution_note || '';
  $('doneError').textContent = '';
  $('doneModal').classList.remove('hidden');
  setTimeout(() => $('inDoneNote').focus(), 30);
}

function cancelDone() {
  if (!donePending) return;
  donePending = null;
  $('doneModal').classList.add('hidden');
  render();   // put the dropdown / card back where it was
}

async function submitDone(e) {
  e.preventDefault();
  if (!donePending) return;
  const note = $('inDoneNote').value.trim();
  if (!note) { $('doneError').textContent = 'Please describe how it was done.'; return; }
  const { task, status } = donePending;
  donePending = null;
  $('doneModal').classList.add('hidden');
  await changeStatus(task.id, status, note);
}

async function changeStatus(id, status, note) {
  const t = tasks.find((x) => x.id === Number(id));
  if (!t) return;
  if (status === DONE[t.type] && t.status !== status && note === undefined) {
    askHowDone(t, status);
    return;
  }
  try {
    await api(`/api/tasks/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ ...t, status, ...(note !== undefined ? { resolution_note: note } : {}) }),
    });
    justMovedId = t.id;
    toast(`Moved to "${status}"`);
    load();
  } catch (err) {
    toast(err.message, true);
    load();
  }
}

async function removeTask(id) {
  const t = tasks.find((x) => x.id === Number(id));
  if (!t || !confirm(`Delete this ${t.type}: "${t.title}"?`)) return;
  try {
    await api(`/api/tasks/${id}`, { method: 'DELETE' });
    toast('Task deleted');
    load();
  } catch (err) {
    toast(err.message, true);
  }
}

/* ------------------------------------------------------------- wiring ----- */
$('btnNewRequest').onclick = () => openModal('request');
$('btnNewProblem').onclick = () => openModal('problem');
$('btnFromEmail').onclick = openMail;
$('mailForm').onsubmit = readMail;
$('mailClose').onclick = closeMail;
$('mailCancel').onclick = closeMail;
$('modalClose').onclick = closeModal;
$('btnCancel').onclick = closeModal;
$('taskForm').onsubmit = save;
$('modal').onclick = (e) => { if (e.target === $('modal')) closeModal(); };
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  closeModal();
  closeMail();
  closeDetail();
  cancelDone();
});

$('doneForm').onsubmit = submitDone;
$('doneClose').onclick = cancelDone;
$('doneCancel').onclick = cancelDone;
$('doneModal').onclick = (e) => { if (e.target === $('doneModal')) cancelDone(); };
$('inDoneNote').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    $('doneForm').requestSubmit();
  }
});

document.querySelectorAll('.type-toggle .seg').forEach((b) => { b.onclick = () => setType(b.dataset.type); });

const wrap = document.querySelector('.content-wrap');
wrap.onclick = (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const task = tasks.find((t) => t.id === Number(el.dataset.id));
  if (el.dataset.act === 'open') openDetail(el.dataset.id);
  if (el.dataset.act === 'edit') openModal(task ? task.type : currentType, task);
  if (el.dataset.act === 'del') removeTask(el.dataset.id);
};
wrap.onchange = (e) => {
  if (e.target.dataset.act === 'status') changeStatus(e.target.dataset.id, e.target.value);
};

/* ------------------------------------------------------ board drag & drop - */
function columnBodies() {
  return document.querySelectorAll('.column-body');
}

function clearDropTargets() {
  columnBodies().forEach((b) => b.classList.remove('drag-over'));
}

$('board').addEventListener('dragstart', (e) => {
  const card = e.target.closest('.board-card');
  if (!card) return;
  // a previous drag that never fired dragend must not leak into this one
  dragId = null;
  clearDropTargets();
  dragId = Number(card.dataset.id);
  card.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', card.dataset.id);   // needed by Firefox
});

$('board').addEventListener('dragend', () => {
  const card = dragId && document.querySelector(`.board-card[data-id="${dragId}"]`);
  if (card) card.classList.remove('dragging');
  clearDropTargets();
  dragId = null;
});

columnBodies().forEach((zone) => {
  zone.addEventListener('dragover', (e) => {
    if (dragId === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    zone.classList.add('drag-over');
  });
  zone.addEventListener('dragleave', (e) => {
    if (!zone.contains(e.relatedTarget)) zone.classList.remove('drag-over');
  });
  zone.addEventListener('drop', async (e) => {
    e.preventDefault();
    if (dragId === null) return;
    const t = tasks.find((x) => x.id === dragId);
    const targetCol = zone.dataset.column;
    clearDropTargets();
    if (!t || columnOf(t) === targetCol) return;
    await changeStatus(t.id, COLUMN_STATUSES[t.type][targetCol][0]);
  });
});

function setView(next) {
  view = next;
  sessionStorage.setItem('itView', next);
  $('viewBoard').classList.toggle('active', view === 'board');
  $('viewTable').classList.toggle('active', view === 'table');
  render();
}
$('viewBoard').onclick = () => setView('board');
$('viewTable').onclick = () => setView('table');

/* detail modal wiring */
$('detailClose').onclick = closeDetail;
$('commentForm').onsubmit = postComment;
$('btnDetailEdit').onclick = () => {
  const task = tasks.find((t) => t.id === detailId);
  closeDetail();
  if (task) openModal(task.type, task);
};
$('commentList').onclick = (e) => {
  const btn = e.target.closest('[data-cid]');
  if (btn) deleteComment(btn.dataset.cid);
};
$('detailModal').onclick = (e) => { if (e.target === $('detailModal')) closeDetail(); };

['fType', 'fBranch', 'fStatus', 'fOverdue'].forEach((id) => { $(id).onchange = load; });
let searchTimer;
$('fSearch').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(load, 250); };

$('btnClear').onclick = () => {
  $('fSearch').value = '';
  $('fType').value = '';
  $('fBranch').value = '';
  $('fStatus').value = '';
  $('fOverdue').checked = false;
  updatesOnly = false;
  load();
};

/* ---------------------------------------------------------- dark mode ----- */
function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}
function syncThemeButton() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  const label = `Switch to ${next} mode`;
  $('themeToggle').title = `${label} (D)`;
  $('themeToggle').setAttribute('aria-label', label);
}
function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  const root = document.documentElement;
  root.classList.add('theme-anim');            // fade colours instead of snapping
  root.setAttribute('data-theme', next);
  try { localStorage.setItem('itTheme', next); } catch (e) { /* storage blocked */ }
  syncThemeButton();
  clearTimeout(toggleTheme._t);
  toggleTheme._t = setTimeout(() => root.classList.remove('theme-anim'), 450);
}
$('themeToggle').onclick = toggleTheme;
syncThemeButton();

/* ------------------------------------------------ stats & shortcuts ------- */
$('statOverdueBtn').onclick = () => {
  $('fOverdue').checked = !$('fOverdue').checked;
  render();
};
$('statUpdatesBtn').onclick = () => {
  updatesOnly = !updatesOnly;
  render();
  if (updatesOnly && !tasks.length) toast('No new updates right now');
};

// Ctrl+Enter posts a comment
$('inComment').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    $('commentForm').requestSubmit();
  }
});

// keyboard shortcuts when nothing is being typed and no window is open
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const typing = e.target.closest('input, textarea, select, [contenteditable]');
  const modalOpen = ['modal', 'mailModal', 'detailModal', 'doneModal'].some((m) => !$(m).classList.contains('hidden'));
  if (typing || modalOpen) return;
  const k = e.key.toLowerCase();
  if (k === '/') { e.preventDefault(); $('fSearch').focus(); $('fSearch').select(); }
  else if (k === 'r') { e.preventDefault(); openModal('request'); }
  else if (k === 'p') { e.preventDefault(); openModal('problem'); }
  else if (k === 'e') { e.preventDefault(); openMail(); }
  else if (k === 'b') setView('board');
  else if (k === 't') setView('table');
  else if (k === 'd') toggleTheme();
  else if (k === 'n') { e.preventDefault(); toggleNotifPanel(); }
});

// soft shadow under the header once the page scrolls
const topbar = document.querySelector('.topbar');
window.addEventListener('scroll', () => {
  topbar.classList.toggle('scrolled', window.scrollY > 4);
}, { passive: true });

// Draw the board / table with the remembered view, then fetch the tickets.
setView(view);
load();

// Pick up teammates' new updates every 30s, but never mid-drag, while a status
// dropdown is open, or while the page is in a background tab.
function boardIsBusy() {
  return dragId !== null ||
    (document.activeElement && document.activeElement.matches('.status-select'));
}
setInterval(() => {
  if (document.hidden || boardIsBusy()) return;
  load();
}, 30000);

/* -------------------------------------------------------- notifications --- */
// Every change (new ticket, edit, status move, delete, comment) is logged on
// the server. Each open dashboard polls for changes made by OTHER browsers and
// shows them as a toast, in the bell list and, if allowed, as a desktop alert.
const NOTIF_SEEN_KEY = 'itNotifSeen';
const NOTIF_POLL_MS = 8000;
const BASE_TITLE = document.title;
let notifItems = [];       // newest first
let notifCursor = 0;       // highest activity id already fetched
let notifSeen = Number(stored(NOTIF_SEEN_KEY, '')) || null;

const NOTIF_ICON = { created: '+', status: '→', updated: '✎', deleted: '×', comment: '💬' };

function notifActor(n) { return n.mine ? 'You' : (n.actor_name || 'A teammate'); }

// your own changes are listed but never count as unread
function isUnread(n) { return !n.mine && n.id > (notifSeen || 0); }
function unreadCount() { return notifItems.filter(isUnread).length; }

function renderNotifs() {
  const unread = unreadCount();
  $('notifBadge').textContent = unread > 99 ? '99+' : unread;
  $('notifBadge').classList.toggle('hidden', !unread);
  $('notifBtn').classList.toggle('has-unread', unread > 0);
  $('notifBtn').title = unread ? `${unread} new notification${unread === 1 ? '' : 's'} (N)` : 'Notifications (N)';
  document.title = unread ? `(${unread}) ${BASE_TITLE}` : BASE_TITLE;

  $('notifList').innerHTML = notifItems.length
    ? notifItems.map((n) => `
        <li class="notif-item${isUnread(n) ? ' is-unread' : ''}${n.mine ? ' is-mine' : ''}" data-task="${n.task_id ?? ''}" data-kind="${esc(n.kind)}">
          ${n.actor_name && !n.mine ? avatar(n.actor_name) : `<span class="avatar is-empty" aria-hidden="true">${NOTIF_ICON[n.kind] || '•'}</span>`}
          <span class="notif-text"><strong>${esc(notifActor(n))}</strong> ${esc(n.message)}
            <span class="notif-time" title="${fmtStamp(n.created_at)}">${fmtAgo(n.created_at)}</span></span>
        </li>`).join('')
    : '<li class="notif-empty">No activity yet.</li>';

  const canAsk = 'Notification' in window && window.isSecureContext && Notification.permission === 'default';
  $('notifEnable').classList.toggle('hidden', !canAsk);
}

function markNotifsRead() {
  if (!notifItems.length) return;
  notifSeen = Math.max(notifSeen || 0, notifItems[0].id);
  store(NOTIF_SEEN_KEY, String(notifSeen));
  renderNotifs();
}

function toggleNotifPanel(force) {
  const panel = $('notifPanel');
  const open = force ?? panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !open);
  $('notifBtn').setAttribute('aria-expanded', String(open));
  if (open) {
    renderNotifs();          // refresh the "5m ago" times
    $('notifName').value = userName;
  } else {
    markNotifsRead();        // what was on screen counts as read once closed
  }
}

function announce(fresh) {
  // toast in the page
  const first = fresh[fresh.length - 1];
  toast(fresh.length === 1
    ? `${notifActor(first)} ${first.message}`
    : `${fresh.length} new updates from the team`, false, 'update');
  $('notifBtn').classList.remove('ring');
  void $('notifBtn').offsetWidth;
  $('notifBtn').classList.add('ring');

  // desktop alert when the tab is in the background
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(fresh.length === 1 ? 'IT Team Dashboard' : `${fresh.length} new updates`, {
      body: fresh.length === 1
        ? `${notifActor(first)} ${first.message}`
        : fresh.slice(-3).reverse().map((x) => `${notifActor(x)} ${x.message}`).join('\n'),
      icon: '/static/logo.png',
      tag: 'it-dashboard',
    });
    n.onclick = () => { window.focus(); n.close(); };
  }
}

let notifReady = false;
let notifBusy = false;
async function pollNotifs(initial = false) {
  if (notifBusy || (!initial && !notifReady)) return;
  notifBusy = true;
  try {
    const url = initial ? '/api/notifications?limit=30' : `/api/notifications?after=${notifCursor}&limit=50`;
    const res = await api(url);
    if (!res) return;
    const items = res.items;
    // a full page means more may be waiting: continue from the last one we got
    notifCursor = items.length === 50 ? items[items.length - 1].id : Math.max(notifCursor, res.latest);
    if (initial) {
      notifItems = items.slice().reverse();
      // first visit from this browser: the last 24 hours count as unread
      if (notifSeen === null) {
        const dayAgo = Date.now() - 86400000;
        notifSeen = items.filter((n) => new Date(n.created_at).getTime() < dayAgo)
          .reduce((m, n) => Math.max(m, n.id), 0);
        store(NOTIF_SEEN_KEY, String(notifSeen));
      }
      renderNotifs();
      notifReady = true;
      // opening the dashboard: show what changed since this person was last here
      const unread = unreadCount();
      if (unread) {
        toggleNotifPanel(true);
        toast(`${unread} update${unread === 1 ? '' : 's'} since your last visit`, false, 'update');
      }
      return;
    }
    if (!items.length) return;
    notifItems = items.slice().reverse().concat(notifItems).slice(0, 50);
    renderNotifs();
    const fresh = items.filter((n) => !n.mine);
    if (!fresh.length) return;
    announce(fresh);
    // bring the board and any open ticket up to date
    if (detailId && fresh.some((n) => n.task_id === detailId && n.kind === 'comment')) loadComments();
    if (!boardIsBusy()) load();
  } catch (e) {
    /* server briefly unreachable: try again next tick */
  } finally {
    notifBusy = false;
  }
}

async function openFromNotif(taskId) {
  if (!taskId) return;
  toggleNotifPanel(false);
  if (!tasks.some((t) => t.id === taskId)) {
    // the ticket is hidden by the current filters: fetch it directly
    try {
      const t = await api(`/api/tasks/${taskId}`);
      if (t) tasks.push(t);
    } catch (e) {
      toast('That ticket has been deleted', true);
      return;
    }
  }
  openDetail(taskId);
}

$('notifBtn').onclick = (e) => { e.stopPropagation(); toggleNotifPanel(); };
$('notifPanel').onclick = (e) => {
  e.stopPropagation();
  const li = e.target.closest('.notif-item');
  if (li && li.dataset.kind !== 'deleted') openFromNotif(Number(li.dataset.task));
};
document.addEventListener('click', () => {
  if (!$('notifPanel').classList.contains('hidden')) toggleNotifPanel(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('notifPanel').classList.contains('hidden')) toggleNotifPanel(false);
});
$('notifMarkRead').onclick = markNotifsRead;
$('notifName').oninput = () => {
  userName = $('notifName').value.trim();
  store('itUserName', userName);
};
$('notifEnable').onclick = async () => {
  try { await Notification.requestPermission(); } catch (e) { /* ignored */ }
  renderNotifs();
  if (Notification.permission === 'granted') toast('Desktop alerts are on');
};

pollNotifs(true);
setInterval(() => pollNotifs(notifReady ? false : true), NOTIF_POLL_MS);

import http from 'node:http';
import { validateTaskTitle } from './lib.mjs';

const port = Number(process.env.PORT || 4173);
const injectBug = process.env.INJECT_BUG === '1';
const injectedBugs = new Set(
  (process.env.INJECT_BUGS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
);
if (injectBug) {
  injectedBugs.add('api_500');
  injectedBugs.add('console_error');
}
const hasBug = (name) => injectedBugs.has(name);

let nextId = 1;
const tasks = [
  { id: nextId++, title: 'Review testing harness setup' },
];

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 64 * 1024) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function renderHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Sample Task Board</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 640px; margin: 2rem auto; padding: 0 1rem; color: #1e293b; }
    h1 { margin-bottom: 1rem; }
    form { display: flex; gap: 0.5rem; margin-bottom: 1rem; }
    input { flex: 1; padding: 0.5rem 0.75rem; font-size: 1rem; border: 1px solid #cbd5e1; border-radius: 6px; }
    button { padding: 0.5rem 1rem; font-size: 0.95rem; border: none; border-radius: 6px; background: #2563eb; color: #fff; cursor: pointer; }
    button.delete { background: #dc2626; padding: 0.25rem 0.6rem; font-size: 0.85rem; }
    ul { list-style: none; padding: 0; }
    li { display: flex; justify-content: space-between; align-items: center; padding: 0.6rem 0.75rem; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 0.5rem; }
    #error-banner { color: #b91c1c; min-height: 1.25rem; margin-bottom: 0.5rem; }
  </style>
</head>
<body>
  <header style="display:flex;justify-content:space-between;align-items:center;">
    <h1>Sample Task Board</h1>
    <nav><a id="help-link" href="/help">Help</a></nav>
  </header>
  <div id="error-banner" role="alert"></div>
  <form id="task-form">
    <input id="task-input" name="title" type="text" placeholder="Add a new task..." />
    <select id="priority-select" name="priority" aria-label="Priority">
      <option value="normal">Normal</option>
      <option value="high">High Priority</option>
      <option value="low">Low Priority</option>
    </select>
    <button id="add-task-btn" type="submit">Add Task</button>
  </form>
  <div id="async-status" aria-live="polite"></div>
  <ul id="task-list"></ul>
  <script>
    ${hasBug('console_error') ? 'console.error("Injected UI regression error");' : ''}
    const listEl = document.getElementById('task-list');
    const formEl = document.getElementById('task-form');
    const inputEl = document.getElementById('task-input');
    const priorityEl = document.getElementById('priority-select');
    const asyncStatusEl = document.getElementById('async-status');
    const errorEl = document.getElementById('error-banner');

    priorityEl.addEventListener('change', () => {
      asyncStatusEl.textContent = '';
      const chosen = priorityEl.value;
      setTimeout(() => {
        asyncStatusEl.textContent = 'Filter synced: ' + chosen;
      }, 300);
    });

    async function loadTasks() {
      const res = await fetch('/api/tasks');
      const data = await res.json();
      listEl.innerHTML = '';
      for (const task of data.tasks) {
        const li = document.createElement('li');
        li.dataset.taskId = String(task.id);
        const span = document.createElement('span');
        span.textContent = task.title;
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'delete';
        delBtn.textContent = 'Delete';
        delBtn.dataset.testid = 'delete-task-' + task.id;
        delBtn.addEventListener('click', async () => {
          errorEl.textContent = '';
          const res = await fetch('/api/tasks/' + task.id, { method: 'DELETE' });
          if (!res.ok) {
            const errData = await res.json().catch(() => ({ error: 'Failed to delete task' }));
            errorEl.textContent = errData.error || 'Failed to delete task';
            return;
          }
          await loadTasks();
        });
        li.appendChild(span);
        li.appendChild(delBtn);
        listEl.appendChild(li);
      }
    }

    formEl.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      errorEl.textContent = '';
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: inputEl.value }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({ error: 'Request failed' }));
        errorEl.textContent = errData.error || 'Request failed';
        return;
      }
      inputEl.value = '';
      await loadTasks();
    });

    loadTasks();
  </script>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
  console.log(`${req.method} ${url.pathname}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { status: 'ok', tasksCount: tasks.length });
  }

  if (req.method === 'GET' && url.pathname === '/') {
    const html = renderHtml();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/help') {
    if (hasBug('broken_link')) {
      return sendJson(res, 404, { error: 'Not found' });
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Help - Sample Task Board</title></head><body><h1>Help</h1><p>Add, prioritize, and delete tasks from the board.</p><a href="/">Back to Sample Task Board</a></body></html>',
    );
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/tasks') {
    return sendJson(res, 200, { tasks });
  }

  if (req.method === 'POST' && url.pathname === '/api/tasks') {
    try {
      const raw = await readBody(req);
      let body;
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        if (hasBug('api_500')) {
          return sendJson(res, 500, { error: 'Unhandled JSON parse crash' });
        }
        return sendJson(res, 400, { error: 'Invalid JSON payload' });
      }

      const check = validateTaskTitle(body?.title);
      if (!check.ok) {
        if (hasBug('api_500')) {
          return sendJson(res, 500, { error: 'Injected server crash on invalid title' });
        }
        return sendJson(res, 400, { error: check.error });
      }

      const task = { id: nextId++, title: check.value };
      tasks.push(task);
      return sendJson(res, 201, { task });
    } catch (err) {
      return sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal error' });
    }
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/api/tasks/')) {
    if (hasBug('delete_broken')) {
      return sendJson(res, 500, { error: 'Injected server crash on task deletion' });
    }
    const id = Number(url.pathname.slice('/api/tasks/'.length));
    const idx = tasks.findIndex((t) => t.id === id);
    if (idx === -1) {
      return sendJson(res, 404, { error: 'Task not found' });
    }
    tasks.splice(idx, 1);
    res.writeHead(204);
    res.end();
    return;
  }

  return sendJson(res, 404, { error: 'Not found' });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`sample-app listening on http://127.0.0.1:${port}`);
});

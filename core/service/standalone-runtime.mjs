// The only standalone host shim. The board itself remains lib/client.js.
import React from 'react';
import * as ReactDOM from 'react-dom';
import { createRoot } from 'react-dom/client';
let renderBoard;
let root;
// useSyncExternalStore requires referentially stable snapshots, including when empty.
const emptySnapshot = Object.freeze({ items: [], byId: {} });
const emptyFace = { getSnapshot: () => emptySnapshot, subscribe: () => () => {} };
const ctx = {
  standalone: true,
  sessions: { list: emptyFace },
  get: () => undefined,
  inject: () => {},
  effect: fn => fn(),
  slots: {
    inject: (name, fn) => name === 'conversation.view' ? fn() : undefined,
    register: (spec, render) => { if (spec.name === 'conversation.view') renderBoard = render; },
  },
};
window.__ModuleLoader__ = { load({ factory }) {
  const plugin = factory(name => {
    if (name === 'react') return React;
    if (name === 'react-dom') return ReactDOM;
    throw new Error('Optional DSH module unavailable in standalone');
  });
  plugin.apply(ctx);
} };
async function mount() {
  const state = await fetch('/api/session').then(r => r.json());
  document.getElementById('login').hidden = state.authenticated;
  document.getElementById('app').hidden = !state.authenticated;
  if (state.authenticated && renderBoard) {
    root ??= createRoot(document.getElementById('app'));
    root.render(renderBoard({}));
  }
}
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const input = document.getElementById('token');
    const token = input.value;
    input.value = '';
    const response = await fetch('/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    document.getElementById('login-error').textContent = response.ok ? '' : '登录失败 / Login failed';
    if (response.ok) await mount();
  });
  document.getElementById('lock').addEventListener('click', async () => {
    await fetch('/api/session', { method: 'DELETE' });
    root?.unmount(); root = null; await mount();
  });
  mount().catch(() => { document.getElementById('login-error').textContent = '连接失败 / Connection failed'; });
});

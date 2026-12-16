// ==UserScript==
// @name         Deals Watch
// @namespace    https://github.com/4scienceherm
// @version      1.0.0
// @description  On Amazon product pages, adds a button that puts the item on your watch list at deals.crandall.cc (LAN or Tailscale only). Shows whether it is already watched, with its tracked price, and lets you remove it.
// @author       Hermes
// @match        *://www.amazon.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      deals.crandall.cc
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/4scienceherm/userscripts/main/deals-watch.user.js
// @downloadURL  https://raw.githubusercontent.com/4scienceherm/userscripts/main/deals-watch.user.js
// ==/UserScript==

(function () {
  'use strict';
  if (window.top !== window.self) return;

  const LOG = (...a) => console.log('[Deals Watch]', ...a);
  const BASE_DEFAULT = 'https://deals.crandall.cc';
  const base = () => String(GM_getValue('base', BASE_DEFAULT)).replace(/\/+$/, '');
  const HEADERS = { 'Content-Type': 'application/json', 'X-Deals-Client': '1' };

  GM_registerMenuCommand('Deals Watch: set server URL', () => {
    const v = prompt('Deals server URL (LAN/Tailscale only):', base());
    if (v && /^https?:\/\/[^\s/]+/.test(v)) { GM_setValue('base', v.replace(/\/+$/, '')); location.reload(); }
  });
  GM_registerMenuCommand('Deals Watch: open my list', () => window.open(base() + '/mine.html', '_blank'));

  function getAsin() {
    const m = location.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|product)\/([A-Za-z0-9]{10})(?:[/?]|$)/);
    if (m) return m[1].toUpperCase();
    const i = document.querySelector('#ASIN, input[name="ASIN"]');
    if (i && /^[A-Za-z0-9]{10}$/.test(i.value)) return i.value.toUpperCase();
    return null;
  }

  function api(method, path, body) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method, url: base() + path, headers: HEADERS, data: body ? JSON.stringify(body) : undefined, timeout: 60000,
        onload: (r) => { let j = null; try { j = JSON.parse(r.responseText); } catch (e) { /* ignore */ } resolve({ status: r.status, json: j }); },
        onerror: () => reject(new Error('unreachable')), ontimeout: () => reject(new Error('timeout')),
      });
    });
  }

  const usd = (c) => (c == null ? '-' : '$' + (c / 100).toFixed(2));

  function makeBox() {
    const box = document.createElement('div');
    box.id = 'deals-watch-box';
    box.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483000;background:#fff;color:#111;border:1px solid #c9c4b8;border-radius:10px;padding:8px 10px;font:13px/1.3 system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.25);max-width:280px';
    document.body.appendChild(box);
    return box;
  }

  function btn(label, onclick, primary) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'cursor:pointer;border:0;border-radius:6px;padding:6px 10px;font-weight:600;margin-right:6px;' +
      (primary ? 'background:#b4531c;color:#fff' : 'background:#e7e3d9;color:#333');
    b.addEventListener('click', onclick);
    return b;
  }

  function render(box, state) {
    box.textContent = '';
    const line = (t, css) => { const d = document.createElement('div'); d.textContent = t; if (css) d.style.cssText = css; box.appendChild(d); return d; };
    const asin = state.asin;
    line('Deals Watch', 'font-weight:700;margin-bottom:4px');
    if (state.msg) line(state.msg, state.bad ? 'color:#b42318;margin-bottom:4px' : 'color:#555;margin-bottom:4px');
    const row = document.createElement('div');
    if (state.item) {
      const it = state.item;
      line('On your list' + (it.price != null ? ' - ' + usd(it.price) : '') + (it.low != null ? ' (low ' + usd(it.low) + ')' : ''), 'color:#1a7f37;font-weight:600;margin-bottom:6px');
      row.appendChild(btn('Remove', async () => {
        render(box, { asin, msg: 'Removing...', item: it });
        try { const r = await api('DELETE', '/api/watch/' + asin); render(box, { asin, msg: r.status === 200 ? 'Removed.' : 'Could not remove.', bad: r.status !== 200 }); }
        catch (e) { render(box, { asin, msg: 'Cannot reach deals.crandall.cc (LAN/Tailscale only).', bad: true, item: it }); }
      }, false));
      row.appendChild(btn('Open list', () => window.open(base() + '/mine.html', '_blank'), false));
    } else if (!state.noAdd) {
      const t = document.createElement('input');
      t.placeholder = 'Target $ (optional)'; t.inputMode = 'decimal';
      t.style.cssText = 'width:120px;padding:5px;margin-right:6px;border:1px solid #c9c4b8;border-radius:6px';
      row.appendChild(t);
      row.appendChild(btn('Add to watch list', async () => {
        const tv = t.value.trim();
        render(box, { asin, msg: 'Adding...', noAdd: true });
        try {
          const r = await api('POST', '/api/watch', { input: asin, target: tv || null, source: 'userscript' });
          if (r.status === 200 && r.json) render(box, { asin, item: r.json, msg: r.json.already ? 'Already on your list.' : 'Added.' });
          else render(box, { asin, msg: (r.json && r.json.error) || 'Could not add (HTTP ' + r.status + ').', bad: true });
        } catch (e) { render(box, { asin, msg: 'Cannot reach deals.crandall.cc (LAN/Tailscale only).', bad: true }); }
      }, true));
    }
    box.appendChild(row);
  }

  async function init() {
    const asin = getAsin();
    LOG('asin', asin);
    if (!asin) return; // not a product page
    const box = makeBox();
    render(box, { asin, msg: 'Checking...', noAdd: true });
    try {
      const r = await api('GET', '/api/watch/' + asin);
      if (r.status === 200 && r.json) render(box, { asin, item: r.json });
      else if (r.status === 404) render(box, { asin });
      else render(box, { asin, msg: 'Deals service answered HTTP ' + r.status + '.', bad: true });
    } catch (e) {
      LOG('unreachable', e);
      render(box, { asin, msg: 'Cannot reach deals.crandall.cc (LAN/Tailscale only).', bad: true });
    }
  }

  try { init(); } catch (e) { LOG('error', e); }
})();

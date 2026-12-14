// ==UserScript==
// @name         Amazon Deal Helper
// @namespace    https://github.com/4scienceherm
// @version      1.1.0
// @description  On Amazon product pages, shows CamelCamelCamel lowest/highest price next to the price with a verdict (same data the Camelizer extension uses). On search pages, hides Sponsored results.
// @author       Hermes
// @match        *://www.amazon.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      izer.camelcamelcamel.com
// @connect      camelcamelcamel.com
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/4scienceherm/userscripts/main/amazon-deal-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/4scienceherm/userscripts/main/amazon-deal-helper.user.js
// ==/UserScript==

(function () {
  'use strict';

  const CACHE_MS = 12 * 60 * 60 * 1000;
  const money = (s) => {
    const m = String(s || '').replace(/,/g, '').match(/\$\s*([0-9]+(?:\.[0-9]{1,2})?)/);
    return m ? parseFloat(m[1]) : null;
  };
  const fmt = (n) => (n == null ? 'n/a' : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

  // ---------- settings ----------
  let hideSponsored = GM_getValue('hideSponsored', true);
  GM_registerMenuCommand('Toggle hiding Sponsored results (now ' + (hideSponsored ? 'on' : 'off') + ')', () => {
    GM_setValue('hideSponsored', !hideSponsored);
    location.reload();
  });

  // ---------- search pages: hide Sponsored ----------
  function hideSponsoredResults() {
    if (!hideSponsored) return;
    document.querySelectorAll('div[data-component-type="s-search-result"], div.AdHolder').forEach((el) => {
      if (el.dataset.adhChecked) return;
      el.dataset.adhChecked = '1';
      const sponsored =
        el.classList.contains('AdHolder') ||
        el.querySelector('.puis-sponsored-label-text, .s-sponsored-label-info-icon, [aria-label="Sponsored"]') ||
        /^\s*Sponsored\s*$/m.test((el.querySelector('.a-row.a-spacing-micro, .puis-label-popover-default') || {}).textContent || '');
      if (sponsored) el.style.display = 'none';
    });
  }

  // ---------- product pages: price history ----------
  function getAsin() {
    const m = location.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})/);
    if (m) return m[1];
    const i = document.querySelector('#ASIN, input[name="ASIN"]');
    return i && /^[A-Z0-9]{10}$/.test(i.value) ? i.value : null;
  }

  function currentPrice() {
    const sels = [
      '#corePriceDisplay_desktop_feature_div .a-price:not(.a-text-price) .a-offscreen',
      '#corePrice_feature_div .a-price:not(.a-text-price) .a-offscreen',
      '#apex_desktop .a-price:not(.a-text-price) .a-offscreen',
      '#price_inside_buybox',
      '#priceblock_ourprice',
      '#priceblock_dealprice',
      '#newBuyBoxPrice',
    ];
    for (const s of sels) {
      const el = document.querySelector(s);
      const v = el && money(el.textContent);
      if (v) return v;
    }
    return null;
  }

  // Same JSON endpoint the Camelizer extension uses. Prices are in cents.
  function parseCamel(txt) {
    const j = JSON.parse(txt);
    if (!j || !j.asin) return null;
    const out = {};
    const map = { amazon: 'price_amazon', new: 'price_new' };
    for (const [k, f] of Object.entries(map)) {
      const lo = j.lowest_pricing && j.lowest_pricing[f];
      const hi = j.highest_pricing && j.highest_pricing[f];
      if (!lo) continue;
      out[k] = {
        low: { price: lo.price / 100, date: lo.created_at || '' },
        high: { price: hi ? hi.price / 100 : null, date: hi ? hi.created_at || '' : '' },
        current: j.prices && j.prices[f] ? j.prices[f] / 100 : null,
        avg: null,
      };
    }
    return out;
  }

  function fetchCamel(asin) {
    const key = 'camel2_' + asin;
    const cached = GM_getValue(key, null);
    if (cached && Date.now() - cached.t < CACHE_MS) return Promise.resolve(cached.d);
    return new Promise((resolve) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url: 'https://izer.camelcamelcamel.com/chromelizer/' + asin + '?locale=US&ver=5&url=' + encodeURIComponent(location.origin + '/dp/' + asin),
        timeout: 20000,
        onload: (r) => {
          if (r.status !== 200) return resolve(null);
          let d;
          try { d = parseCamel(r.responseText); } catch (e) { return resolve(null); }
          if (!d || (!d.amazon && !d.new)) return resolve({ empty: true });
          GM_setValue(key, { t: Date.now(), d });
          resolve(d);
        },
        onerror: () => resolve(null),
        ontimeout: () => resolve(null),
      });
    });
  }

  function verdict(price, d) {
    // Use whichever new-condition series (Amazon or 3rd-party new) has data; prefer Amazon.
    const series = d.amazon || d.new;
    if (!series || !series.low.price) return null;
    const low = series.low, hi = series.high.price;
    const pctAbove = (price / low.price - 1) * 100;
    let label, color;
    if (price <= low.price * 1.02) { label = 'At or near the lowest price ever'; color = '#1a7f37'; }
    else if (hi && hi > low.price) {
      const pos = (price - low.price) / (hi - low.price);
      if (pos <= 0.25) { label = 'Low end of its price range'; color = '#4c8c2b'; }
      else if (pos <= 0.6) { label = 'Middle of its price range'; color = '#9a6700'; }
      else { label = 'High end of its price range'; color = '#b42318'; }
    } else { label = 'Above its lowest price'; color = '#9a6700'; }
    return { low, high: series.high, avg: null, label, color, pctAbove };
  }

  let lastBox = null;
  function place(box) {
    document.getElementById('adh-badge')?.remove();
    box.id = 'adh-badge';
    const anchor =
      document.querySelector('#corePriceDisplay_desktop_feature_div') ||
      document.querySelector('#corePrice_feature_div') ||
      document.querySelector('#apex_desktop') ||
      document.querySelector('#buybox') ||
      document.querySelector('#centerCol');
    if (anchor) { box.style.position = ''; anchor.insertAdjacentElement('afterend', box); }
    else { box.style.cssText += 'position:fixed;left:12px;bottom:12px;z-index:99999;'; document.body.appendChild(box); }
    lastBox = box;
  }
  function baseBox(color) {
    const box = document.createElement('div');
    box.style.cssText = 'margin:8px 0;padding:8px 10px;border:1px solid #d5d9d9;border-left:5px solid ' + color + ';border-radius:6px;font:13px/1.4 Arial,sans-serif;background:#fff;color:#0f1111;max-width:420px;';
    return box;
  }
  function status(text, color) {
    const box = baseBox(color || '#888');
    box.textContent = text;
    place(box);
  }

  function render(asin, price, d) {
    const link = '<a href="https://camelcamelcamel.com/product/' + asin + '" target="_blank" rel="noopener" style="color:#007185">price history</a>';
    const box = baseBox('#888');
    if (!d) {
      box.innerHTML = 'Deal Helper: CamelCamelCamel did not answer (' + link + ')';
    } else if (d.empty) {
      box.innerHTML = 'Deal Helper: CamelCamelCamel has no price history for this item yet (' + link + ')';
    } else {
      const v = price ? verdict(price, d) : null;
      const low = v ? v.low : [d.amazon, d.new].filter((x) => x && x.low.price).map((x) => x.low).sort((a, b) => a.price - b.price)[0];
      const avg = v ? v.avg : null;
      box.style.borderLeftColor = v ? v.color : '#888';
      let h = '';
      if (v) h += '<b style="color:' + v.color + '">' + v.label + '</b>' + (v.pctAbove > 2 ? ' (' + v.pctAbove.toFixed(0) + '% above the low)' : '') + '<br>';
      if (!low) { box.innerHTML = 'Deal Helper: no price history yet (' + link + ')'; place(box); return; }
      h += 'Lowest ever <b>' + fmt(low.price) + '</b>' + (low.date ? ' (' + low.date + ')' : '');
      if (v && v.high && v.high.price) h += ' &middot; highest <b>' + fmt(v.high.price) + '</b>' + (v.high.date ? ' (' + v.high.date + ')' : '');
      h += ' &middot; ' + link;
      box.innerHTML = h;
    }
    place(box);
  }

  async function product() {
    try {
      const asin = getAsin();
      if (!asin) { console.log('[Deal Helper] no ASIN found'); return; }
      status('Deal Helper: checking price history for ' + asin + '...');
      let price = currentPrice();
      const d = await fetchCamel(asin);
      if (!price) price = currentPrice();
      console.log('[Deal Helper]', asin, 'price', price, 'camel', d);
      render(asin, price, d);
    } catch (e) {
      console.error('[Deal Helper] error', e);
      status('Deal Helper error: ' + (e && e.message ? e.message : e), '#b42318');
    }
  }

  // ---------- run ----------
  const isProduct = /\/(dp|gp\/product|gp\/aw\/d)\/[A-Z0-9]{10}/.test(location.pathname);
  if (isProduct) product();
  hideSponsoredResults();
  new MutationObserver(() => {
    hideSponsoredResults();
    if (isProduct && lastBox && !document.getElementById('adh-badge')) place(lastBox);
  }).observe(document.body, { childList: true, subtree: true });
})();

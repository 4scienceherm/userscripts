// ==UserScript==
// @name         Amazon Deal Helper
// @namespace    https://github.com/4scienceherm
// @version      1.3.1
// @description  Adds per-each / per-ounce unit prices where Amazon has none. On Amazon product pages, shows CamelCamelCamel lowest/highest price next to the price with a verdict (same data the Camelizer extension uses). On search pages, hides Sponsored results.
// @author       Hermes
// @match        *://www.amazon.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      izer.camelcamelcamel.com
// @connect      camelcamelcamel.com
// @connect      charts.camelcamelcamel.com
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

  // Amazon's own "30-day low price" badge: Amazon shows it only when the current price IS the 30-day low.
  function amazon30DayLow() {
    const area = document.querySelector('#corePriceDisplay_desktop_feature_div, #corePrice_feature_div, #apex_desktop, #centerCol');
    const scope = area ? (area.closest('#centerCol') || area.parentElement || area) : document.body;
    const t = (scope.innerText || '').slice(0, 4000);
    return /30-day low price|lowest price in (the )?(last )?30 days|lowest price in 30 days/i.test(t);
  }

  // Chart images are fetched through the userscript manager and embedded as data URLs (Amazon's CSP can block 3rd-party images).
  function fetchChart(asin, tp, w, h, legend, cb) {
    const key = 'chart_' + asin + '_' + tp + '_' + w;
    const cached = GM_getValue(key, null);
    if (cached && Date.now() - cached.t < CACHE_MS) { cb(cached.u); return; }
    GM_xmlhttpRequest({
      method: 'GET',
      responseType: 'arraybuffer',
      timeout: 20000,
      url: 'https://charts.camelcamelcamel.com/us/' + asin + '/amazon-new.png?force=1&zero=0&w=' + w + '&h=' + h + '&desired=false&legend=' + legend + '&ilt=1&tp=' + tp + '&fo=0&lang=en',
      onload: (r) => {
        if (r.status !== 200 || !r.response) return cb(null);
        const bytes = new Uint8Array(r.response);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        const u = 'data:image/png;base64,' + btoa(bin);
        try { GM_setValue(key, { t: Date.now(), u }); } catch (e) { /* cache is optional */ }
        cb(u);
      },
      onerror: () => cb(null),
      ontimeout: () => cb(null),
    });
  }

  function loadChart(asin, img) {
    fetchChart(asin, '1y', 600, 260, 0, (u) => {
      if (u) img.src = u;
      else img.replaceWith(Object.assign(document.createElement('small'), { textContent: '1-year chart unavailable' }));
    });
    img.style.cursor = 'zoom-in';
    img.title = 'Click to enlarge';
    img.addEventListener('click', () => openChart(asin));
  }

  // Full-size viewer with period buttons. Click outside the chart or press Esc to close.
  function openChart(asin) {
    document.getElementById('adh-overlay')?.remove();
    const ov = document.createElement('div');
    ov.id = 'adh-overlay';
    ov.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.75);display:flex;align-items:center;justify-content:center;font:14px Arial,sans-serif;';
    const card = document.createElement('div');
    card.style.cssText = 'background:#fff;border-radius:8px;padding:12px;max-width:96vw;max-height:94vh;overflow:auto;text-align:center;';
    const bar = document.createElement('div');
    bar.style.cssText = 'margin-bottom:8px;';
    const img = document.createElement('img');
    img.style.cssText = 'display:block;max-width:100%;height:auto;margin:0 auto;min-height:120px;';
    const msg = document.createElement('div');
    msg.style.cssText = 'color:#565959;margin-top:6px;font-size:12px;';
    msg.textContent = 'Click outside or press Esc to close';
    const periods = [['1m', '1 month'], ['3m', '3 months'], ['6m', '6 months'], ['1y', '1 year'], ['all', 'All time']];
    const btns = {};
    const show = (tp) => {
      Object.entries(btns).forEach(([k, b]) => { b.style.background = k === tp ? '#ffd814' : '#f0f2f2'; });
      img.removeAttribute('src');
      img.alt = 'Loading...';
      fetchChart(asin, tp, 1100, 520, 1, (u) => { if (u) img.src = u; else img.alt = 'Chart unavailable'; });
    };
    periods.forEach(([tp, label]) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'margin:0 3px;padding:5px 10px;border:1px solid #888;border-radius:6px;cursor:pointer;color:#0f1111;';
      b.addEventListener('click', (e) => { e.stopPropagation(); show(tp); });
      btns[tp] = b;
      bar.appendChild(b);
    });
    card.append(bar, img, msg);
    ov.appendChild(card);
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(ov);
    show('1y');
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
      h += '<div style="margin-top:4px;color:#565959">Amazon 30-day low: ' + (amazon30DayLow() ? '<b style="color:#1a7f37">yes, today\'s price is the 30-day low</b>' : 'not flagged (today\'s price is not the 30-day low)') + '</div>';
      h += '<div style="margin-top:6px"><div style="color:#565959;font-size:12px">Last year (CamelCamelCamel) &middot; click to enlarge</div><img alt="1-year price history" style="display:block;width:100%;max-width:400px;height:auto;margin-top:2px"></div>';
      box.innerHTML = h;
      const img = box.querySelector('img');
      if (img) loadChart(asin, img);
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

  // ---------- unit prices (per each / per ounce) where Amazon shows none ----------
  const OZ = { oz: 1, ounce: 1, ounces: 1, 'fl oz': 1, 'fl. oz': 1, 'fluid ounce': 1, 'fluid ounces': 1, lb: 16, lbs: 16, pound: 16, pounds: 16,
               g: 0.035274, gram: 0.035274, grams: 0.035274, kg: 35.274, kilogram: 35.274, kilograms: 35.274,
               ml: 0.033814, milliliter: 0.033814, milliliters: 0.033814, l: 33.814, liter: 33.814, liters: 33.814, litre: 33.814, litres: 33.814 };
  const AMAZON_UNIT_RE = /\/\s*(ounce|fl\.? ?oz|count|each|item|piece|pound|lb|gram|liter|ml|unit|sheet|pack|bag|ct)\b/i;

  // Returns { count, oz } estimated from a title, or null. oz is TOTAL ounces (size each x count) when known.
  function parseSize(title) {
    const t = String(title || '').replace(/,/g, '').replace(/\u00a0/g, ' ');
    let count = null;
    let m = t.match(/\b(?:pack|case|box|set|bundle)\s+of\s+(\d{1,3})\b/i) || t.match(/\b(\d{1,3})\s*[- ]?\s*(?:pack|pk|count|ct|pcs|pieces?|piece|bottles?|cans?|bars?|rolls?|pods?|capsules?|packets?|sachets?|pairs?)\b/i);
    if (m) count = parseInt(m[1], 10);
    if (count != null && (count < 1 || count > 500)) count = null;
    let eachOz = null, totalOz = null;
    const re = /(\d+(?:\.\d+)?)\s*(fl\.? ?oz|fluid ounces?|ounces?|oz|lbs?|pounds?|kg|kilograms?|grams?|g|ml|milliliters?|liters?|litres?|l)\b/gi;
    let x, best = null;
    while ((x = re.exec(t))) {
      const unit = x[2].toLowerCase().replace(/\s+/g, ' ');
      const f = OZ[unit] || OZ[unit.replace('.', '')];
      if (!f) continue;
      const v = parseFloat(x[1]) * f;
      if (v > 0 && (best == null || v > best)) best = v; // largest stated size is usually the one that matters
    }
    if (best != null) eachOz = best;
    if (eachOz != null) totalOz = count && count > 1 ? eachOz * count : eachOz;
    if (count == null && eachOz == null) return null;
    return { count, oz: totalOz, eachOz };
  }

  function unitHtml(price, info) {
    if (!price || !info) return null;
    const parts = [];
    if (info.count && info.count > 1) parts.push('$' + (price / info.count).toFixed(2) + ' each');
    if (info.oz) {
      const per = price / info.oz;
      parts.push('$' + (per >= 0.1 ? per.toFixed(2) : per.toFixed(3)) + '/oz');
    }
    return parts.length ? parts.join(' · ') : null;
  }

  function addUnitToSearchResults() {
    document.querySelectorAll('div[data-component-type="s-search-result"]').forEach((el) => {
      if (el.dataset.adhUnit) return;
      el.dataset.adhUnit = '1';
      if (el.style.display === 'none') return;
      const txt = el.innerText || '';
      if (AMAZON_UNIT_RE.test(txt) && /\(\s*\$[\d.]+\s*\//.test(txt)) return; // Amazon already shows a unit price
      const title = (el.querySelector('h2') || {}).innerText || '';
      const priceEl = el.querySelector('.a-price:not(.a-text-price) .a-offscreen');
      const price = priceEl ? money(priceEl.textContent) : null;
      const html = unitHtml(price, parseSize(title));
      if (!html) return;
      const span = document.createElement('div');
      span.className = 'adh-unit';
      span.title = 'Estimated from the product title by Amazon Deal Helper';
      span.style.cssText = 'font:12px Arial,sans-serif;color:#565959;margin-top:2px;';
      span.textContent = '~' + html;
      const anchor = priceEl.closest('.a-price').parentElement;
      anchor.appendChild(span);
    });
  }

  function addUnitToProductPage() {
    if (document.getElementById('adh-unit-line')) return;
    const area = document.querySelector('#corePriceDisplay_desktop_feature_div, #corePrice_feature_div, #apex_desktop');
    if (!area) return;
    const txt = area.innerText || '';
    if (AMAZON_UNIT_RE.test(txt) && /\(\s*\$[\d.]+\s*\//.test(txt)) return;
    const title = (document.getElementById('productTitle') || {}).textContent || document.title;
    const price = currentPrice();
    const html = unitHtml(price, parseSize(title));
    if (!html) return;
    const d = document.createElement('div');
    d.id = 'adh-unit-line';
    d.title = 'Estimated from the product title by Amazon Deal Helper';
    d.style.cssText = 'font:13px Arial,sans-serif;color:#565959;margin:2px 0;';
    d.textContent = '~' + html + ' (estimated from title)';
    area.insertAdjacentElement('afterend', d);
  }

  // ---------- run ----------
  const isProduct = /\/(dp|gp\/product|gp\/aw\/d)\/[A-Z0-9]{10}/.test(location.pathname);
  if (isProduct) product();
  hideSponsoredResults();
  addUnitToSearchResults();
  if (isProduct) addUnitToProductPage();
  new MutationObserver(() => {
    hideSponsoredResults();
    addUnitToSearchResults();
    if (isProduct) addUnitToProductPage();
    if (isProduct && lastBox && !document.getElementById('adh-badge')) place(lastBox);
  }).observe(document.body, { childList: true, subtree: true });
})();

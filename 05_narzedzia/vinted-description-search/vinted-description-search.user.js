// ==UserScript==
// @name         Vinted – szukaj w opisach
// @namespace    opencode.vinted-description-search
// @version      0.1.0
// @downloadURL  https://raw.githubusercontent.com/tage01/tm-userscripts/main/05_narzedzia/vinted-description-search/vinted-description-search.user.js
// @updateURL    https://raw.githubusercontent.com/tage01/tm-userscripts/main/05_narzedzia/vinted-description-search/vinted-description-search.user.js
// @description  Szuka słów kluczowych w opisach ogłoszeń widocznych na bieżącej stronie wyników.
// @match        https://www.vinted.pl/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const MAX_ITEMS = 30;
  const DELAY_MS = 900;
  const HOST_ID = 'vds-panel-host';

  let activeController = null;
  let currentRun = 0;

  function normalizeText(value) {
    return String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('pl')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function getKeywords(value) {
    return [...new Set(value.split(/[,;\n]+/).map(normalizeText).filter(Boolean))];
  }

  function getCurrentItems() {
    const seen = new Set();
    const items = [];

    document.querySelectorAll('a[href*="/items/"]').forEach(link => {
      if (items.length >= MAX_ITEMS) return;

      let url;
      try {
        url = new URL(link.href, location.href);
      } catch (_) {
        return;
      }

      const idMatch = url.pathname.match(/\/items\/(\d+)(?:-|\/|$)/);
      if (url.origin !== location.origin || !idMatch || seen.has(idMatch[1])) return;

      seen.add(idMatch[1]);
      items.push({
        id: idMatch[1],
        url: `${url.origin}${url.pathname}`,
        title: (link.innerText || link.getAttribute('aria-label') || '').trim()
      });
    });

    return items;
  }

  function decodeJsonString(value) {
    try {
      return JSON.parse(`"${value}"`);
    } catch (_) {
      return '';
    }
  }

  function findProductDescription(value) {
    if (!value) return '';
    if (Array.isArray(value)) {
      for (const entry of value) {
        const found = findProductDescription(entry);
        if (found) return found;
      }
      return '';
    }
    if (typeof value !== 'object') return '';

    const type = value['@type'];
    const isProduct = type === 'Product' || (Array.isArray(type) && type.includes('Product'));
    if (isProduct && typeof value.description === 'string' && value.description.trim()) {
      return value.description.trim();
    }

    for (const entry of Object.values(value)) {
      const found = findProductDescription(entry);
      if (found) return found;
    }
    return '';
  }

  function extractDescription(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');

    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const description = findProductDescription(JSON.parse(script.textContent || ''));
        if (description) return description;
      } catch (_) {
        // Pomijamy niepoprawne lub niekompletne bloki JSON-LD.
      }
    }

    const itemDescription = doc.querySelector('[itemprop="description"]');
    const itemText = (itemDescription?.textContent || '').trim();
    if (itemText) return itemText;

    const metaDescription = doc.querySelector('meta[name="description"]');
    const metaText = (metaDescription?.getAttribute('content') || '').trim();
    if (metaText) return metaText;

    // Awaryjnie szukamy opisu w danych osadzonych na stronie ogłoszenia.
    const marker = /"name"\s*:\s*"description"/g;
    let match;
    while ((match = marker.exec(html))) {
      const fragment = html.slice(match.index, match.index + 5000);
      const descriptionMatch = fragment.match(/"description"\s*:\s*"((?:\\.|[^"\\])*)"/);
      if (descriptionMatch) {
        const description = decodeJsonString(descriptionMatch[1]).trim();
        if (description) return description;
      }
    }

    return '';
  }

  async function fetchDescription(item, signal) {
    const response = await fetch(item.url, {
      credentials: 'same-origin',
      signal,
      headers: { Accept: 'text/html' }
    });

    if (response.status === 429) {
      const error = new Error('Vinted ograniczyło liczbę zapytań (HTTP 429). Skanowanie przerwano.');
      error.stopScan = true;
      throw error;
    }
    if (!response.ok) {
      throw new Error(`Nie udało się odczytać ogłoszenia (HTTP ${response.status}).`);
    }

    const html = await response.text();
    const description = extractDescription(html);
    if (!description) {
      throw new Error('Nie znaleziono opisu w odpowiedzi strony.');
    }
    return description;
  }

  function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function createPanel() {
    if (document.getElementById(HOST_ID)) return;

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;';

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; color: #242424; font: 14px/1.45 system-ui, sans-serif; }
      *, *::before, *::after { box-sizing: border-box; }
      .shell { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
      button, textarea, select { font: inherit; }
      button { cursor: pointer; }
      .launcher { border: 0; border-radius: 999px; padding: 10px 15px; color: #fff; background: #087e8b; box-shadow: 0 2px 12px #0004; font-weight: 650; }
      .panel { width: min(390px, calc(100vw - 32px)); max-height: min(78vh, 720px); overflow: auto; padding: 14px; border: 1px solid #ddd; border-radius: 12px; background: #fff; color: #242424; box-shadow: 0 4px 24px #0003; }
      .panel[hidden] { display: none !important; }
      .header, .actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      h2 { margin: 0; font-size: 16px; }
      .close { border: 0; padding: 2px 7px; color: #555; background: transparent; font-size: 21px; }
      label { display: block; margin: 12px 0 5px; font-weight: 600; }
      textarea { display: block; width: 100%; min-height: 78px; resize: vertical; padding: 8px; border: 1px solid #c9c9c9; border-radius: 7px; color: #222; background: #fff; }
      select { width: 100%; padding: 7px; border: 1px solid #c9c9c9; border-radius: 7px; color: #222; background: #fff; }
      .actions { justify-content: flex-start; margin-top: 10px; }
      .action { padding: 7px 10px; border: 1px solid #ccc; border-radius: 7px; color: #222; background: #f7f7f7; }
      .primary { border-color: #087e8b; color: #fff; background: #087e8b; }
      .action:disabled { cursor: default; opacity: .55; }
      .hint, .status { margin: 8px 0 0; color: #666; font-size: 12px; }
      .status { min-height: 1.4em; }
      .results { display: grid; gap: 8px; margin: 10px 0 0; padding: 0; list-style: none; }
      .result { padding: 9px; border: 1px solid #e2e2e2; border-radius: 8px; }
      .result a { color: #006d77; font-weight: 650; text-decoration: none; }
      .result a:hover { text-decoration: underline; }
      .snippet { margin: 4px 0 0; color: #555; font-size: 12px; overflow-wrap: anywhere; }
      button:focus-visible, textarea:focus-visible, select:focus-visible, a:focus-visible { outline: 2px solid #087e8b; outline-offset: 2px; }
    `;

    const shell = document.createElement('div');
    shell.className = 'shell';
    shell.innerHTML = `
      <section class="panel" hidden aria-labelledby="vds-title">
        <div class="header">
          <h2 id="vds-title">Szukaj w opisach Vinted</h2>
          <button class="close" type="button" aria-label="Zamknij panel">×</button>
        </div>
        <label for="keywords">Słowa kluczowe</label>
        <textarea id="keywords" placeholder="np. len, bawełna, vintage&#10;Możesz wpisać kilka, oddzielając je przecinkiem lub nową linią."></textarea>
        <label for="match-mode">Dopasowanie</label>
        <select id="match-mode">
          <option value="any">Dowolne słowo</option>
          <option value="all">Wszystkie słowa</option>
        </select>
        <div class="actions">
          <button class="action primary" id="scan" type="button">Skanuj bieżące wyniki</button>
          <button class="action" id="cancel" type="button" disabled>Anuluj</button>
        </div>
        <p class="hint">Sprawdzanych jest maksymalnie ${MAX_ITEMS} ogłoszeń widocznych na tej stronie. Kolejne strony skanuj osobno.</p>
        <p class="status" id="status" aria-live="polite"></p>
        <ul class="results" id="results"></ul>
      </section>
      <button class="launcher" type="button" aria-expanded="false">Szukaj w opisach</button>
    `;

    shadow.append(style, shell);
    document.documentElement.appendChild(host);

    const panel = shadow.querySelector('.panel');
    const launcher = shadow.querySelector('.launcher');
    const scanButton = shadow.querySelector('#scan');
    const cancelButton = shadow.querySelector('#cancel');
    const status = shadow.querySelector('#status');
    const results = shadow.querySelector('#results');
    const keywordsInput = shadow.querySelector('#keywords');
    const modeInput = shadow.querySelector('#match-mode');

    launcher.addEventListener('click', () => {
      panel.hidden = !panel.hidden;
      launcher.setAttribute('aria-expanded', String(!panel.hidden));
    });
    shadow.querySelector('.close').addEventListener('click', () => {
      panel.hidden = true;
      launcher.setAttribute('aria-expanded', 'false');
    });

    cancelButton.addEventListener('click', () => {
      currentRun++;
      activeController?.abort();
      activeController = null;
      scanButton.disabled = false;
      cancelButton.disabled = true;
      status.textContent = 'Skanowanie anulowane.';
    });

    scanButton.addEventListener('click', async () => {
      const keywords = getKeywords(keywordsInput.value);
      if (!keywords.length) {
        status.textContent = 'Wpisz przynajmniej jedno słowo kluczowe.';
        keywordsInput.focus();
        return;
      }

      const items = getCurrentItems();
      results.replaceChildren();
      if (!items.length) {
        status.textContent = 'Nie znaleziono ogłoszeń na tej stronie. Otwórz stronę wyników Vinted i spróbuj ponownie.';
        return;
      }

      currentRun++;
      const run = currentRun;
      const controller = new AbortController();
      activeController = controller;
      scanButton.disabled = true;
      cancelButton.disabled = false;
      let checked = 0;
      let matched = 0;
      let skipped = 0;

      try {
        for (const item of items) {
          if (run !== currentRun) return;
          status.textContent = `Sprawdzam ${checked + 1}/${items.length}… Znaleziono: ${matched}.`;
          let description;
          try {
            description = await fetchDescription(item, controller.signal);
          } catch (error) {
            if (error.name === 'AbortError' || error.stopScan) throw error;
            skipped++;
            checked++;
            status.textContent = `Sprawdzono ${checked}/${items.length}; pominięto: ${skipped}.`;
            if (checked < items.length) await wait(DELAY_MS);
            continue;
          }

          const normalized = normalizeText(description);
          const hits = keywords.filter(keyword => normalized.includes(keyword));
          const isMatch = modeInput.value === 'all' ? hits.length === keywords.length : hits.length > 0;

          if (isMatch) {
            matched++;
            const row = document.createElement('li');
            row.className = 'result';
            const link = document.createElement('a');
            link.href = item.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = item.title || `Ogłoszenie ${item.id}`;
            const snippet = document.createElement('p');
            snippet.className = 'snippet';
            snippet.textContent = `Pasujące słowa: ${hits.join(', ')} — ${description.slice(0, 220)}${description.length > 220 ? '…' : ''}`;
            row.append(link, snippet);
            results.appendChild(row);
          }

          checked++;
          status.textContent = `Sprawdzono ${checked}/${items.length}. Znaleziono: ${matched}.`;
          if (checked < items.length) await wait(DELAY_MS);
        }
      } catch (error) {
        if (error.name === 'AbortError') return;
        status.textContent = `${error.message} Sprawdzono ${checked}; pominięto: ${skipped}.`;
      } finally {
        if (run === currentRun) {
          activeController = null;
          scanButton.disabled = false;
          cancelButton.disabled = true;
          if (checked === items.length) {
            status.textContent = `Gotowe. Sprawdzono ${checked} ogłoszeń; trafień: ${matched}; pominięto: ${skipped}.`;
          }
        }
      }
    });
  }

  createPanel();
})();

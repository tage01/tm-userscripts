// ==UserScript==
// @name         Vinted – szukaj w tłumaczeniach i cm
// @namespace    opencode.vinted-description-search
// @version      0.6.0
// @downloadURL  https://raw.githubusercontent.com/tage01/tm-userscripts/main/05_narzedzia/vinted-description-search/vinted-description-search.user.js
// @updateURL    https://raw.githubusercontent.com/tage01/tm-userscripts/main/05_narzedzia/vinted-description-search/vinted-description-search.user.js
// @description  Szuka słów kluczowych i wymiarów w przetłumaczonych opisach Vinted.
// @match        https://www.vinted.pl/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const MAX_ITEMS = 5;
  const DELAY_MS = 8000;
  const SCAN_COOLDOWN_MS = 60_000;
  const HOST_ID = 'vds-panel-host';
  const LAST_SCAN_KEY = 'vds_last_scan_at';
  const CM_PER_INCH = 2.54;
  const DIMENSIONS = [
    { id: 'waist', label: 'Pas / talia', pattern: '\\b(?:pas(?:a|em|ie|owi)?|tali\\w*|waist)\\b' },
    { id: 'hips', label: 'Biodra', pattern: '\\b(?:biodr(?:o|a|er|ze|ach|ami|om)?|hips?)\\b' },
    { id: 'width', label: 'Szerokość', pattern: '\\b(?:szerok\\w*|width)\\b' },
    { id: 'chest', label: 'Klatka / biust', pattern: '\\b(?:klatk\\w*|biust\\w*|pod\\s+pachami|chest|bust)\\b' },
    { id: 'length', label: 'Długość', pattern: '\\b(?:dlug\\w*|length)\\b' },
    { id: 'sleeve', label: 'Rękaw', pattern: '\\b(?:rekaw\\w*|sleeve)\\b' },
    { id: 'shoulders', label: 'Ramiona', pattern: '\\b(?:ramion\\w*|ramien\\w*|shoulder\\w*)\\b' },
    { id: 'inseam', label: 'Wewnętrzna długość nogawki', pattern: '\\b(?:nogawk\\w*|wewnetrzn\\w*\\s+dlug\\w*|inseam|inner\\s+leg)\\b' },
    { id: 'height', label: 'Wysokość', pattern: '\\b(?:wysok\\w*|height)\\b' }
  ];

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

  function normalizeForPattern(value) {
    return String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('pl');
  }

  function keywordMatchesDescription(description, keyword) {
    const normalizedKeyword = normalizeForPattern(keyword);
    const dimension = DIMENSIONS.find(entry => {
      const exactAlias = new RegExp(`^(?:w\\s+)?${entry.pattern}$`, 'i');
      return exactAlias.test(normalizedKeyword);
    });

    if (dimension) {
      return new RegExp(dimension.pattern, 'i').test(normalizeForPattern(description))
        || getJeansSizeMeasurements(description, dimension.id).length > 0;
    }
    return normalizeText(description).includes(keyword);
  }

  function getJeansSizeMeasurements(text, dimensionId) {
    const measurements = [];
    const accepts = id => dimensionId === 'any' || dimensionId === id;
    const sizePattern = '\\d{1,2}(?:[.,]\\d)?';
    const waistPattern = new RegExp(`\\bW\\s*(${sizePattern})\\b`, 'gi');
    let match;

    while ((match = waistPattern.exec(text))) {
      const inches = Number(match[1].replace(',', '.'));
      if (!Number.isFinite(inches) || inches < 18 || inches > 60) continue;

      const start = match.index;
      const end = match.index + match[0].length;
      const waistCm = inches * CM_PER_INCH;
      if (accepts('waist')) {
        measurements.push({
          low: waistCm,
          high: waistCm,
          start,
          end,
          source: `W${match[1]} · obwód pasa`
        });
      }
      if (accepts('width')) {
        const flatWidthCm = waistCm / 2;
        measurements.push({
          low: flatWidthCm,
          high: flatWidthCm,
          start,
          end,
          source: `W${match[1]} · szerokość na płasko`
        });
      }
    }

    const inseamPattern = new RegExp(`\\bL\\s*(${sizePattern})\\b`, 'gi');
    while ((match = inseamPattern.exec(text))) {
      const inches = Number(match[1].replace(',', '.'));
      if (!Number.isFinite(inches) || inches < 18 || inches > 40) continue;
      if (!accepts('inseam') && !accepts('length')) continue;

      const centimeters = inches * CM_PER_INCH;
      measurements.push({
        low: centimeters,
        high: centimeters,
        start: match.index,
        end: match.index + match[0].length,
        source: `L${match[1]} · długość nogawki`
      });
    }

    return measurements;
  }

  function getCentimeterMeasurements(text) {
    const number = '\\d+(?:[.,]\\d+)?';
    const unit = '(?:cm|centymetr(?:y|ów|a)?|centimet(?:er|re)s?)\\b';
    const measurements = [];
    const coveredSpans = [];
    const toNumber = value => Number(value.replace(',', '.'));

    function addMeasurement(low, high, start, end) {
      if (!Number.isFinite(low) || !Number.isFinite(high)) return;
      measurements.push({
        low: Math.min(low, high),
        high: Math.max(low, high),
        start,
        end
      });
    }

    // Wymiary zapisane jako 40 × 60 cm – jednostka dotyczy obu liczb.
    const dimensions = new RegExp(`(${number}(?:\\s*[x×]\\s*${number})+)\\s*${unit}`, 'gi');
    let match;
    while ((match = dimensions.exec(text))) {
      const captureStart = match[0].indexOf(match[1]);
      const valuePattern = new RegExp(number, 'g');
      let valueMatch;
      while ((valueMatch = valuePattern.exec(match[1]))) {
        const start = match.index + captureStart + valueMatch.index;
        const parsed = toNumber(valueMatch[0]);
        addMeasurement(parsed, parsed, start, start + valueMatch[0].length);
      }
      coveredSpans.push([match.index, match.index + match[0].length]);
    }

    // Zakresy typu 50–55 cm zachowujemy jako przedział, żeby sprawdzać ich część wspólną.
    const ranges = new RegExp(`(${number})\\s*[-–—]\\s*(${number})\\s*${unit}`, 'gi');
    while ((match = ranges.exec(text))) {
      const first = toNumber(match[1]);
      const second = toNumber(match[2]);
      addMeasurement(first, second, match.index, match.index + match[0].length);
      coveredSpans.push([match.index, match.index + match[0].length]);
    }

    // Pojedyncza wartość, np. 52 cm; nie dublujemy liczb z wymiarów i zakresów.
    const singles = new RegExp(`(${number})\\s*${unit}`, 'gi');
    while ((match = singles.exec(text))) {
      const valueStart = match.index + match[0].indexOf(match[1]);
      if (coveredSpans.some(([start, end]) => valueStart >= start && valueStart < end)) continue;
      const parsed = toNumber(match[1]);
      addMeasurement(parsed, parsed, valueStart, valueStart + match[1].length);
    }

    return measurements;
  }

  function hasClauseBoundary(text, start, end) {
    const left = Math.min(start, end);
    const right = Math.max(start, end);
    for (let index = left; index < right; index++) {
      const char = text[index];
      if (/[\n\r;.!?•|/]/.test(char)) return true;
      if (char === ',' && !(/\d/.test(text[index - 1] || '') && /\d/.test(text[index + 1] || ''))) return true;
    }
    return false;
  }

  function getDimensionMeasurements(text, dimensionId) {
    const normalized = normalizeForPattern(text);
    const labels = [];
    DIMENSIONS.forEach(dimension => {
      const labelPattern = new RegExp(dimension.pattern, 'gi');
      let match;
      while ((match = labelPattern.exec(normalized))) {
        labels.push({
          id: dimension.id,
          start: match.index,
          end: match.index + match[0].length
        });
      }
    });

    const centimeterMeasurements = getCentimeterMeasurements(text).filter(measurement => {
      const nearbyLabels = labels
        .map(label => {
          const gap = measurement.start > label.end
            ? measurement.start - label.end
            : label.start > measurement.end ? label.start - measurement.end : 0;
          const betweenStart = measurement.end <= label.start ? measurement.end : label.end;
          const betweenEnd = measurement.end <= label.start ? label.start : measurement.start;
          return { ...label, gap, separated: hasClauseBoundary(normalized, betweenStart, betweenEnd) };
        })
        .filter(label => label.gap <= 80 && !label.separated);

      if (!nearbyLabels.length) return false;
      const closestGap = Math.min(...nearbyLabels.map(label => label.gap));
      return nearbyLabels.some(label => label.id === dimensionId && label.gap === closestGap);
    });
    return [...centimeterMeasurements, ...getJeansSizeMeasurements(text, dimensionId)];
  }

  function getMatchingMeasurements(text, minCm, maxCm, dimensionId) {
    const lowerBound = minCm === null ? -Infinity : minCm;
    const upperBound = maxCm === null ? Infinity : maxCm;
    const measurements = dimensionId === 'any'
      ? [...getCentimeterMeasurements(text), ...getJeansSizeMeasurements(text, 'any')]
      : getDimensionMeasurements(text, dimensionId);
    return measurements
      .filter(({ low, high }) => low <= upperBound && high >= lowerBound)
      .sort((a, b) => a.low - b.low || a.high - b.high || a.start - b.start)
      .filter((measurement, index, list) => index === 0
        || measurement.low !== list[index - 1].low
        || measurement.high !== list[index - 1].high
        || measurement.source !== list[index - 1].source);
  }

  function formatCentimeters(value) {
    return new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 2 }).format(value);
  }

  function formatCmRange(minCm, maxCm) {
    if (minCm !== null && maxCm !== null) return `${formatCentimeters(minCm)}–${formatCentimeters(maxCm)} cm`;
    if (minCm !== null) return `od ${formatCentimeters(minCm)} cm`;
    return `do ${formatCentimeters(maxCm)} cm`;
  }

  function formatMeasurement({ low, high, source }) {
    const value = low === high
      ? formatCentimeters(low)
      : `${formatCentimeters(low)}–${formatCentimeters(high)}`;
    const measurement = `${value} cm`;
    return source ? `${measurement} (${source})` : measurement;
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

  function readJsonArrayAt(text, start) {
    while (/\s/.test(text[start] || '')) start++;
    if (text[start] !== '[') return null;

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index++) {
      const char = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }

      if (char === '"') inString = true;
      else if (char === '[' || char === '{') depth++;
      else if (char === ']' || char === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(start, index + 1));
          } catch (_) {
            return null;
          }
        }
      }
    }
    return null;
  }

  function extractFlightData(html) {
    const marker = 'self.__next_f.push(';
    const chunks = [];
    let offset = 0;

    while ((offset = html.indexOf(marker, offset)) !== -1) {
      const valueStart = offset + marker.length;
      const value = readJsonArrayAt(html, valueStart);
      if (Array.isArray(value) && value[0] === 1 && typeof value[1] === 'string') {
        chunks.push(value[1]);
      }
      offset = valueStart + 1;
    }

    return chunks.join('');
  }

  function extractTranslatedDescription(html) {
    const flight = extractFlightData(html);
    const translatedField = /"translated_description"\s*:\s*("(?:\\.|[^"\\])*")/g;
    let match;

    while ((match = translatedField.exec(flight))) {
      try {
        const translated = JSON.parse(match[1]).trim();
        if (translated) return translated;
      } catch (_) {
        // Pomijamy niepoprawną wartość i sprawdzamy kolejne wystąpienie pola.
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

    if (response.status === 403 || response.status === 429) {
      const error = new Error('Vinted zwróciło blokadę lub limit zapytań. Skan przerwany — odczekaj i nie uruchamiaj go ponownie teraz.');
      error.stopScan = true;
      throw error;
    }
    if (!response.ok) {
      throw new Error(`Nie udało się odczytać ogłoszenia (HTTP ${response.status}).`);
    }

    const html = await response.text();
    if (/you are rate limited|access to this site is blocked|too many requests|zbyt wiele żądań/i.test(html)) {
      const error = new Error('Vinted wyświetliło stronę blokady/limitu. Skan przerwany — odczekaj i nie ponawiaj go teraz.');
      error.stopScan = true;
      throw error;
    }

    const description = extractTranslatedDescription(html);
    if (!description) {
      throw new Error('Brak dostępnego tłumaczenia opisu tego ogłoszenia.');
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
      .range-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .range-field { margin: 0; font-size: 12px; font-weight: 500; }
      .range-field input { display: block; width: 100%; margin-top: 4px; padding: 7px 8px; border: 1px solid #c9c9c9; border-radius: 7px; color: #222; background: #fff; font: inherit; }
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
          <h2 id="vds-title">Szukaj w tłumaczeniach Vinted</h2>
          <button class="close" type="button" aria-label="Zamknij panel">×</button>
        </div>
        <label for="keywords">Słowa kluczowe (opcjonalnie)</label>
        <textarea id="keywords" placeholder="np. len, bawełna, vintage&#10;Możesz wpisać kilka, oddzielając je przecinkiem lub nową linią."></textarea>
        <label for="match-mode">Dopasowanie</label>
        <select id="match-mode">
          <option value="any">Dowolne słowo</option>
          <option value="all">Wszystkie słowa</option>
        </select>
        <label for="dimension-type">Szukaj wymiaru</label>
        <select id="dimension-type">
          <option value="any">Dowolny wymiar w cm</option>
          ${DIMENSIONS.map(({ id, label }) => `<option value="${id}">${label}</option>`).join('')}
        </select>
        <p class="hint">Rozmiar W/L jest przeliczany z cali (1″ = 2,54 cm): W = pas, L = wewnętrzna długość nogawki. Dla „Szerokości” W jest porównywane jako połowa obwodu pasa. To konwersja nominalna; marki mogą się różnić.</p>
        <label>Zakres wymiaru (opcjonalnie)</label>
        <div class="range-fields">
          <label class="range-field" for="cm-min">Od (cm)<input id="cm-min" type="text" inputmode="decimal" autocomplete="off" placeholder="np. 40"></label>
          <label class="range-field" for="cm-max">Do (cm)<input id="cm-max" type="text" inputmode="decimal" autocomplete="off" placeholder="np. 60"></label>
        </div>
        <div class="actions">
          <button class="action primary" id="scan" type="button">Skanuj bieżące wyniki</button>
          <button class="action" id="cancel" type="button" disabled>Anuluj</button>
        </div>
        <p class="hint">Wpisz słowa, wybierz wymiar, ustaw zakres cm lub połącz te filtry. Przy kilku filtrach wszystkie muszą pasować. Rozpoznawane są odmiany nazw (np. „pas” i „w pasie”). Zakres jest włącznie; w 40 × 60 cm sprawdzane są obie wartości. Przeszukiwane jest tłumaczenie Vinted.</p>
        <p class="hint">Maksymalnie ${MAX_ITEMS} ogłoszeń na skan, przerwa ${DELAY_MS / 1000} s między nimi i minuta przerwy przed kolejnym skanem. Po blokadzie Vinted skan zostaje natychmiast zatrzymany. Bez tłumaczenia ogłoszenie jest pomijane.</p>
        <p class="status" id="status" aria-live="polite"></p>
        <ul class="results" id="results"></ul>
      </section>
      <button class="launcher" type="button" aria-expanded="false">Szukaj w tłumaczeniach</button>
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
    const dimensionInput = shadow.querySelector('#dimension-type');
    const minInput = shadow.querySelector('#cm-min');
    const maxInput = shadow.querySelector('#cm-max');

    function getLastScanAt() {
      try {
        return Number(sessionStorage.getItem(LAST_SCAN_KEY)) || 0;
      } catch (_) {
        return 0;
      }
    }

    function setLastScanAt(value) {
      try {
        sessionStorage.setItem(LAST_SCAN_KEY, String(value));
      } catch (_) {
        // Jeśli pamięć sesji jest niedostępna, nadal działa limit na bieżącym skanie.
      }
    }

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
      const minRaw = minInput.value.trim();
      const maxRaw = maxInput.value.trim();
      const minCm = minRaw ? Number(minRaw.replace(',', '.')) : null;
      const maxCm = maxRaw ? Number(maxRaw.replace(',', '.')) : null;
      const hasCmRange = minCm !== null || maxCm !== null;
      const dimensionId = dimensionInput.value;
      const hasDimensionFilter = dimensionId !== 'any';

      if ((minCm !== null && (!Number.isFinite(minCm) || minCm < 0))
        || (maxCm !== null && (!Number.isFinite(maxCm) || maxCm < 0))) {
        status.textContent = 'Podaj poprawne, nieujemne wartości zakresu w cm.';
        return;
      }
      if (minCm !== null && maxCm !== null && minCm > maxCm) {
        status.textContent = 'Wartość „Od” nie może być większa niż „Do”.';
        minInput.focus();
        return;
      }
      if (!keywords.length && !hasCmRange && !hasDimensionFilter) {
        status.textContent = 'Wpisz słowa, wybierz konkretny wymiar albo podaj granicę w cm.';
        keywordsInput.focus();
        return;
      }

      const items = getCurrentItems();
      results.replaceChildren();
      if (!items.length) {
        status.textContent = 'Nie znaleziono ogłoszeń na tej stronie. Otwórz stronę wyników Vinted i spróbuj ponownie.';
        return;
      }

      const now = Date.now();
      const cooldownRemaining = SCAN_COOLDOWN_MS - (now - getLastScanAt());
      if (cooldownRemaining > 0) {
        const seconds = Math.ceil(cooldownRemaining / 1000);
        status.textContent = `Dla ograniczenia liczby zapytań odczekaj jeszcze ${seconds} s przed kolejnym skanem.`;
        return;
      }
      setLastScanAt(now);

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

          const hits = keywords.filter(keyword => keywordMatchesDescription(description, keyword));
          const keywordMatch = !keywords.length
            || (modeInput.value === 'all' ? hits.length === keywords.length : hits.length > 0);
          const hasMeasurementFilter = hasCmRange || hasDimensionFilter;
          const matchingMeasurements = hasMeasurementFilter
            ? getMatchingMeasurements(description, minCm, maxCm, dimensionId)
            : [];
          const measurementMatch = !hasMeasurementFilter || matchingMeasurements.length > 0;
          const isMatch = keywordMatch && measurementMatch;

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
            const criteria = [];
            if (hits.length) criteria.push(`słowa: ${hits.join(', ')}`);
            if (hasCmRange) {
              criteria.push(`zakres ${formatCmRange(minCm, maxCm)}`);
            }
            if (hasDimensionFilter) {
              const label = DIMENSIONS.find(entry => entry.id === dimensionId)?.label || dimensionId;
              criteria.push(`wymiar ${label}`);
            }
            if (hasMeasurementFilter) {
              criteria.push(`znalezione cm: ${matchingMeasurements.map(formatMeasurement).join(', ')}`);
            }
            snippet.textContent = `Tłumaczenie · ${criteria.join('; ')} — ${description.slice(0, 220)}${description.length > 220 ? '…' : ''}`;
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
          setLastScanAt(Date.now());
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

// Nová karta Mantis Browseru: vyhledávání, nejnavštěvovanější stránky,
// upozornění na novou verzi.
/* global t, applyI18n, versionLabel, uiLocale, MANTIS_LW_VERSION, MANTIS_RELEASE */

applyI18n();

const form = document.getElementById("search");
const query = document.getElementById("query");

// Adresa = bez mezer a s tečkou (seznam.cz, https://…), nebo localhost[:port]
function asUrl(text) {
  if (/\s/.test(text)) {
    return null;
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    return text;
  }
  if (/^[^./]+(\.[^./]+)+(:\d+)?(\/.*)?$/.test(text) || /^localhost(:\d+)?(\/.*)?$/.test(text)) {
    return "https://" + text;
  }
  return null;
}

// „@mapy praha“ → vyhledávač se zkratkou @mapy (policies.json), jinak null
function aliasSearch(text, engines) {
  const m = /^(@\S+)\s+(.+)$/.exec(text);
  const engine = m && engines.find(e => e.alias?.toLowerCase() === m[1].toLowerCase());
  return engine ? { engine, query: m[2] } : null;
}

async function openText(text) {
  const url = asUrl(text);
  if (url) {
    browser.tabs.update({ url });
    return;
  }
  const alias = aliasSearch(text, await getEngines());
  if (alias) {
    browser.search.search({ query: alias.query, engine: alias.engine.name });
  } else {
    browser.search.search({ query: text }); // výchozí vyhledávač (DuckDuckGo)
  }
}

form.addEventListener("submit", event => {
  event.preventDefault();
  const selected = suggestionItems[selectedIndex];
  if (selected) {
    selected.run();
    return;
  }
  const text = query.value.trim();
  if (text) {
    openText(text);
  }
});

// ---------- Našeptávač ----------
// Jako adresní řádek: historie, záložky, otevřené karty a zkratky vyhledávačů (@mapy…).
// Jen z tohoto počítače – nic se neodesílá (online návrhy vyhledávače LibreWolf vypíná,
// browser.search.suggest.enabled = false, a Mantis to dodržuje).

const list = document.getElementById("suggestions");
const SUGGEST_MAX = 7;
let suggestionItems = [];
let selectedIndex = -1;
let suggestTimer = null;
let suggestRun = 0;
let enginesCache = null;

async function getEngines() {
  if (!enginesCache) {
    const [engines, aliases] = await Promise.all([
      browser.search.get().catch(() => []),
      browser.mantisPrefs.searchAliases().catch(() => ({})),
    ]);
    enginesCache = engines.map(e => ({ ...e, alias: e.alias || aliases[e.name] }));
  }
  return enginesCache;
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch (e) {
    return url;
  }
}

const WEB_URL = /^(https?|file):/; // karty (přepnutí jde i na file:)
const OPEN_URL = /^https?:/; // záložky a historie otevírá rozšíření – file: nesmí

function matches(text, ...fields) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = fields.join(" ").toLowerCase();
  return words.every(word => hay.includes(word));
}

async function buildSuggestions(text) {
  const items = [];
  const seen = new Set();
  const add = item => {
    if (item.url && seen.has(item.url)) {
      return;
    }
    if (item.url) {
      seen.add(item.url);
    }
    items.push(item);
  };
  const engines = await getEngines();

  // Zkratky vyhledávačů: „@m“ → @mapy, „@mapy praha“ → hledat na Mapy.cz
  if (text.startsWith("@")) {
    const alias = aliasSearch(text, engines);
    if (alias) {
      add({ kind: "search", icon: alias.engine.favIconUrl, title: alias.query,
        detail: t("newtab_suggestSearchIn", alias.engine.name), run: () => openText(text) });
    } else {
      for (const engine of engines.filter(e => e.alias?.toLowerCase().startsWith(text.toLowerCase()))) {
        add({ kind: "alias", icon: engine.favIconUrl, title: engine.alias, detail: engine.name,
          run: () => { query.value = engine.alias + " "; query.focus(); updateSuggestions(); } });
      }
    }
    return items;
  }

  // První řádek = co udělá Enter: otevřít adresu, nebo hledat výchozím vyhledávačem
  const url = asUrl(text);
  const defaultEngine = engines.find(e => e.isDefault);
  add(url
    ? { kind: "url", title: text, detail: t("newtab_suggestOpen"), run: () => openText(text) }
    : { kind: "search", icon: defaultEngine?.favIconUrl, title: text,
      detail: t("newtab_suggestSearchIn", defaultEngine?.name || "DuckDuckGo"), run: () => openText(text) });

  const [tabs, bookmarks, history] = await Promise.all([
    browser.tabs.query({}).catch(() => []),
    browser.bookmarks.search(text).catch(() => []),
    browser.history.search({ text, startTime: 0, maxResults: 40 }).catch(() => []),
  ]);
  const current = await browser.tabs.getCurrent();
  for (const tab of tabs.filter(tab => tab.id !== current?.id && WEB_URL.test(tab.url || "") && matches(text, tab.title || "", tab.url))
    .slice(0, 2)) {
    add({ kind: "tab", url: tab.url, title: tab.title || tab.url, detail: t("newtab_suggestSwitchTab"),
      run: async () => {
        await browser.tabs.update(tab.id, { active: true });
        await browser.windows.update(tab.windowId, { focused: true });
        if (current) {
          browser.tabs.remove(current.id); // prázdnou novou kartu po přepnutí zavřít, jako Firefox
        }
      } });
  }
  for (const bookmark of bookmarks.filter(b => b.url && OPEN_URL.test(b.url)).slice(0, 3)) {
    add({ kind: "bookmark", url: bookmark.url, title: bookmark.title || bookmark.url, detail: hostOf(bookmark.url),
      run: () => browser.tabs.update({ url: bookmark.url }) });
  }
  for (const item of history.filter(h => OPEN_URL.test(h.url || ""))
    .sort((a, b) => (b.visitCount || 0) - (a.visitCount || 0))) {
    if (items.length >= SUGGEST_MAX) {
      break;
    }
    add({ kind: "history", url: item.url, title: item.title || item.url, detail: hostOf(item.url),
      run: () => browser.tabs.update({ url: item.url }) });
  }
  return items.slice(0, SUGGEST_MAX);
}

// Kreslené ikony (stejný tah jako lupa ve vyhledávání), ne emoji
const KIND_PATHS = {
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/>',
  url: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5S9.4 5.9 12 3.5Z"/>',
  tab: '<rect x="3.5" y="6.5" width="17" height="13" rx="2"/><path d="M3.5 10.5h17M8 6.5V4.5h8v2"/>',
  bookmark: '<path d="m12 3.8 2.5 5.1 5.6.8-4 4 .9 5.6-5-2.7-5 2.7.9-5.6-4-4 5.6-.8Z"/>',
  history: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
};
KIND_PATHS.alias = KIND_PATHS.search;

function kindIcon(kind) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = KIND_PATHS[kind] || KIND_PATHS.search; // konstantní kód, žádná data z webu
  return svg;
}

function renderSuggestions(items) {
  suggestionItems = items;
  selectedIndex = -1;
  list.replaceChildren(...items.map((item, index) => {
    const row = document.createElement("li");
    row.id = `suggestion-${index}`;
    row.role = "option";
    row.className = `suggestion ${item.kind}`;
    const icon = document.createElement("span");
    icon.className = "suggestion-icon";
    // ikony vyhledávačů jsou data: URL z prohlížeče, weby se nenačítají (nic se neodesílá)
    if (item.icon && /^data:image\//.test(item.icon)) {
      const img = document.createElement("img");
      img.src = item.icon;
      img.alt = "";
      icon.append(img);
    } else {
      icon.append(kindIcon(item.kind));
    }
    const title = document.createElement("span");
    title.className = "suggestion-title";
    title.textContent = item.title;
    const detail = document.createElement("span");
    detail.className = "suggestion-detail";
    detail.textContent = item.detail;
    row.append(icon, title, detail);
    row.addEventListener("mousedown", event => event.preventDefault()); // pole nesmí ztratit fokus
    row.addEventListener("click", () => item.run());
    row.addEventListener("mousemove", () => select(index));
    return row;
  }));
  const open = items.length > 0;
  if (open && list.hidden) {
    list.classList.remove("opening");
    void list.offsetWidth; // znovu spustit animaci otevření
    list.classList.add("opening");
  }
  list.hidden = !open;
  query.setAttribute("aria-expanded", String(open));
  query.removeAttribute("aria-activedescendant");
}

function select(index) {
  selectedIndex = index;
  for (const [i, row] of [...list.children].entries()) {
    row.toggleAttribute("aria-selected", i === index);
  }
  if (index >= 0) {
    query.setAttribute("aria-activedescendant", `suggestion-${index}`);
  } else {
    query.removeAttribute("aria-activedescendant");
  }
}

function closeSuggestions() {
  renderSuggestions([]);
}

function updateSuggestions() {
  clearTimeout(suggestTimer);
  const text = query.value.trim();
  if (!text) {
    closeSuggestions();
    return;
  }
  const run = ++suggestRun;
  suggestTimer = setTimeout(async () => {
    const items = await buildSuggestions(text);
    if (run === suggestRun) { // mezitím se psalo dál
      renderSuggestions(items);
    }
  }, 60);
}

query.addEventListener("input", updateSuggestions);
query.addEventListener("focus", updateSuggestions);
query.addEventListener("blur", () => setTimeout(() => {
  if (document.activeElement !== query) { // jen opravdu opuštěné pole (klik jinam, Tab)
    closeSuggestions();
  }
}, 100));
query.addEventListener("keydown", event => {
  if (list.hidden) {
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    // šipkami dokola: −1 = zpět v poli (Enter pak hledá napsaný text)
    let next = selectedIndex + (event.key === "ArrowDown" ? 1 : -1);
    if (next >= suggestionItems.length) {
      next = -1;
    } else if (next < -1) {
      next = suggestionItems.length - 1;
    }
    select(next);
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeSuggestions();
  }
});

// ---------- Nejnavštěvovanější stránky ----------

// Pořadí a skryté dlaždice: storage.local newtabSites { order: [url], hidden: [url] }
// (jen tento počítač). Přetažením / Alt+šipkami se pořadí uloží, × dlaždici skryje
// (s možností vrátit), Nastavení Mantis → Nová karta skryté zase ukáže.
const SITES_SHOWN = 8;
const sitesNav = document.getElementById("sites");
const motionOk = matchMedia("(prefers-reduced-motion: no-preference)");
let sitesPrefs = { order: [], hidden: [] };

async function loadSitesPrefs() {
  const { newtabSites } = await browser.storage.local.get({ newtabSites: {} });
  sitesPrefs = {
    order: Array.isArray(newtabSites?.order) ? newtabSites.order : [],
    hidden: Array.isArray(newtabSites?.hidden) ? newtabSites.hidden : [],
  };
}

function saveSitesPrefs() {
  return browser.storage.local.set({ newtabSites: sitesPrefs });
}

function tileUrls() {
  return [...sitesNav.children].map(tile => tile.dataset.url);
}

// FLIP: dlaždice po změně pořadí doklouzají z původního místa
function withFlip(change) {
  const tiles = [...sitesNav.children];
  const before = new Map(tiles.map(tile => [tile, tile.getBoundingClientRect()]));
  change();
  if (!motionOk.matches) {
    return;
  }
  for (const tile of tiles) {
    const from = before.get(tile);
    const to = tile.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (dx || dy) {
      tile.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }],
        { duration: 260, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
    }
  }
}

function moveTile(tile, offset) {
  const tiles = [...sitesNav.children];
  const to = Math.max(0, Math.min(tiles.length - 1, tiles.indexOf(tile) + offset));
  if (tiles[to] === tile) {
    return;
  }
  withFlip(() => {
    const ref = tiles[to];
    sitesNav.insertBefore(tile, offset > 0 ? ref.nextSibling : ref);
  });
  sitesPrefs.order = tileUrls();
  saveSitesPrefs();
}

function gridColumns() {
  return getComputedStyle(sitesNav).gridTemplateColumns.split(" ").length || 4;
}

function buildTile(site, host) {
  const tile = document.createElement("div");
  tile.className = "tile";
  tile.dataset.url = site.url;
  tile.draggable = true;

  const link = document.createElement("a");
  link.className = "site";
  link.href = site.url;
  link.title = site.title || host;
  link.draggable = false; // táhne se celá dlaždice

  const icon = document.createElement("span");
  icon.className = "site-icon";
  if (site.favicon) {
    const img = document.createElement("img");
    img.src = site.favicon;
    img.alt = "";
    img.draggable = false;
    icon.append(img);
  } else {
    icon.textContent = host.charAt(0).toUpperCase();
  }

  const title = document.createElement("span");
  title.className = "site-title";
  title.textContent = host;
  link.append(icon, title);

  const hide = document.createElement("button");
  hide.type = "button";
  hide.className = "site-hide";
  hide.title = t("newtab_hideSite");
  hide.setAttribute("aria-label", `${t("newtab_hideSite")}: ${host}`);
  hide.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7"/></svg>';
  hide.addEventListener("click", () => hideTile(tile, host));

  link.addEventListener("keydown", event => {
    if (!event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -gridColumns(), ArrowDown: gridColumns() }[event.key];
    if (step) {
      event.preventDefault();
      moveTile(tile, step);
      link.focus();
    }
  });

  tile.append(link, hide);
  return tile;
}

// ---------- Přetahování dlaždic ----------
let dragged = null;

sitesNav.addEventListener("dragstart", event => {
  dragged = event.target.closest?.(".tile");
  if (!dragged) {
    return;
  }
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/uri-list", dragged.dataset.url);
  requestAnimationFrame(() => dragged?.classList.add("dragging"));
});

sitesNav.addEventListener("dragover", event => {
  if (!dragged) {
    return;
  }
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  const over = event.target.closest?.(".tile");
  if (!over || over === dragged || over.getAnimations().length) {
    return;
  }
  const tiles = [...sitesNav.children];
  const after = tiles.indexOf(over) > tiles.indexOf(dragged);
  withFlip(() => sitesNav.insertBefore(dragged, after ? over.nextSibling : over));
});

sitesNav.addEventListener("drop", event => {
  if (dragged) {
    event.preventDefault();
  }
});

sitesNav.addEventListener("dragend", () => {
  if (!dragged) {
    return;
  }
  dragged.classList.remove("dragging");
  dragged = null;
  const order = tileUrls();
  if (order.join("\n") !== sitesPrefs.order.slice(0, order.length).join("\n")) {
    sitesPrefs.order = order;
    saveSitesPrefs();
  }
});

// ---------- Skrytí s možností vrátit ----------
const toast = document.getElementById("toast");
let toastTimer = null;
let undoHide = null;

function showToast(text, undo) {
  clearTimeout(toastTimer);
  document.getElementById("toast-text").textContent = text;
  undoHide = undo;
  toast.hidden = false;
  toast.classList.remove("leaving");
  toastTimer = setTimeout(hideToast, 6000);
}

function hideToast() {
  undoHide = null;
  toast.classList.add("leaving");
  setTimeout(() => {
    if (toast.classList.contains("leaving")) {
      toast.hidden = true;
    }
  }, motionOk.matches ? 160 : 0);
}

document.getElementById("toast-undo").addEventListener("click", () => {
  undoHide?.();
  hideToast();
});

async function hideTile(tile, host) {
  const url = tile.dataset.url;
  const next = tile.nextElementSibling?.querySelector(".site") || tile.previousElementSibling?.querySelector(".site");
  sitesPrefs.hidden = [...sitesPrefs.hidden.filter(u => u !== url), url];
  await saveSitesPrefs();
  const leave = () => withFlip(() => tile.remove());
  if (motionOk.matches) {
    tile.classList.add("leaving");
    setTimeout(leave, 150);
  } else {
    leave();
  }
  next?.focus();
  showToast(t("newtab_siteHidden", host), async () => {
    sitesPrefs.hidden = sitesPrefs.hidden.filter(u => u !== url);
    await saveSitesPrefs();
    renderSites();
  });
}

async function renderSites() {
  let sites = [];
  try {
    await loadSitesPrefs();
    sites = await browser.topSites.get({
      limit: SITES_SHOWN + sitesPrefs.hidden.length + 4,
      onePerDomain: true,
      includeFavicon: true,
    });
  } catch (e) {
    return;
  }

  // uložené pořadí napřed, nové stránky za ně podle návštěvnosti
  const hidden = new Set(sitesPrefs.hidden);
  const rank = url => {
    const i = sitesPrefs.order.indexOf(url);
    return i < 0 ? Infinity : i;
  };
  const visible = sites
    .map((site, index) => ({ site, index }))
    .filter(({ site }) => !hidden.has(site.url))
    .sort((a, b) => rank(a.site.url) - rank(b.site.url) || a.index - b.index)
    .slice(0, SITES_SHOWN);

  const tiles = [];
  for (const { site } of visible) {
    let host;
    try {
      host = new URL(site.url).hostname.replace(/^www\./, "");
    } catch (e) {
      continue;
    }
    tiles.push(buildTile(site, host));
  }
  const first = !sitesNav.children.length;
  sitesNav.replaceChildren(...tiles);
  document.getElementById("sites-hint").hidden = true; // jen popis pro čtečky (aria-describedby)
  if (first && motionOk.matches) {
    tiles.forEach((tile, i) => tile.style.setProperty("--i", i));
    sitesNav.classList.add("arriving");
  }
}

// ---------- Upozornění na novou verzi (viz background.js) ----------

async function renderUpdate() {
  const { update } = await browser.storage.local.get("update");
  // Verzi z Microsoft Store aktualizuje Store (proužek by mohl zůstat z doby před instalací)
  if (update && !(await browser.mantisPrefs.isPackaged())) {
    const el = document.getElementById("update");
    const latest = versionLabel(update.version, update.release);
    const current = versionLabel(MANTIS_LW_VERSION, MANTIS_RELEASE);
    el.textContent = t(update.installable ? "newtab_updateInstall" : "newtab_updateDownload", latest, current);
    if (update.url) {
      el.href = update.url;
    }
    if (update.installable) {
      // stáhne, ověří SHA-256 a spustí instalátor (background.js)
      el.addEventListener("click", async event => {
        event.preventDefault();
        el.textContent = t("common_installing");
        const reply = await browser.runtime.sendMessage({ installUpdate: true });
        el.textContent = reply?.error ? t("newtab_updateFailed", reply.error) : t("newtab_installerRunning");
        if (reply?.error) {
          el.addEventListener("click", () => browser.tabs.create({ url: update.url }), { once: true });
        }
      }, { once: true });
    }
    el.hidden = false;
  }
}

// ---------- Hodiny, pozadí, nastavení (Nastavení Mantis) ----------

// Hodiny: mění se jen znaky, které se změnily – nová číslice vyjede zdola
const timeEl = document.getElementById("time");
let shownTime = "";

function renderTime(text) {
  const old = shownTime;
  shownTime = text;
  timeEl.setAttribute("aria-label", text);
  timeEl.replaceChildren(...[...text].map((ch, i) => {
    const span = document.createElement("span");
    span.textContent = ch;
    span.setAttribute("aria-hidden", "true");
    if (old && old[i] !== ch) {
      span.className = "roll";
    }
    return span;
  }));
}

function tick() {
  const now = new Date();
  const text = now.toLocaleTimeString(uiLocale(), { hour: "2-digit", minute: "2-digit" });
  if (text !== shownTime) {
    renderTime(text);
    paintSky(now);
  }
  const date = now.toLocaleDateString(uiLocale(), { weekday: "long", day: "numeric", month: "long" });
  document.getElementById("date").textContent = date.charAt(0).toUpperCase() + date.slice(1);
}

// Zelené pozadí podle denní doby: ráno do žlutozelena, přes den zeleň loga,
// večer s teplým odleskem, v noci tlumeně do modrozelena. Body = [hodina, odstín, síla, teplo].
const SKY = [
  [0, 168, 0.14, 0], [5, 150, 0.14, 0.04], [7, 96, 0.2, 0.1], [10, 142, 0.22, 0],
  [16, 142, 0.22, 0.02], [19, 128, 0.2, 0.14], [21, 160, 0.16, 0.04], [24, 168, 0.14, 0],
];

function paintSky(now = new Date()) {
  const h = now.getHours() + now.getMinutes() / 60;
  const i = SKY.findIndex(([hour]) => hour > h);
  const [h0, hue0, a0, w0] = SKY[i - 1];
  const [h1, hue1, a1, w1] = SKY[i];
  const k = (h - h0) / (h1 - h0);
  const mix = (a, b) => a + (b - a) * k;
  const style = document.body.style;
  style.setProperty("--sky-hue", mix(hue0, hue1).toFixed(1));
  style.setProperty("--sky-a", mix(a0, a1).toFixed(3));
  style.setProperty("--sky-warm", mix(w0, w1).toFixed(3));
}

async function renderLook() {
  const { newtabClock, newtabBackground, newtabWallpaper } =
    await browser.storage.local.get({ newtabClock: true, newtabBackground: true, newtabWallpaper: "" });
  // vlastní tapeta (Nastavení Mantis → Nová karta) má přednost před zeleným pozadím
  if (/^data:image\/(jpeg|png|webp);base64,/.test(newtabWallpaper)) {
    document.body.style.backgroundImage = `url("${newtabWallpaper}")`;
    document.body.classList.add("wallpaper");
  } else {
    document.body.classList.toggle("tinted", newtabBackground);
  }
  paintSky();
  if (newtabClock) {
    tick();
    document.getElementById("clock").hidden = false;
    setInterval(tick, 1000);
  } else {
    setInterval(() => paintSky(), 60000);
  }
}

// Pomalý pohyb záře jen na viditelné kartě
document.addEventListener("visibilitychange", () => {
  document.body.classList.toggle("asleep", document.hidden);
});

document.getElementById("settings").addEventListener("click", () => {
  browser.runtime.openOptionsPage();
});

// ---------- Statistiky ochrany (počítá ../stats.js, jen v tomto počítači) ----------
// Číslo se při otevření dopočítá od nuly a na otevřené kartě roste, jak Mantis blokuje
// (stats.js ukládá každých 20 s).

// ~50 ms na zablokovaný požadavek (odhad, jak ho používá Brave)
const STATS_MS_PER_BLOCK = 50;
let shownWeek = 0;

function countTo(el, from, to) {
  const format = n => Math.round(n).toLocaleString(uiLocale());
  if (!motionOk.matches || from === to) {
    el.textContent = format(to);
    return;
  }
  const start = performance.now();
  const duration = from ? 500 : 700;
  const step = now => {
    const k = Math.min(1, (now - start) / duration);
    el.textContent = format(from + (to - from) * (1 - (1 - k) ** 3));
    if (k < 1) {
      requestAnimationFrame(step);
    }
  };
  requestAnimationFrame(step);
}

async function renderStats() {
  const { newtabStats } = await browser.storage.local.get({ newtabStats: true });
  const el = document.getElementById("stats");
  if (!newtabStats) {
    el.hidden = true;
    return;
  }
  const stats = await browser.runtime.sendMessage({ protectionStats: true });
  if (!stats?.week) {
    return;
  }
  const count = document.createElement("b");
  const minutes = Math.round(stats.week * STATS_MS_PER_BLOCK / 60000);
  const [before, after] = t("newtab_stats", "\u0000").split("\u0000");
  el.replaceChildren(before, count, after, minutes >= 1 ? t("newtab_statsSaved", String(minutes)) : "");
  countTo(count, shownWeek, stats.week);
  if (stats.week > shownWeek && shownWeek) {
    count.classList.add("bump");
  }
  shownWeek = stats.week;
  el.hidden = false;
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.protectionStats || changes.newtabStats) && !document.hidden) {
    renderStats();
  }
});

// ---------- VPN jedním klikem (logika ve ../vpn.js) ----------
const chip = document.getElementById("vpn-chip");
let vpnPoll = null;

function renderVpn(s) {
  if (!s || !s.hostAvailable || !s.hasProfile) {
    chip.hidden = true;
    return;
  }
  const state = s.busy ? "waiting" : !s.enabled ? "off" : s.blocked ? "blocked" : s.connected ? "on" : "waiting";
  chip.dataset.state = state;
  chip.setAttribute("aria-pressed", String(s.enabled));
  chip.title = t(s.enabled ? "newtab_vpnTurnOff" : "newtab_vpnTurnOn");
  document.getElementById("vpn-label").textContent = t({
    on: "newtab_vpnConnected", off: "newtab_vpnOff", waiting: "newtab_vpnWaiting", blocked: "newtab_vpnBlocked",
  }[state]);
  chip.hidden = false;
  // čeká se na tunel: krátce se ptát znovu (nejvýš minutu)
  clearTimeout(vpnPoll);
  if (state === "waiting" || state === "blocked") {
    const since = Number(chip.dataset.since || Date.now());
    chip.dataset.since = since;
    if (Date.now() - since < 60000) {
      vpnPoll = setTimeout(() => peekVpn(), 2500);
    }
  } else {
    delete chip.dataset.since;
  }
}

async function peekVpn() {
  renderVpn(await browser.runtime.sendMessage({ vpn: "peek" }).catch(() => null));
}

chip.addEventListener("click", async () => {
  chip.dataset.state = "waiting";
  document.getElementById("vpn-label").textContent = t("newtab_vpnWaiting");
  delete chip.dataset.since;
  renderVpn(await browser.runtime.sendMessage({ vpn: "toggle" }).catch(() => null));
});

renderLook();
renderStats();
renderSites();
renderUpdate();
peekVpn();

/* global t */
// Nastavení Mantis po kategoriích: vlevo seznam kategorií, vpravo jen sekce vybrané kategorie
// (section[data-category]). Adresa #kategorie nebo #id-sekce (odkazy z panelu, VPN, prostorů)
// otevře správnou kategorii a sjede na sekci. Hledání ukáže odpovídající volby ze všech kategorií.

// Ikony: tahy 24×24 ve stylu ozubeného kola na nové kartě (tloušťka 1,8, kulaté konce)
const CATEGORIES = [
  { id: "general", icon: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M15.5 8.5l-2 5-5 2 2-5z" }]] },
  { id: "appearance", icon: [
    ["path", { d: "M12 3a9 9 0 1 0 0 18c1 0 1.6-.7 1.6-1.5 0-.4-.2-.8-.5-1.1-.3-.3-.4-.7-.4-1.1 0-.8.7-1.5 1.5-1.5H16a5 5 0 0 0 5-5c0-4.3-4-7.8-9-7.8z" }],
    ["circle", { cx: 7.5, cy: 11, r: 1 }], ["circle", { cx: 10.5, cy: 7.5, r: 1 }], ["circle", { cx: 15, cy: 8, r: 1 }]] },
  { id: "tabs", icon: [["rect", { x: 3, y: 8, width: 18, height: 12, rx: 2 }], ["path", { d: "M6 4.5h12" }]] },
  { id: "performance", icon: [["path", { d: "M13 3 5 14h6l-1 7 8-11h-6z" }]] },
  { id: "privacy", icon: [["path", { d: "M12 3l8 3v6c0 4.5-3.3 8-8 9-4.7-1-8-4.5-8-9V6z" }]] },
  { id: "vpn", icon: [["rect", { x: 5, y: 11, width: 14, height: 10, rx: 2 }], ["path", { d: "M8 11V8a4 4 0 0 1 8 0v3" }]] },
  { id: "web", icon: [["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M3 12h18M12 3c2.4 2.5 3.6 5.5 3.6 9s-1.2 6.5-3.6 9c-2.4-2.5-3.6-5.5-3.6-9S9.6 5.5 12 3z" }]] },
];

const SVG_NS = "http://www.w3.org/2000/svg";

function navIcon(shapes) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "nav-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of shapes) {
    const shape = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value);
    svg.append(shape);
  }
  return svg;
}

const navList = document.getElementById("nav-list");
const search = document.getElementById("settings-search");
const sections = [...document.querySelectorAll("section[data-category]")];
let currentCategory = "general";

for (const category of CATEGORIES) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "nav-item";
  button.dataset.category = category.id;
  button.setAttribute("role", "tab");
  button.append(navIcon(category.icon), t(`settings_cat_${category.id}`));
  button.addEventListener("click", () => {
    search.value = "";
    showCategory(category.id);
    history.replaceState(null, "", `#${category.id}`);
    window.scrollTo(0, 0);
  });
  navList.append(button);
}

function showCategory(id) {
  currentCategory = CATEGORIES.some(c => c.id === id) ? id : "general";
  document.body.classList.remove("searching");
  document.getElementById("search-empty").hidden = true;
  for (const section of sections) {
    section.classList.toggle("off", section.dataset.category !== currentCategory);
    for (const row of section.children) {
      row.classList.remove("search-miss");
    }
  }
  for (const button of navList.querySelectorAll("button.nav-item")) {
    const active = button.dataset.category === currentCategory;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  }
  document.getElementById("page-title").textContent = t(`settings_cat_${currentCategory}`);
  moveIndicator();
  replayEnter();
}

// Zelená deska pod aktivní kategorií – doklouže na nové místo (settings.css #nav-indicator)
const indicator = document.createElement("span");
indicator.id = "nav-indicator";
indicator.setAttribute("aria-hidden", "true");
navList.prepend(indicator);
navList.classList.add("has-indicator");

function moveIndicator() {
  const active = navList.querySelector("button.nav-item.active");
  indicator.hidden = !active;
  if (!active) {
    return;
  }
  indicator.style.translate = `0 ${active.offsetTop}px`;
  indicator.style.height = `${active.offsetHeight}px`;
  // první umístění bez animace, další přechody plynule
  requestAnimationFrame(() => indicator.classList.add("ready"));
}

window.addEventListener("resize", moveIndicator);

const mainEl = document.querySelector("main");
let enteredOnce = false;

function replayEnter() {
  if (!enteredOnce) { // první zobrazení stránky bez animace
    enteredOnce = true;
    return;
  }
  mainEl.classList.remove("cat-enter");
  void mainEl.offsetWidth;
  mainEl.classList.add("cat-enter");
}

mainEl.addEventListener("animationend", event => {
  if (event.target.parentElement === mainEl) {
    mainEl.classList.remove("cat-enter");
  }
});

// #vpn, #messengers… = sekce; #privacy… = kategorie
function openFromHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  const section = sections.find(s => s.id === id);
  if (section) {
    showCategory(section.dataset.category);
    if (section !== sections.find(s => s.dataset.category === section.dataset.category)) {
      requestAnimationFrame(() => section.scrollIntoView({ block: "start" }));
    }
  } else {
    showCategory(id);
  }
}

// ---------- Hledání (bez diakritiky, jako paleta příkazů) ----------

const fold = text => String(text || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function rowText(row) {
  const extra = [...row.querySelectorAll("option")].map(o => o.textContent).join(" ");
  return fold(`${row.textContent} ${extra}`);
}

function runSearch() {
  const words = fold(search.value).split(/\s+/).filter(Boolean);
  if (!words.length) {
    showCategory(currentCategory);
    return;
  }
  document.body.classList.add("searching");
  let any = false;
  for (const section of sections) {
    const title = fold(section.querySelector("h2")?.textContent);
    const titleHit = words.every(w => title.includes(w));
    let hits = 0;
    for (const row of section.children) {
      if (row.tagName === "H2") {
        continue;
      }
      const hit = titleHit || words.every(w => rowText(row).includes(w));
      row.classList.toggle("search-miss", !hit);
      hits += hit && !row.hidden ? 1 : 0;
    }
    section.classList.toggle("off", hits === 0);
    any ||= hits > 0;
  }
  document.getElementById("search-empty").hidden = any;
  for (const button of navList.querySelectorAll("button.nav-item")) {
    button.classList.remove("active");
    button.setAttribute("aria-selected", "false");
  }
  moveIndicator();
}

search.addEventListener("input", runSearch);
search.addEventListener("keydown", event => {
  if (event.key === "Escape" && search.value) {
    search.value = "";
    runSearch();
  }
});
window.addEventListener("hashchange", openFromHash);
openFromHash();

// ---------- Potvrzení uložení ----------
// Volby se ukládají hned. Po skutečném zápisu do storage (i přepínače prefů – viz settings.js)
// se u právě změněné volby na chvíli ukáže „Uloženo“; čtečkám to oznámí #saved-live.

let changedRow = null;
let changedAt = 0;
const savedLive = document.createElement("p");
savedLive.id = "saved-live";
savedLive.className = "visually-hidden";
savedLive.setAttribute("role", "status");
document.body.append(savedLive);

document.addEventListener("change", event => {
  changedRow = event.target.closest?.(".option") || null;
  changedAt = Date.now();
}, true);

function markSaved(row) {
  const label = row.querySelector(":scope > span > b, :scope > label > b, :scope > span, :scope > label");
  if (!label) {
    return;
  }
  label.querySelector(".saved-mark")?.remove();
  const mark = document.createElement("span");
  mark.className = "saved-mark";
  mark.setAttribute("aria-hidden", "true");
  mark.innerHTML = '<svg viewBox="0 0 12 12"><path d="m2.5 6.4 2.3 2.3 4.7-5"/></svg>';
  mark.append(t("settings_saved"));
  label.append(mark);
  savedLive.textContent = "";
  requestAnimationFrame(() => { savedLive.textContent = t("settings_saved"); });
  setTimeout(() => mark.classList.add("gone"), 1400);
  setTimeout(() => mark.remove(), 1700);
}

browser.storage.onChanged.addListener(() => {
  if (changedRow && Date.now() - changedAt < 3000 && changedRow.isConnected) {
    const row = changedRow;
    changedRow = null;
    markSaved(row);
  }
});

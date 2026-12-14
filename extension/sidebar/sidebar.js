// Boční panel s messengery (seznam služeb a úprava hlaviček v ../messengers.js).
// Vlevo lišta s ikonami, vpravo služba v rámci. Rámec se vytvoří při prvním otevření
// služby a pak zůstává (přepnutí neztratí rozepsanou zprávu ani přehrávání Spotify).
// Rámce jsou sandbox bez allow-top-navigation: web nemůže přesměrovat stránku panelu.
// Zavřením panelu Firefox stránku panelu zahodí („uspí“ všechny služby). Služby s volbou
// „Neuspávat“ (sidebarKeepAwake) běží dál: panel se jen schová (../messengers.js) a ostatní
// služby tady zavřeme sami; po znovuotevření se ukáže poslední služba.
/* global t, applyI18n, createNotesView, createPerformanceView */

applyI18n();

const rail = document.getElementById("rail");
const frames = document.getElementById("frames");
const frameOf = new Map();
let current = null;
// Vlastní zápisy sidebarLast: storage.onChanged je hlásí zpátky (Firefox i beze změny hodnoty,
// po pořadí). Bez odlišení by ozvěna staršího zápisu při dvou rychlých kliknutích přepnula
// zpět a služby by se přepínaly dokola.
const ownLastWrites = [];

function serviceButton(service) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "service";
  button.title = service.name;
  button.setAttribute("aria-label", service.name);
  button.style.setProperty("--service-color", service.color);
  const logo = document.createElement("img");
  logo.src = `../icons/services/${service.id}.svg`;
  logo.alt = "";
  button.append(logo);
  button.addEventListener("click", () => open(service));
  button.dataset.id = service.id;
  return button;
}

function open(service) {
  let frame = frameOf.get(service.id);
  if (!frame && service.kind === "notes") {
    frame = createNotesView(); // notes.js
    frames.append(frame);
    frameOf.set(service.id, frame);
  }
  if (!frame && service.kind === "performance") {
    frame = createPerformanceView(); // performance.js
    frames.append(frame);
    frameOf.set(service.id, frame);
  } else if (frame?.refresh) {
    frame.refresh(); // výkon: hned aktuální čísla, ne až za 2 s
  }
  if (!frame) {
    frame = document.createElement("iframe");
    frame.src = service.url;
    frame.title = service.name;
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals");
    frame.setAttribute("allow", "microphone; camera"); // hovory; autoplay/encrypted-media/clipboard Firefox v allow nezná (jen varování)
    frames.append(frame);
    frameOf.set(service.id, frame);
  }
  for (const [id, other] of frameOf) {
    other.hidden = id !== service.id;
  }
  for (const button of rail.querySelectorAll(".service")) {
    button.toggleAttribute("aria-current", button.dataset.id === service.id);
  }
  current = service.id;
  ownLastWrites.push(service.id);
  browser.storage.local.set({ sidebarLast: service.id });
}

async function render() {
  const [{ services, enabled }, { sidebarLast }] = await Promise.all([
    browser.runtime.sendMessage({ messengerServices: true }),
    browser.storage.local.get({ sidebarLast: "" }),
  ]);
  const shown = services.filter(s => enabled.includes(s.id));
  rail.replaceChildren(...shown.map(serviceButton));
  const settings = document.createElement("button");
  settings.type = "button";
  settings.className = "settings";
  settings.title = t("sidebar_settings");
  settings.setAttribute("aria-label", t("sidebar_settings"));
  // ozubené kolo stejné jako na nové kartě (kreslené, ne znak ⚙)
  settings.innerHTML = '<svg class="gear" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
  settings.addEventListener("click", () =>
    browser.tabs.create({ url: browser.runtime.getURL("settings/settings.html#messengers") }));
  rail.append(settings);
  // vypnuté služby zavřít (i se svým rámcem)
  for (const [id, frame] of frameOf) {
    if (!shown.some(s => s.id === id)) {
      frame.remove();
      frameOf.delete(id);
    }
  }
  document.getElementById("empty").hidden = shown.length > 0;
  const start = shown.find(s => s.id === (current || sidebarLast)) || shown[0];
  if (start) {
    open(start);
  }
}

render();

// Panel se schoval, ale zůstal načtený (některá služba má „Neuspávat“) / znovu se ukázal
const windowIdPromise = browser.windows.getCurrent().then(win => win.id);

browser.mantisPrefs.onSidebarToggle.addListener(async (shown, windowId) => {
  if (windowId !== await windowIdPromise) {
    return;
  }
  if (shown) {
    const button = rail.querySelector(`.service[data-id="${CSS.escape(current || "")}"]`) || rail.querySelector(".service");
    if (button && !frameOf.has(button.dataset.id)) {
      button.click();
    }
    return;
  }
  const { sidebarKeepAwake } = await browser.storage.local.get({ sidebarKeepAwake: [] });
  for (const [id, frame] of frameOf) {
    if (!sidebarKeepAwake.includes(id)) {
      frame.remove();
      frameOf.delete(id);
    }
  }
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.sidebarServices) {
    render();
  }
  // kliknutí na službu v liště u okraje okna (../messengers.js)
  if (area === "local" && changes.sidebarLast && ownLastWrites[0] === changes.sidebarLast.newValue) {
    ownLastWrites.shift(); // ozvěna vlastního zápisu
  } else if (area === "local" && changes.sidebarLast?.newValue && changes.sidebarLast.newValue !== current) {
    const button = rail.querySelector(`.service[data-id="${CSS.escape(changes.sidebarLast.newValue)}"]`);
    button?.click();
  }
});

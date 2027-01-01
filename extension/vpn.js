// VPN: tlačítko ve spodní liště + okno (vpn/popup.html).
// Pomocník mantis-vpn.exe (native messaging, vpn/host) spravuje profil
// a wireproxy; tady se jen přepíná proxy prohlížeče na 127.0.0.1:25344
// (se jménem a heslem, které pomocník vygeneruje při každém spuštění).
//
// Kill switch (výchozí zapnuto, Nastavení Mantis → VPN, "vpnKillSwitch"):
// když je VPN zapnutá, ale pomocník nebo wireproxy spadne, provoz, který má jít
// přes VPN, se zablokuje (nepustí se napřímo), dokud se VPN neobnoví nebo ji
// uživatel nevypne.

const VPN_HOST = "cz.mantis.vpn";
const VPN_PROXY = { type: "socks", host: "127.0.0.1", port: 25344, proxyDNS: true };
// Zablokovaný provoz: SOCKS na port, kde nic neběží (9 = discard) – spojení selže
// a DNS se také neodešle (proxyDNS)
const BLOCKED = { type: "socks", host: "127.0.0.1", port: 9, proxyDNS: true };
const DIRECT = { type: "direct" };

const vpn = {
  hostAvailable: true,
  hasProfile: false,
  profiles: [], // uložené profily: { id, name, endpoint } – klíče zná jen pomocník
  active: "", // id vybraného profilu
  endpoint: "",
  enabled: false, // provoz má jít přes VPN (přání uživatele)
  running: false, // wireproxy běží
  connected: false, // tunel odpovídá
  killSwitch: true,
  blocked: false, // VPN zapnutá, ale neběží → provoz zablokovaný
  busy: false, // právě se připojuje (u serveru, který neodpovídá, i desítky sekund)
  error: "",
  statusKnown: false, // pomocník už jednou odpověděl (nová karta pak nemusí volat pomocníka)
};

// ---------- Spojení s pomocníkem ----------
// Jedno trvalé spojení: pomocník (a wireproxy) žije, dokud je otevřené.

let port = null;
const waiting = [];

function connectHost() {
  if (port) {
    return port;
  }
  port = browser.runtime.connectNative(VPN_HOST);
  port.onMessage.addListener(reply => waiting.shift()?.resolve(reply));
  port.onDisconnect.addListener(p => {
    const reason = p.error?.message || "helper exited";
    port = null;
    while (waiting.length) {
      waiting.shift().reject(new Error(reason));
    }
    vpn.hostAvailable = false;
    vpn.error = "";
    lost();
    updateButton();
  });
  return port;
}

function hostCall(message) {
  return new Promise((resolve, reject) => {
    try {
      const p = connectHost();
      waiting.push({ resolve, reject });
      p.postMessage(message);
    } catch (e) {
      reject(e);
    }
  });
}

let socksAuth = null; // { username, password } běžící wireproxy
let changingProfile = 0; // > 0: pomocník zastavil wireproxy kvůli jinému profilu
let calls = 0; // rozdělané požadavky na pomocníka
let wish = 0; // číslo posledního rozhodnutí uživatele – starší připojování už nic nezapne
let answered = ""; // profil, jehož tunel už někdy odpověděl (kontrola tunelu u něj funguje)
let recheck = null; // naplánované ověření, že se tunel opravdu zasekl
let lastRestart = 0;
let markKnown;
const vpnKnown = new Promise(resolve => { markKnown = resolve; }); // pomocník poprvé odpověděl

// Chyba z pomocníka: errorCode → text vpnErr_<kód> v jazyce prohlížeče ($1 = errorArg),
// neznámý kód → anglický text z pomocníka
function helperError(s) {
  const text = s.errorCode && browser.i18n.getMessage(`vpnErr_${s.errorCode}`, [String(s.errorArg || "")]);
  return text || s.error || t("vpn_errUnknown");
}

function applyStatus(s) {
  vpn.hostAvailable = true;
  vpn.statusKnown = true;
  markKnown();
  vpn.hasProfile = s.hasProfile;
  vpn.profiles = s.profiles || [];
  vpn.active = s.active || "";
  vpn.endpoint = s.endpoint || "";
  vpn.error = s.ok ? "" : helperError(s);
  if (s.running && s.socksUser && s.socksPass) {
    vpn.running = true;
    vpn.connected = s.connected;
    vpn.blocked = false;
    socksAuth = { username: s.socksUser, password: s.socksPass };
    if (vpn.connected) {
      answered = vpn.active;
    }
  } else {
    lost();
  }
}

// wireproxy neběží (spadla, pomocník se ukončil, VPN je vypnutá)
function lost() {
  const wasRunning = vpn.running;
  vpn.running = false;
  vpn.connected = false;
  socksAuth = null;
  if (!vpn.enabled) {
    vpn.blocked = false;
    return;
  }
  if (vpn.killSwitch) {
    vpn.blocked = true;
  } else {
    setEnabled(false);
  }
  if (wasRunning && !changingProfile) {
    browser.notifications.create("mantis-vpn-lost", {
      type: "basic",
      iconUrl: browser.runtime.getURL("icons/vpn-warn.svg"),
      title: t("vpn_lostTitle"),
      message: t(vpn.killSwitch ? "vpn_lostBlocked" : "vpn_lostDirect"),
    });
  }
}

// ---------- Proxy ----------

function setEnabled(on) {
  vpn.enabled = on;
  if (!on) {
    vpn.blocked = false;
  }
  browser.storage.local.set({ vpnWanted: on });
}

function vpnProxy() {
  return socksAuth ? { ...VPN_PROXY, ...socksAuth } : BLOCKED;
}

// Co jde přes VPN (Nastavení Mantis → VPN), storage.local "vpnRouting":
//   mode "all"    – všechno (výchozí)
//   mode "only"   – jen vybrané weby / IP rozsahy / kontejnery, zbytek napřímo
//   mode "except" – všechno kromě vybraných
const VPN_ROUTING_DEFAULTS = { mode: "all", sites: [], containers: [] };
let vpnRouting = { ...VPN_ROUTING_DEFAULTS };

async function loadVpnRouting() {
  const { vpnRouting: stored } = await browser.storage.local.get("vpnRouting");
  vpnRouting = { ...VPN_ROUTING_DEFAULTS, ...stored };
}

async function loadKillSwitch() {
  const { vpnKillSwitch } = await browser.storage.local.get("vpnKillSwitch");
  vpn.killSwitch = vpnKillSwitch !== false;
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") {
    return;
  }
  if (changes.vpnRouting) {
    loadVpnRouting();
  }
  if (changes.vpnKillSwitch) {
    loadKillSwitch().then(() => {
      if (vpn.blocked && !vpn.killSwitch) {
        setEnabled(false);
        updateButton();
      }
    });
  }
});

function ipv4ToInt(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some(p => !Number.isInteger(p) || p < 0 || p > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

// Položka seznamu: doména (platí i pro subdomény), IPv4 adresa nebo rozsah 192.168.1.0/24
function routeMatches(host, entry) {
  if (entry.includes("/")) {
    const [net, bits] = entry.split("/");
    const ip = ipv4ToInt(host);
    const base = ipv4ToInt(net);
    const len = Number(bits);
    if (ip === null || base === null || !(len >= 0 && len <= 32)) {
      return false;
    }
    const mask = len === 0 ? 0 : (~0 << (32 - len)) >>> 0;
    return (ip & mask) === (base & mask);
  }
  return host === entry || host.endsWith("." + entry);
}

// (hostOf má sensitive.js a skripty na pozadí sdílejí jména)
function routeHost(url) {
  try {
    const u = new URL(url);
    return (u.hostname || new URL(u.origin).hostname).toLowerCase().replace(/^\[|\]$/g, ""); // blob: má jen origin
  } catch (e) {
    return "";
  }
}

// Vybraný web = jeho adresy i všechno, co jeho stránka načítá odjinud (obrázky, video, API,
// vložené rámy). Jinak by půlka stránky šla jinudy než zbytek: Plex by se přes VPN
// nedostal na server v domácí síti, ověření Cloudflare by vidělo dvě různé IP adresy.
function isSelected(info) {
  if (info.cookieStoreId && vpnRouting.containers.includes(info.cookieStoreId)) {
    return true;
  }
  const urls = [info.url];
  if (info.type !== "main_frame") { // u nové stránky by to byla ta, ze které se na ni kliklo
    urls.push(info.documentUrl || info.originUrl, ...(info.frameAncestors || []).map(f => f.url));
  }
  return urls.some(url => {
    const host = url && routeHost(url);
    return !!host && vpnRouting.sites.some(entry => routeMatches(host, entry));
  });
}

// Do načtení stavu po startu prohlížeče se požadavky odloží, aby obnovené karty
// neodešly napřímo dřív, než se zjistí, že VPN má být zapnutá.
let vpnReady = false;
let startWanted = false; // VPN byla zapnutá při zavření prohlížeče
const vpnLoaded = (async () => {
  try {
    const { vpnWanted } = await browser.storage.local.get("vpnWanted");
    startWanted = !!vpnWanted;
    await Promise.all([loadVpnRouting(), loadKillSwitch()]);
    // s kill switchem blokovat hned, bez něj pustit až po úspěšném spuštění
    vpn.enabled = startWanted && vpn.killSwitch;
    vpn.blocked = vpn.enabled;
  } finally {
    vpnReady = true;
  }
})();

function route(info) {
  if (!vpn.enabled) {
    return DIRECT;
  }
  const VPN = vpnProxy();
  const host = routeHost(info.url);
  if (!host) {
    return VPN;
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
    return DIRECT;
  }
  if (vpnRouting.mode === "only") {
    return isSelected(info) ? VPN : DIRECT;
  }
  if (vpnRouting.mode === "except") {
    return isSelected(info) ? DIRECT : VPN;
  }
  return VPN;
}

browser.proxy.onRequest.addListener(
  info => (vpnReady ? route(info) : vpnLoaded.then(() => route(info))),
  { urls: ["<all_urls>"] }
);

// Kill switch zablokoval načtení stránky (SOCKS na port 9 → „Proxy server odmítá spojení“):
// místo nesrozumitelné chyby proxy ukázat stránku s vysvětlením a tlačítky Vypnout VPN /
// Zkusit znovu (vpn/blocked.html). Jen hlavní dokument karty a jen když VPN opravdu blokuje.
const BLOCKED_PAGE = browser.runtime.getURL("vpn/blocked.html");
browser.webRequest.onErrorOccurred.addListener(
  details => {
    if (!vpn.blocked || details.tabId < 0 || !/PROXY/.test(details.error || "")) {
      return;
    }
    browser.tabs.update(details.tabId, {
      url: `${BLOCKED_PAGE}?url=${encodeURIComponent(details.url)}`,
      loadReplace: true,
    }).catch(() => {});
  },
  { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] }
);

// ---------- Tlačítko ----------

// Název vybraného profilu, bez názvu adresa serveru
function activeProfileName() {
  return vpn.profiles.find(p => p.id === vpn.active)?.name || vpn.endpoint;
}

function updateButton() {
  let title;
  let icon = "icons/vpn-off.svg";
  if (!vpn.hostAvailable) {
    title = t("vpn_titleNoHost");
  } else if (!vpn.hasProfile) {
    title = t("vpn_titleNoProfile");
  } else if (vpn.blocked) {
    title = t("vpn_titleBlocked");
    icon = "icons/vpn-warn.svg";
  } else if (vpn.enabled && vpn.connected) {
    title = t("vpn_titleConnected", activeProfileName());
    icon = "icons/vpn-on.svg";
  } else if (vpn.enabled) {
    title = t("vpn_titleNoResponse");
    icon = "icons/vpn-warn.svg";
  } else {
    title = t("vpn_titleOff");
  }
  browser.browserAction.setIcon({ path: icon });
  browser.browserAction.setTitle({ title });
}

// ---------- Akce z okna ----------

async function run(message, after) {
  calls++;
  try {
    applyStatus(await hostCall(message));
    after?.();
  } catch (e) {
    vpn.hostAvailable = false;
    vpn.statusKnown = true; // pomocník chybí – nová karta se nemusí ptát znovu
    markKnown();
    vpn.error = "";
    lost();
  } finally {
    calls--;
    updateButton();
    if (stalled() && !recheck) {
      recheck = setTimeout(revive, 10000);
    }
  }
}

// ---------- Zaseknutý tunel ----------
// wireproxy drží jedno spojení se serverem po celou dobu běhu. Když se síť počítače přepne
// (zapne se jiná VPN), může zůstat viset na staré cestě a samo se neobnoví; nové projde.
// Proto tunel, který přestal odpovídat i na druhý pokus, navázat znovu – nejvýš jednou za
// minutu. Provoz jde celou dobu do proxy, takže ani bez kill switche neodejde napřímo.

// Jen když kontrola u profilu už někdy vyšla: u sítě, kde na ni nic neodpovídá,
// VPN funguje a restart by zbytečně přerušil otevřená spojení.
function stalled() {
  return vpn.enabled && vpn.running && !vpn.connected && !vpn.busy && answered === vpn.active;
}

async function revive() {
  try {
    if (stalled() && !calls) {
      await run({ cmd: "status" });
    }
    if (stalled() && !calls && navigator.onLine && Date.now() - lastRestart > 60000) {
      lastRestart = Date.now();
      await run({ cmd: "restart" });
    }
  } finally {
    recheck = null; // dál hlídá pravidelná kontrola
  }
}

async function start() {
  const mine = ++wish;
  vpn.busy = true;
  await run({ cmd: "start" }, () => {
    if (vpn.running && mine === wish) {
      setEnabled(true);
    }
  });
  if (mine === wish) {
    vpn.busy = false;
  }
}

// Stav pro okna: hned poslední známý, na pomocníka se čeká jen poprvé
async function knownStatus() {
  if (!vpn.statusKnown) {
    await (calls ? vpnKnown : run({ cmd: "status" }));
  }
}

// Přidat nebo vybrat profil a připojit se. Zapnutá VPN zůstává zapnutá, takže s kill
// switchem je provoz mezi zastavením starého a spuštěním nového tunelu zablokovaný.
// Vrátí se, jakmile je profil uložený/vybraný; připojování pokračuje (vpn.busy).
async function changeProfile(message) {
  const mine = ++wish;
  vpn.busy = true;
  changingProfile++;
  await run(message);
  if (mine === wish && vpn.hostAvailable && !vpn.error) {
    start().finally(() => changingProfile--);
    return;
  }
  changingProfile--;
  if (mine === wish) {
    vpn.busy = false;
    if (vpn.running) {
      setEnabled(true); // nový profil se neuložil a přerušil připojování toho původního
    }
  }
}

async function stop() {
  wish++;
  vpn.busy = false;
  setEnabled(false);
  await run({ cmd: "stop" });
}

// Ne-async posluchač: u cizích zpráv nesmí vracet Promise, jinak by přebil
// odpovědi ostatních posluchačů (forget.js, settings).
browser.runtime.onMessage.addListener(msg => (msg?.vpn ? handleVpnMessage(msg) : undefined));

async function handleVpnMessage(msg) {
  switch (msg.vpn) {
    case "state":
      // ověřit tunel; když už pomocník pracuje, další kontrolu do fronty nepřidávat
      await knownStatus();
      if (!calls) {
        await run({ cmd: "status" });
      }
      break;
    case "peek":
      await knownStatus();
      break;
    case "toggle":
      if (vpn.enabled || vpn.busy) {
        await stop();
      } else {
        start(); // nečekat, stav si okno i nová karta průběžně zjišťují
      }
      break;
    case "on":
      start();
      break;
    case "off":
      await stop();
      break;
    case "retry":
      // stránka vpn/blocked.html – znovu spustit VPN (s profilem), jinak jen zjistit stav
      await run({ cmd: vpn.hasProfile ? "start" : "status" });
      break;
    case "setProfile":
      await changeProfile({ cmd: "setProfile", conf: msg.conf, name: msg.name });
      break;
    case "selectProfile":
      await changeProfile({ cmd: "selectProfile", id: msg.id });
      break;
    case "renameProfile":
      await run({ cmd: "renameProfile", id: msg.id, name: msg.name });
      break;
    case "removeProfile":
      // vybraný profil: VPN se vypne; jiný se jen smaže a VPN běží dál
      if (msg.id === vpn.active) {
        wish++;
        vpn.busy = false;
        setEnabled(false);
      }
      await run({ cmd: "removeProfile", id: msg.id });
      break;
  }
  return { ...vpn, routing: vpnRouting.mode };
}

// Průběžná kontrola, jestli tunel odpovídá (jen když je VPN zapnutá);
// spadlou VPN (zablokovaný provoz) zkusí znovu spustit, zaseknutou naváže znovu (revive)
browser.alarms.create("mantis-vpn-status", { periodInMinutes: 0.5 });
browser.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== "mantis-vpn-status" || !vpn.enabled || calls) {
    return;
  }
  run({ cmd: vpn.blocked && vpn.hasProfile ? "start" : "status" });
});

// Po spuštění prohlížeče: zaregistrovat pomocníka (přenosná verze, MSIX – NSIS to dělá
// instalátor), zjistit stav, VPN zapnout, pokud byla zapnutá
(async () => {
  updateButton();
  try {
    await browser.mantisPrefs.ensureVpnHost();
  } catch (e) {
    console.error("Mantis VPN – registrace pomocníka:", e);
  }
  await vpnLoaded;
  await run({ cmd: "status" });
  if (wish) {
    return; // uživatel už mezitím rozhodl sám
  }
  if (startWanted && vpn.hasProfile) {
    await start();
  } else if (vpn.enabled && !vpn.hasProfile) {
    setEnabled(false); // profil mezitím zmizel
    updateButton();
  }
})();

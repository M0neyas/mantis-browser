// Uvítací stránka (otevře se při prvním spuštění, znovu z Nastavení Mantis).
// Rozšíření se neinstalují samy (pravidlo Microsoft Store 10.1.5 – jen se souhlasem):
// „Přidat“ otevře stránku rozšíření na addons.mozilla.org, instalaci potvrdí uživatel.
/* global t, applyI18n, uiLocale */

applyI18n();

// Texty: welcome_addon_<key>_name / _text / _warn (warn jen u TTV LOL PRO)
const RECOMMENDED = [
  { key: "bitwarden", id: "{446900e4-71c2-419f-a6a7-df9c091e268b}", slug: "bitwarden-password-manager" },
  { key: "containers", id: "@testpilot-containers", slug: "multi-account-containers" },
  { key: "czechDictionary", id: "cs@dictionaries.addons.mozilla.org", slug: "czech-spell-checking-dictionar" },
  { key: "consentOMatic", id: "gdpr@cavi.au.dk", slug: "consent-o-matic" },
  { key: "darkReader", id: "addon@darkreader.org", slug: "darkreader" },
  { key: "hlidacShopu", id: "{d6f0f975-91a3-4d78-96f7-5f1859ad18b6}", slug: "hl%C3%ADda%C4%8D-shop%C5%AF" },
  { key: "sponsorBlock", id: "sponsorBlocker@ajay.app", slug: "sponsorblock" },
  { key: "youtubeWindowed", id: "{59c55aed-bdb3-4f2f-b81d-27011a689be6}", slug: "youtube-window-fullscreen" },
  { key: "ttvLolPro", id: "{76ef94a4-e3d0-4c6f-961a-d38a429a332b}", slug: "ttv-lol-pro", warn: true },
];

// Kreslené ikony (24×24, tah 1,8 jako v Nastavení Mantis), ne emoji
const ADDON_ICONS = {
  bitwarden: '<circle cx="8" cy="15" r="4.5"/><path d="m11.2 11.8 8.3-8.3M16.5 6.5l2.5 2.5M14 9l2 2"/>',
  containers: '<rect x="3.5" y="4" width="17" height="6" rx="1.5"/><rect x="3.5" y="14" width="17" height="6" rx="1.5"/><path d="M8 7h3M8 17h3"/>',
  czechDictionary: '<path d="M5 19h4L19.5 8.5a2.1 2.1 0 0 0-3-3L6 16Z"/><path d="M14.5 7.5l3 3"/>',
  consentOMatic: '<path d="M20 12.5A8 8 0 1 1 11.5 4a3 3 0 0 0 4 3.5 3 3 0 0 0 4.5 5Z"/><circle cx="9" cy="10" r=".6"/><circle cx="14" cy="15" r=".6"/><circle cx="8.5" cy="15.5" r=".6"/>',
  darkReader: '<path d="M19.5 14.5A8 8 0 1 1 9.5 4.5a6.5 6.5 0 0 0 10 10Z"/>',
  hlidacShopu: '<path d="M3.5 12.4V4.5a1 1 0 0 1 1-1h7.9l8.1 8.1a1.4 1.4 0 0 1 0 2l-6.9 6.9a1.4 1.4 0 0 1-2 0Z"/><circle cx="8" cy="8" r="1.5"/>',
  sponsorBlock: '<path d="M5 6v12l8-6ZM13 6v12l8-6Z"/>',
  youtubeWindowed: '<rect x="3" y="4.5" width="18" height="12" rx="1.5"/><path d="M8.5 20h7M12 16.5V20"/>',
  ttvLolPro: '<rect x="3" y="6.5" width="18" height="13" rx="1.5"/><path d="m8.5 3 3.5 3.5L15.5 3"/>',
};

function addonIcon(key) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = ADDON_ICONS[key] || ""; // konstantní kód, žádná data zvenku
  return svg;
}

// Jazyk stránek addons.mozilla.org podle prohlížeče
const AMO_LOCALE = uiLocale().startsWith("cs") ? "cs" : "en-US";

// ---------- Rozšíření ----------

async function renderAddons() {
  let installed = {};
  try {
    installed = await browser.mantisPrefs.addonsInstalled(RECOMMENDED.map(a => a.id));
  } catch (e) {
    // bez informace o instalaci se ukážou tlačítka u všech
  }
  const list = document.getElementById("addons");
  list.replaceChildren();
  for (const addon of RECOMMENDED) {
    const row = document.createElement("div");
    row.className = "option addon";

    const icon = document.createElement("span");
    icon.className = "addon-icon";
    icon.append(addonIcon(addon.key));

    const text = document.createElement("span");
    const name = document.createElement("b");
    name.textContent = t(`welcome_addon_${addon.key}_name`);
    const hint = document.createElement("span");
    hint.className = "hint";
    hint.textContent = t(`welcome_addon_${addon.key}_text`);
    text.append(name, hint);
    if (addon.warn) {
      const warn = document.createElement("span");
      warn.className = "hint warn";
      warn.textContent = t(`welcome_addon_${addon.key}_warn`);
      text.append(warn);
    }

    let action;
    if (installed[addon.id]) {
      action = document.createElement("span");
      action.className = "badge";
      action.textContent = t("welcome_installed");
    } else {
      action = document.createElement("button");
      action.type = "button";
      action.textContent = t("welcome_add");
      action.addEventListener("click", () => {
        browser.tabs.create({ url: `https://addons.mozilla.org/${AMO_LOCALE}/firefox/addon/${addon.slug}/` });
      });
    }
    row.append(icon, text, action);
    list.append(row);
  }
}

// Po instalaci na vedlejší kartě a návratu sem ukázat „Nainstalováno“
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    renderAddons();
  }
});

// ---------- Šifrované DNS (logika v ../doh.js) ----------

const dohBox = document.getElementById("doh-auto");

async function showDoh() {
  const { doh } = await browser.storage.local.get("doh");
  dohBox.checked = (doh?.mode || "off") !== "off";
}

dohBox.addEventListener("change", async () => {
  const { doh } = await browser.storage.local.get("doh");
  await browser.storage.local.set({
    doh: { mode: "off", provider: "quad9", ...doh, mode: dohBox.checked ? "auto" : "off" },
  });
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.doh) {
    showDoh();
  }
});

renderAddons();
showDoh();

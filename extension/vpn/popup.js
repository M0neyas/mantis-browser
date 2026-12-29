// Okno VPN: uložené profily, zapnutí/vypnutí, stav. Logika je ve vpn.js.
/* global t, applyI18n */

applyI18n();

const $ = id => document.getElementById(id);
const inTab = new URLSearchParams(location.search).has("tab");
let adding = false; // formulář pro nový profil
let renaming = ""; // id profilu, který se právě přejmenovává
let last = null; // poslední stav z vpn.js

if (inTab) {
  document.body.classList.add("tab");
}

function showError(text) {
  $("error").textContent = text || "";
  $("error").hidden = !text;
}

function render(s) {
  last = s;
  const saved = s.hasProfile || s.profiles.length > 0;
  const showProfile = s.hostAvailable && (!saved || adding);
  $("no-host").hidden = s.hostAvailable;
  $("unblock").hidden = s.hostAvailable || !s.enabled;
  $("profile").hidden = !showProfile;
  $("main").hidden = !s.hostAvailable || showProfile;
  $("cancel").hidden = !saved;
  renderHeader(s);
  renderProfiles(s);

  $("toggle").checked = s.enabled;
  $("toggle").disabled = s.busy || !s.hasProfile;
  $("toggle-label").textContent = t(s.enabled ? "common_on" : "common_off");
  const routed = { all: "vpn_routedAll", only: "vpn_routedOnly", except: "vpn_routedExcept" };
  $("state").textContent = t(
    !s.enabled
      ? "vpn_stateDirect"
      : s.blocked
        ? "vpn_stateBlocked"
        : s.connected
          ? routed[s.routing] || routed.all
          : "vpn_stateNoResponse"
  );

  showError(s.error);
  document.body.dataset.vpn = !s.hostAvailable || !s.hasProfile || !s.enabled
    ? "off"
    : s.busy ? "waiting" : s.blocked ? "blocked" : s.connected ? "on" : "waiting";
}

let pending = 0; // rozdělané požadavky z okna

async function send(message) {
  pending++;
  try {
    const s = await browser.runtime.sendMessage(message);
    render(s);
    return s;
  } finally {
    pending--;
  }
}

// Stav se mění i bez okna (VPN se po startu prohlížeče teprve připojuje, spadne, obnoví se).
// Překreslit jen při změně a ne pod rukama: při psaní ani během vlastního požadavku.
async function refresh() {
  const idle = () => last && !pending && !renaming && $("profile").hidden;
  if (!idle()) {
    return;
  }
  const s = await browser.runtime.sendMessage({ vpn: "peek" });
  if (idle() && JSON.stringify(s) !== JSON.stringify(last)) {
    render(s);
  }
}

// Připojení trvá i pár sekund: hned ukázat, že se něco děje, a nepustit další klikání
function waitFor() {
  document.body.dataset.vpn = "waiting";
  for (const el of document.querySelectorAll("#main button, #toggle")) {
    el.disabled = true;
  }
}

// ---------- Uložené profily ----------

function profileLabel(p) {
  return p.name || p.endpoint || t("vpn_unnamedProfile");
}

function renderHeader(s) {
  const active = s.profiles.find(p => p.id === s.active);
  $("endpoint").textContent = active ? profileLabel(active) : s.endpoint;
  $("endpoint").title = s.endpoint;
}

// Kreslené ikony: znaky ✎ a ✕ v některých písmech chybí
const ICONS = {
  rename: "M11.2 2.3l2.5 2.5L5.5 13H3v-2.5z",
  remove: "M4 4l8 8M12 4l-8 8",
};

function icon(name) {
  const SVG = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

function iconButton(name, label, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `icon ${name}`;
  b.append(icon(name));
  b.title = label;
  b.setAttribute("aria-label", label);
  b.addEventListener("click", onClick);
  return b;
}

function profileRow(s, p) {
  const li = document.createElement("li");
  const isActive = p.id === s.active;
  const label = profileLabel(p);
  if (p.id === renaming) {
    li.append(renameField(p));
    return li;
  }
  const pick = document.createElement("button");
  pick.type = "button";
  pick.className = "pick";
  if (isActive) {
    pick.setAttribute("aria-current", "true");
  }
  const name = document.createElement("b");
  name.textContent = label;
  pick.append(name);
  if (p.endpoint && p.endpoint !== label) {
    const endpoint = document.createElement("span");
    endpoint.className = "hint";
    endpoint.textContent = p.endpoint;
    pick.append(endpoint);
  }
  pick.addEventListener("click", () => {
    if (isActive && s.enabled && s.connected) {
      return; // už je připojený
    }
    waitFor();
    document.querySelector(".pick[aria-current]")?.removeAttribute("aria-current");
    pick.setAttribute("aria-current", "true");
    send({ vpn: "selectProfile", id: p.id });
  });
  li.append(
    pick,
    iconButton("rename", t("vpn_renameProfile", label), () => {
      renaming = p.id;
      render(last);
      $("rename").select();
    }),
    iconButton("remove", t("vpn_removeProfile", label), () => {
      const question = isActive && s.enabled ? "vpn_confirmRemoveActive" : "vpn_confirmRemove";
      if (confirm(t(question, label))) {
        send({ vpn: "removeProfile", id: p.id });
      }
    })
  );
  for (const b of li.children) {
    b.disabled = s.busy;
  }
  return li;
}

// Enter nebo kliknutí jinam uloží, Esc zruší
function renameField(p) {
  const input = document.createElement("input");
  input.type = "text";
  input.id = "rename";
  input.maxLength = 60;
  input.value = p.name;
  input.placeholder = p.endpoint;
  input.setAttribute("aria-label", t("vpn_profileName"));
  const finish = save => {
    if (renaming !== p.id) {
      return; // odebrání pole z okna vyvolá ještě blur
    }
    renaming = "";
    const name = input.value.trim();
    const changed = save && name !== p.name;
    if (changed) {
      p.name = name;
    }
    // jen tento řádek: překreslení celého seznamu by zahodilo kliknutí, které pole opustilo
    input.closest("li").replaceWith(profileRow(last, p));
    if (changed) {
      browser.runtime.sendMessage({ vpn: "renameProfile", id: p.id, name })
        .then(s => (s.error ? render(s) : renderHeader(s)));
    }
  };
  input.addEventListener("keydown", e => {
    if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault(); // Esc by jinak zavřel celé okno
      finish(e.key === "Enter");
    }
  });
  input.addEventListener("blur", () => finish(true));
  return input;
}

function renderProfiles(s) {
  if (renaming && $("rename") && s.profiles.some(p => p.id === renaming)) {
    return; // nepřepsat rozepsaný název
  }
  $("profiles").replaceChildren(...s.profiles.map(p => profileRow(s, p)));
  $("add").disabled = s.busy;
  $("routing").disabled = false;
}

// ---------- Nový profil ----------

// OpenVPN (.ovpn): „remote …“ + „client“ nebo <ca>
function looksLikeOpenVpn(text) {
  return /^\s*remote\s+\S+/im.test(text) && (/^\s*client\s*$/im.test(text) || /<ca>/i.test(text));
}

function looksValid(text) {
  return /\[Interface\]/i.test(text) && /PrivateKey\s*=/i.test(text) &&
    /\[Peer\]/i.test(text) && /Endpoint\s*=/i.test(text);
}

async function readFile(file) {
  if (file.size > 64 * 1024) {
    showError(t("vpn_fileTooBig"));
    return;
  }
  $("conf").value = await file.text();
  $("name").value = file.name.replace(/\.(conf|txt)$/i, "").slice(0, 60);
  showError("");
}

$("save").addEventListener("click", async () => {
  const conf = $("conf").value.trim();
  if (looksLikeOpenVpn(conf)) {
    showError(t("vpn_isOpenVpn"));
    return;
  }
  if (!looksValid(conf)) {
    showError(t("vpn_notWireguard"));
    return;
  }
  $("save").disabled = true;
  $("save").textContent = t("vpn_connecting");
  adding = false;
  const s = await send({ vpn: "setProfile", conf, name: $("name").value.trim() });
  $("save").disabled = false;
  $("save").textContent = t("vpn_saveConnect");
  if (s.error) {
    adding = true;
    render(s);
  } else {
    $("conf").value = "";
    $("name").value = "";
    if (inTab) {
      window.close();
    }
  }
});

$("conf").addEventListener("input", () => showError(""));

// Přetažení souboru do pole
$("conf").addEventListener("dragover", e => {
  e.preventDefault();
  $("conf").classList.add("drag");
});
$("conf").addEventListener("dragleave", () => $("conf").classList.remove("drag"));
$("conf").addEventListener("drop", e => {
  e.preventDefault();
  $("conf").classList.remove("drag");
  const file = e.dataTransfer.files[0];
  if (file) {
    readFile(file);
  }
});

// Výběr souboru: z vyskakovacího okna by ho Firefox zavřel → otevřít v kartě
$("load").addEventListener("click", () => {
  if (inTab) {
    $("file").click();
  } else {
    browser.tabs.create({ url: browser.runtime.getURL("vpn/popup.html?tab=1") });
    window.close();
  }
});
$("file").addEventListener("change", () => {
  if ($("file").files[0]) {
    readFile($("file").files[0]);
  }
});

$("cancel").addEventListener("click", async () => {
  adding = false;
  render(await send({ vpn: "state" }));
});

// ---------- Zapnutí / vypnutí ----------

$("toggle").addEventListener("change", () => {
  waitFor();
  send({ vpn: "toggle" });
});
$("unblock-btn").addEventListener("click", () => send({ vpn: "off" }));

$("routing").addEventListener("click", () => {
  browser.tabs.create({ url: browser.runtime.getURL("settings/settings.html#vpn") });
  if (!inTab) {
    window.close();
  }
});

$("add").addEventListener("click", async () => {
  adding = true;
  render(await send({ vpn: "state" }));
});

send({ vpn: "state" });
setInterval(refresh, 1000);

#!/usr/bin/env bash
# Připraví zdrojáky Mantis Browseru:
#   1. stáhne a ověří zdrojový balík LibreWolfu (Firefox + patche LibreWolfu)
#   2. přejmenuje aplikaci (mantis.exe, vlastní profil – nekoliduje s LibreWolfem)
#   3. nasadí náš branding, nastavení, vzhled a patche
#   4. sestaví mozconfig pro cross-compilaci na Windows
#
# Každé spuštění začíná od čistých zdrojáků (smaže $SRC_DIR).
# Když se nějaká úprava nedá aplikovat (LibreWolf změnil strukturu),
# skript skončí chybou s popisem – nic se tiše nepřeskočí.
#
# --quick: zdrojáky nerozbaluje, v připraveném stromu jen znovu nasadí lehkou vrstvu
#          (extension/, settings/, theme/, číslo sestavení) – build.sh pak přeloží jen
#          změněné soubory (minuty místo ~40 min). Jde jen nad stromem z plné přípravy se
#          stejnými vstupy (verze LibreWolfu, patches/, branding/, skripty přípravy);
#          když se některý změnil, skript skončí a chce plnou přípravu.
set -euo pipefail
source "$(dirname "$0")/config.sh"

quick=false
for arg in "$@"; do
  case "$arg" in
    --quick) quick=true ;;
    *) die "neznámý parametr $arg (umím jen --quick)" ;;
  esac
done

for cmd in curl jq perl patch sha256sum tar; do
  command -v "$cmd" >/dev/null || die "chybí $cmd (spusťte scripts/setup-wsl.sh)"
done

# Otisk všeho, co mění strom jinak než lehká vrstva. MANTIS_RELEASE do otisku nepatří –
# číslo sestavení dosazuje lehká vrstva (extension/version.js).
full_stamp() {
  {
    echo "$LW_VERSION $LW_SOURCE_SHA256"
    grep -v '^MANTIS_RELEASE=' "$REPO_DIR/scripts/config.sh"
    (cd "$REPO_DIR" && find patches branding scripts/prepare-source.sh scripts/prepare-installer.sh \
      scripts/make-icons.sh -type f -print0 | sort -z | xargs -0 sha256sum)
  } | sha256sum | awk '{print $1}'
}
stamp_file="$SRC_DIR/.mantis-prepared"
tarball="$WORK_DIR/download/librewolf-$LW_VERSION.source.tar.gz"
# Soubory LibreWolfu, ke kterým lehká vrstva připojuje. --quick je vrací do původní podoby
# ze zdrojového balíku (mimo strom, aby je build nebalil), jinak by se vrstva připojila dvakrát.
LW_APPENDED=(lw/librewolf.cfg lw/policies.json browser/themes/shared/browser-shared.css)
orig_dir="$SRC_ROOT/.lw-orig"

lw_original() {
  local rel=$1
  [ -f "$SRC_DIR/$rel" ] || die "chybí $rel"
  if $quick; then
    cp "$orig_dir/$rel" "$SRC_DIR/$rel"
  fi
}

# --- Lehká vrstva (plná příprava i --quick) ---------------------------------
layer_settings() {
  local cfg="$SRC_DIR/lw/librewolf.cfg" pol="$SRC_DIR/lw/policies.json"
  lw_original lw/librewolf.cfg
  {
    printf '\n\n/** ---------- Mantis Browser (settings/mantis.cfg) ---------- */\n'
    cat "$REPO_DIR/settings/mantis.cfg"
  } >> "$cfg"

  lw_original lw/policies.json
  # hluboké sloučení objektů (naše položky se přidají k LibreWolfím)
  jq -s '.[0] * .[1]' "$pol" "$REPO_DIR/settings/policies.json" > "$pol.new"
  mv "$pol.new" "$pol"
  jq -e '.policies.ExtensionSettings["uBlock0@raymondhill.net"]' "$pol" >/dev/null \
    || die "po sloučení policies zmizel uBlock Origin"

  # Jiný kanál (config.sh, MANTIS_CHANNEL): stránka ke stažení a název v textech policies
  if [ "$UPDATE_PAGE_URL" != "https://moneyas.cz/mantis/" ]; then
    URL="$UPDATE_PAGE_URL" perl -pi -e 's{"https://moneyas\.cz/mantis/"}{"$ENV{URL}"}g if /^defaultPref\("app\.(update\.url\.manual|releaseNotesURL)/' "$cfg"
    grep -qF "\"app.update.url.manual\", \"$UPDATE_PAGE_URL\"" "$cfg" || die "nepodařilo se nastavit app.update.url.manual pro $MANTIS_CHANNEL"
  fi
  if [ "$APP_DISPLAYNAME" != "Mantis Browser" ]; then
    NAME="$APP_DISPLAYNAME" perl -pi -e 's/Mantis Browser/$ENV{NAME}/g' "$pol"
    jq -e . "$pol" >/dev/null || die "policies.json po přejmenování není platný JSON"
  fi
}

layer_theme() {
  local rel=browser/themes/shared/browser-shared.css
  [ -f "$SRC_DIR/$rel" ] || die "chybí $rel (změnila se struktura Firefoxu?)"
  lw_original "$rel"
  {
    printf '\n/* ---------- Mantis Browser (theme/userChrome.css) ---------- */\n'
    cat "$REPO_DIR/theme/userChrome.css"
  } >> "$SRC_DIR/$rel"
}

# Vestavěné rozšíření Mantis (nová karta, kontrola verzí) – Firefox ho najde
# v builtin-addons/ a nainstaluje sám (generuje built_in_addons.json)
layer_extension() {
  local ext="$SRC_DIR/browser/extensions/$APP_NAME"
  mkdir -p "$ext"
  rm -rf "$ext/extension"
  cp -a "$REPO_DIR/extension" "$ext/extension"
  [ -z "$MANTIS_RELEASE_PUBKEY" ] || [[ "$MANTIS_RELEASE_PUBKEY" =~ ^[A-Za-z0-9+/]{43}=$ ]] \
    || die "MANTIS_RELEASE_PUBKEY v config.sh není veřejný klíč Ed25519 v base64 (scripts/release-key.sh)"
  [ -n "$MANTIS_RELEASE_PUBKEY" ] \
    || warn "MANTIS_RELEASE_PUBKEY je prázdný – build nebude ověřovat podpis vydání (bez instalace jedním kliknutím)"
  LW="$LW_VERSION" REL="$MANTIS_RELEASE" KEY="$MANTIS_RELEASE_PUBKEY" perl -pi -e \
    's/\@LW_VERSION\@/$ENV{LW}/g; s/\@MANTIS_RELEASE\@/$ENV{REL}/g; s/\@RELEASE_PUBKEY\@/$ENV{KEY}/g' \
    "$ext/extension/version.js"
  grep -q "\"$LW_VERSION\"" "$ext/extension/version.js" && grep -q "\"$MANTIS_RELEASE\"" "$ext/extension/version.js" \
    && ! grep -q "@RELEASE_PUBKEY@" "$ext/extension/version.js" \
    || die "nepodařilo se dosadit verzi do extension/version.js"

  # Jiný kanál (config.sh, MANTIS_CHANNEL): aktualizace jen z jeho latest.json, název v textech
  if [ "$MANTIS_CHANNEL" != stable ]; then
    PAGE="$UPDATE_PAGE_URL" BASE="$PUBLISH_URL/" perl -pi -e '
      s{^const LATEST_URL = "[^"]*";}{const LATEST_URL = "$ENV{BASE}latest.json";};
      s{^const DOWNLOAD_PAGE = "[^"]*";}{const DOWNLOAD_PAGE = "$ENV{PAGE}";};
      s{^const DOWNLOAD_BASE = "[^"]*";}{const DOWNLOAD_BASE = "$ENV{BASE}";};
    ' "$ext/extension/background.js"
    grep -qF "const LATEST_URL = \"$PUBLISH_URL/latest.json\";" "$ext/extension/background.js" \
      && grep -qF "const DOWNLOAD_PAGE = \"$UPDATE_PAGE_URL\";" "$ext/extension/background.js" \
      && grep -qF "const DOWNLOAD_BASE = \"$PUBLISH_URL/\";" "$ext/extension/background.js" \
      || die "nepodařilo se přesměrovat aktualizace v extension/background.js na kanál $MANTIS_CHANNEL"
    # „Mantis Browser“ i „Mantis Browseru“ → nesklonný název kanálu
    NAME="$APP_DISPLAYNAME" perl -pi -e 's/Mantis Browser(u)?/$ENV{NAME}/g' \
      "$ext"/extension/_locales/*/messages.json
    for f in "$ext"/extension/_locales/*/messages.json; do
      jq -e . "$f" >/dev/null || die "$f po přejmenování není platný JSON"
    done
  fi
}

if $quick; then
  info "Rychlá příprava (--quick): extension/, settings/, theme/ a sestavení $MANTIS_RELEASE"
  obj="$SRC_DIR/obj-x86_64-pc-windows-msvc"
  [ -f "$stamp_file" ] && [ -d "$obj" ] \
    || die "v $SRC_DIR není strom z plné přípravy s hotovým buildem – spusťte scripts/prepare-source.sh bez --quick"
  [ "$(cat "$stamp_file")" = "$(full_stamp)" ] \
    || die "od plné přípravy se změnila verze LibreWolfu, patches/, branding/ nebo skripty přípravy – spusťte scripts/prepare-source.sh bez --quick"
  for rel in "${LW_APPENDED[@]}"; do
    ! grep -qF "+++ b/$rel" "$REPO_DIR"/patches/*.patch 2>/dev/null \
      || die "patch mění $rel – --quick by ho vrátil do původní podoby; spusťte plnou přípravu"
  done
  [ -f "$tarball" ] && [ "$(sha256sum "$tarball" | awk '{print $1}')" = "$LW_SOURCE_SHA256" ] \
    || die "chybí ověřený zdrojový balík $tarball – spusťte plnou přípravu (bez --quick)"
  if [ ! -w "$SRC_DIR/browser/extensions" ] || [ ! -w "$obj" ]; then
    sudo chown -R "$(id -u):$(id -g)" "$SRC_DIR"   # po buildu v Dockeru mohou soubory patřit rootovi
  fi
  rm -rf "$orig_dir"
  mkdir -p "$orig_dir"
  tar xf "$tarball" -C "$orig_dir" --strip-components=1 \
    "${LW_APPENDED[@]/#/librewolf-$LW_VERSION/}" \
    || die "v $tarball chybí některý z ${LW_APPENDED[*]}"
  layer_settings
  layer_theme
  layer_extension
  # Smazané soubory rozšíření by v sestavené kopii zůstaly – zahodit ji, ať ji build vytvoří znovu
  rm -rf "$obj/dist/bin/browser/chrome/browser/builtin-addons/$APP_NAME"
  touch "$SRC_DIR/browser/extensions/$APP_NAME/jar.mn"
  info "Zdrojáky připravené (rychle): $SRC_DIR"
  echo "Další krok: scripts/build.sh"
  exit 0
fi

# ---------------------------------------------------------------------------
info "1/7 Zdrojový balík LibreWolfu $LW_VERSION"
dl="$WORK_DIR/download"
tarball="$dl/librewolf-$LW_VERSION.source.tar.gz"
mkdir -p "$dl"
if [ ! -f "$tarball" ]; then
  curl -fL --retry 3 -o "$tarball.part" "$LW_SOURCE_URL"
  mv "$tarball.part" "$tarball"
fi
[[ "$LW_SOURCE_SHA256" =~ ^[0-9a-f]{64}$ ]] \
  || die "v config.sh chybí LW_SOURCE_SHA256 (scripts/check-update.sh --apply ho doplní)"
actual=$(sha256sum "$tarball" | awk '{print $1}')
[ "$LW_SOURCE_SHA256" = "$actual" ] \
  || die "SHA-256 balíku nesedí s LW_SOURCE_SHA256 v config.sh – smažte $tarball a zkuste znovu; když se to opakuje, balík na serveru se změnil – nepokračujte"

info "2/7 Rozbaluji do $SRC_DIR"
if [ -e "$SRC_ROOT" ] && [ ! -w "$SRC_ROOT" ]; then
  sudo rm -rf "$SRC_ROOT"   # po buildu v Dockeru mohou soubory patřit rootovi
fi
rm -rf "$SRC_ROOT"
mkdir -p "$SRC_ROOT"
tar xf "$tarball" -C "$SRC_ROOT"
[ -d "$SRC_DIR" ] || die "v balíku chybí složka librewolf-$LW_VERSION"

# Překlady (--with-l10n-base=lw/l10n). Balík LibreWolfu je obsahuje; kdyby ne,
# doplníme je z Mozilly, jinak by package-multi-locale nevyrobil češtinu.
for loc in $LOCALES; do
  [ "$loc" = "en-US" ] && continue
  if [ ! -d "$SRC_DIR/lw/l10n/$loc" ]; then
    warn "v balíku chybí překlad $loc – stahuji firefox-l10n"
    command -v git >/dev/null || die "chybí git"
    rm -rf "$SRC_DIR/lw/l10n.tmp"
    git clone --depth 1 https://github.com/mozilla-l10n/firefox-l10n.git "$SRC_DIR/lw/l10n.tmp"
    mkdir -p "$SRC_DIR/lw/l10n"
    cp -rn "$SRC_DIR/lw/l10n.tmp/." "$SRC_DIR/lw/l10n/"
    rm -rf "$SRC_DIR/lw/l10n.tmp"
    [ -d "$SRC_DIR/lw/l10n/$loc" ] || die "překlad $loc se nepodařilo doplnit"
  fi
done

# ---------------------------------------------------------------------------
info "3/7 Přejmenování LibreWolf → $APP_DISPLAYNAME"
# mozconfig: název exe, branding, remoting (aby okna nekolidovala s LibreWolfem)
replace mozconfig "--with-app-name=librewolf"            "--with-app-name=$APP_NAME"
replace mozconfig "--with-branding=browser/branding/librewolf" "--with-branding=browser/branding/$APP_NAME"
replace mozconfig "MOZ_APP_REMOTINGNAME=LibreWolf"       "MOZ_APP_REMOTINGNAME=$APP_BASENAME"
# vendor a název profilu (LibreWolf je nastavuje patchem moz-configure.patch)
replace toolkit/moz.configure 'default="LibreWolf"'      "default=\"$APP_BASENAME\""
replace toolkit/moz.configure 'default="librewolf"'      "default=\"$APP_NAME\""
# cesty ke složkám aplikace (patch mozilla_dirs.patch)
replace toolkit/xre/nsXREDirProvider.cpp '"LibreWolf"'   "\"$APP_BASENAME\""
replace toolkit/xre/nsXREDirProvider.cpp '.librewolf'    ".$APP_NAME"
# uživatelský soubor s přepsáním nastavení: %USERPROFILE%\.mantis\mantis.overrides.cfg
replace extensions/pref/autoconfig/src/prefcalls.js '.librewolf/librewolf.overrides.cfg' ".$APP_NAME/$APP_NAME.overrides.cfg"

# ---------------------------------------------------------------------------
info "4/7 Branding"
brand="$SRC_DIR/browser/branding/$APP_NAME"
cp -a "$SRC_DIR/browser/branding/librewolf" "$brand"

cat > "$brand/configure.sh" <<EOF
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

MOZ_APP_NAME=$APP_NAME
MOZ_APP_BASENAME=$APP_BASENAME
MOZ_APP_DISPLAYNAME=$APP_BASENAME
MOZ_APP_REMOTINGNAME=$APP_NAME
EOF

icons="$WORK_DIR/icons"
rm -rf "$icons"
"$REPO_DIR/scripts/make-icons.sh" "$icons"
# kopírujeme jen soubory, které v brandingu LibreWolfu existují (build je očekává)
(cd "$icons" && find . -type f) | while read -r f; do
  if [ -f "$brand/$f" ]; then cp "$icons/$f" "$brand/$f"; else warn "branding nepoužívá $f – přeskočeno"; fi
done

# Texty: „LibreWolf“ → „Mantis Browser“, výrobce jen „Mantis“
brand_texts=$(find "$brand/locales" "$SRC_DIR/lw/l10n" -path '*branding*' \
  \( -name 'brand.ftl' -o -name 'brand.properties' -o -name 'brand.dtd' \) 2>/dev/null || true)
[ -n "$brand_texts" ] || die "nenašel jsem soubory brand.ftl/properties/dtd"
# Celý soubor najednou (-0777): v některých jazycích (cs) má -vendor-short-name
# víceřádkovou hodnotu s pády a atributy (odsazené řádky) – nahradí se celý term.
for f in $brand_texts; do
  NAME="$APP_DISPLAYNAME" VENDOR="$APP_BASENAME" perl -0777 -pi -e '
    s/LibreWolf/$ENV{NAME}/g;
    s/^-vendor-short-name[ \t]*=.*\n(?:[ \t]+.*\n)*/-vendor-short-name = $ENV{VENDOR}\n/mg;
    s/^(vendorShortName[ \t]*=[ \t]*).*/$1$ENV{VENDOR}/mg;
    s/(<!ENTITY\s+vendorShortName\s+")[^"]*/$1$ENV{VENDOR}/g;
  ' "$f"
done
for f in $brand_texts; do
  case "$f" in
    *.ftl) grep -qE "^-vendor-short-name = $APP_BASENAME\$" "$f" || ! grep -q '^-vendor-short-name' "$f" \
      || die "přejmenování výrobce v $f se nepovedlo" ;;
  esac
done
grep -q "$APP_DISPLAYNAME" "$brand/locales/en-US/brand.ftl" || die "přejmenování v brand.ftl se nepovedlo"

# Texty, které LibreWolf přidává do UI s názvem napevno (sekce „LibreWolf“ v nastavení,
# okno O aplikaci…) → Mantis Browser. Firefox sám „LibreWolf“ v textech nemá, takže stačí
# soubory, které to slovo obsahují (ID zpráv jako pane-librewolf-title2 zůstanou – malá
# písmena). Pravidlo Microsoft Store 10.1.1: nevydávat se za jiný produkt.
lw_texts=$(grep -rlF --include='*.ftl' --include='*.properties' --include='*.dtd' 'LibreWolf' \
  "$SRC_DIR/browser/locales/en-US" "$SRC_DIR/toolkit/locales/en-US" "$SRC_DIR/lw/l10n" 2>/dev/null \
  | grep -v '/branding/' || true)
if [ -n "$lw_texts" ]; then
  for f in $lw_texts; do
    NAME="$APP_DISPLAYNAME" perl -pi -e 's/LibreWolf/$ENV{NAME}/g' "$f"
  done
  echo "    „LibreWolf“ → „$APP_DISPLAYNAME“ v $(printf '%s\n' "$lw_texts" | grep -c .) souborech s texty"
else
  warn "v textech UI jsem nenašel „LibreWolf“ – změnila se struktura překladů LibreWolfu?"
fi

# Ikony s logem LibreWolfu / Firefoxu v UI → kudlanka (pravidlo Storu 10.1.1, známka Firefoxu):
#  - sidebar/librewolf.svg = chrome://browser/skin/sidebar/firefox.svg (jar.inc.mn): Nastavení →
#    O aplikaci, Vzhled, Jazyky, nabídka postranního panelu; sidebar/firefox.svg pro jistotu taky
#  - preferences/category-librewolf.svg: sekce Mantis Browser v Nastavení (LibreWolf 161.0.1-1
#    vlastní sekci v Nastavení zrušil – pak ikona není a nic na ni neodkazuje)
#  - icons/window-firefox.svg (okno s logem Firefoxu): Nastavení → Domů, nová karta
#  - aboutdebugging-firefox-librewolf.svg: about:debugging → „Tento Mantis Browser“
for f in browser/themes/shared/sidebar/librewolf.svg browser/themes/shared/sidebar/firefox.svg; do
  [ -f "$SRC_DIR/$f" ] || die "chybí $f – změnily se ikony LibreWolfu?"
  cp "$REPO_DIR/branding/logo-mono.svg" "$SRC_DIR/$f"
done
category_icon=browser/themes/shared/preferences/category-librewolf.svg
if [ -f "$SRC_DIR/$category_icon" ]; then
  cp "$REPO_DIR/branding/logo-mono.svg" "$SRC_DIR/$category_icon"
elif grep -rqs "category-librewolf" "$SRC_DIR/browser/themes/shared/jar.inc.mn" "$SRC_DIR/browser/components/preferences"; then
  die "chybí $category_icon, ale Nastavení na ni odkazuje – změnily se ikony LibreWolfu?"
else
  echo "    LibreWolf už nemá vlastní sekci v Nastavení – ikona sekce se nemění"
fi
[ -f "$SRC_DIR/browser/themes/shared/icons/window-firefox.svg" ] || die "chybí icons/window-firefox.svg"
cp "$REPO_DIR/branding/window.svg" "$SRC_DIR/browser/themes/shared/icons/window-firefox.svg"
[ -f "$SRC_DIR/devtools/client/themes/images/aboutdebugging-firefox-librewolf.svg" ] || die "chybí aboutdebugging-firefox-librewolf.svg"
cp "$REPO_DIR/branding/logo.svg" "$SRC_DIR/devtools/client/themes/images/aboutdebugging-firefox-librewolf.svg"

# Obecná nápověda → stránka Mantisu ($HELP_URL česky, $HELP_URL_EN v ostatních jazycích):
# témata „preferences“ (Nastavení → Nápověda, Podpora → Získat pomoc, „Potřebujete pomoc?“
# ve výsledcích hledání) a „firefox-help“ (Nápověda → Získat pomoc, F1). Ostatní témata
# („Zjistit více“) dál přes app.support.baseURL. moz-support-link běží i v obsahových
# stránkách about: bez Services – tam jazyk podle <html lang> (nastavuje ho Fluent).
replace toolkit/content/widgets/moz-support-link/moz-support-link.mjs \
  '    let base = MozSupportLink.SUPPORT_URL + supportPage;' \
  "    // Mantis: obecná nápověda na vlastní stránku (česky / anglicky)
    let mantisLocale = globalThis.Services?.locale.appLocaleAsBCP47 ?? document.documentElement.lang ?? \"\";
    let base = [\"preferences\", \"firefox-help\"].includes(supportPage)
      ? (mantisLocale.startsWith(\"cs\") ? \"$HELP_URL\" : \"$HELP_URL_EN\")
      : MozSupportLink.SUPPORT_URL + supportPage;"
replace browser/base/content/utilityOverlay.js \
  '  var url = Services.urlFormatter.formatURLPref("app.support.baseURL");' \
  "  // Mantis: obecná nápověda na vlastní stránku (česky / anglicky)
  if (aHelpTopic == \"firefox-help\" || aHelpTopic == \"preferences\") {
    return Services.locale.appLocaleAsBCP47.startsWith(\"cs\") ? \"$HELP_URL\" : \"$HELP_URL_EN\";
  }
  var url = Services.urlFormatter.formatURLPref(\"app.support.baseURL\");"

# Texty z policies.json jsou česky (policies nejdou přeložit) → v jiných jazycích anglicky.
# Nabídka Nápověda (menu i ☰ → Nápověda, které položky kopíruje):
replace browser/base/content/utilityOverlay.js \
  '    menuitem.setAttribute("label", supportMenu.Title);' \
  "    // Mantis: název z policies je česky, v jiných jazycích anglický
    menuitem.setAttribute(
      \"label\",
      Services.locale.appLocaleAsBCP47.startsWith(\"cs\") ? supportMenu.Title : \"$SUPPORT_MENU_TITLE_EN\"
    );"
# Hláška policy ExtensionSettings[\"*\"].blocked_install_message (jediná v policies.json:
# jazykové balíčky; stejný řádek je ve browser-addons.js dvakrát, replace nahradí oba):
replace browser/base/content/browser-addons.js \
  'messageString += " " + extensionSettings.blocked_install_message;' \
  "messageString += \" \" + (Services.locale.appLocaleAsBCP47.startsWith(\"cs\") ? extensionSettings.blocked_install_message : \"$BLOCKED_INSTALL_MESSAGE_EN\"); // Mantis: česky / anglicky"

# ---------------------------------------------------------------------------
info "5/7 Nastavení a policies"
layer_settings

# ---------------------------------------------------------------------------
info "6/7 Vzhled a vlastní patche"
layer_theme

# Připnutá rozšíření do 2. řádku (lišta záložek) místo horní lišty:
# tlačítko „Připnout na lištu“, zaškrtávátko po instalaci i default_area "navbar"
replace browser/base/content/browser-addons.js \
  "? CustomizableUI.AREA_NAVBAR" "? CustomizableUI.AREA_BOOKMARKS"
replace browser/base/content/browser-addons.js \
  "if (shouldPinToToolbar && area !== CustomizableUI.AREA_NAVBAR)" \
  "if (shouldPinToToolbar && area !== CustomizableUI.AREA_BOOKMARKS)"
replace browser/components/extensions/parent/ext-browserAction.js \
  "navbar: CustomizableUI.AREA_NAVBAR," "navbar: CustomizableUI.AREA_BOOKMARKS,"

layer_extension
ext="$SRC_DIR/browser/extensions/$APP_NAME"
cat > "$ext/moz.build" <<'EOF'
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

JAR_MANIFESTS += ["jar.mn"]
EOF
cat > "$ext/jar.mn" <<EOF
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

browser.jar:
    builtin-addons/$APP_NAME/ (extension/**)
EOF
replace browser/extensions/moz.build "DIRS += [" "DIRS += [
    \"$APP_NAME\","

# Stránky vestavěného rozšíření Mantis jako vnitřní stránky prohlížeče: Firefox u stránek
# rozšíření ukazuje v adresním řádku „Rozšíření (Mantis)“ (i na nové kartě – ochrana proti
# podvrženým novým kartám cizích rozšíření). Jen pro Mantis: nová karta bez štítku (jako
# about:newtab), ostatní stránky (nastavení, uvítání) s logem a názvem prohlížeče.
# Cizí rozšíření beze změny.
replace browser/components/urlbar/content/UrlbarInputBase.mjs \
  '          lazy.ExtensionUtils.isExtensionUrl(uri) ||' \
  '          (lazy.ExtensionUtils.isExtensionUrl(uri) && WebExtensionPolicy.getByURI(uri)?.id !== "mantis@mantis.browser") || // Mantis'
replace browser/base/content/browser-siteIdentity.js \
  '      !ExtensionUtils.isExtensionUrl(this._uri)' \
  '      (!ExtensionUtils.isExtensionUrl(this._uri) || WebExtensionPolicy.getByURI(this._uri)?.id === "mantis@mantis.browser") // Mantis'
replace browser/base/content/browser-siteIdentity.js \
  '    } else if (this._pageExtensionPolicy) {
      // This is a WebExtension page.' \
  '    } else if (this._pageExtensionPolicy?.id === "mantis@mantis.browser") {
      // Mantis: vlastní stránky jako vnitřní stránky prohlížeče
      this._identityBox.className = "chromeUI";
      icon_label = document.getElementById("bundle_brand").getString("brandShorterName");
    } else if (this._pageExtensionPolicy) {
      // This is a WebExtension page.'

# Mantis ze seznamu na stránce Doplňky (about:addons) vynechat – je součástí prohlížeče jako
# vestavěná rozšíření Firefoxu. Manifest „hidden“ nejde: skryté rozšíření nesmí mít tlačítka
# (VPN, Otevřít v jiném prohlížeči). Klávesové zkratky Mantisu zůstávají ve správě zkratek.
replace toolkit/mozapps/extensions/content/aboutaddons.mjs \
  '!addon.hidden &&' \
  '!addon.hidden && addon.id !== "mantis@mantis.browser" &&'

# Výchozí rozložení lišt (settings/mantis.cfg) předpokládá tuto verzi CustomizableUI
cui="$SRC_DIR/browser/components/customizableui/CustomizableUI.sys.mjs"
grep -qE 'kVersion = 26;' "$cui" || warn "CustomizableUI už nemá kVersion 26 – zkontrolujte browser.uiCustomization.state v settings/mantis.cfg"

shopt -s nullglob
for p in "$REPO_DIR"/patches/*.patch; do
  echo "    patch $(basename "$p")"
  (cd "$SRC_DIR" && patch -p1 --forward --batch -i "$p") || die "patch $(basename "$p") nejde aplikovat"
done
shopt -u nullglob

# Instalátor (NSIS): názvy, bez pingů Mozille, registrace VPN
"$REPO_DIR/scripts/prepare-installer.sh"

# MSIX (Microsoft Store, build.sh --msix). msix.py je už upravený patchem LibreWolfu
# msix.patch (identita, distribution/, verze); navíc název balíčku z MSIX_DISPLAYNAME
# („Mantis Browser“ – musí sedět s názvem v Partner Center) místo Name z application.ini.
# Jen varování: normální build (zip, NSIS) MSIX nepotřebuje.
msix_py=python/mozbuild/mozbuild/repackaging/msix.py
if grep -qF '    displayname = displayname or first' "$SRC_DIR/$msix_py" 2>/dev/null; then
  replace "$msix_py" '    displayname = displayname or first' \
    '    displayname = displayname or os.environ.get("MANTIS_MSIX_DISPLAYNAME") or first'
else
  warn "$msix_py se změnil – MSIX by se jmenoval „$APP_BASENAME“ místo „$MSIX_DISPLAYNAME“"
fi

# ---------------------------------------------------------------------------
info "7/7 mozconfig pro Windows"
winmoz="$WORK_DIR/download/windows.mozconfig"
[[ "$BSYS6_MOZCONFIG_SHA256" =~ ^[0-9a-f]{64}$ ]] \
  || die "v config.sh chybí BSYS6_MOZCONFIG_SHA256 (scripts/check-update.sh --apply ho doplní)"
curl -fsSL --retry 3 -o "$winmoz" "$BSYS6_MOZCONFIG_URL" \
  || die "nepodařilo se stáhnout windows.mozconfig z tagu $LW_VERSION ($BSYS6_MOZCONFIG_URL)"
[ "$(sha256sum "$winmoz" | awk '{print $1}')" = "$BSYS6_MOZCONFIG_SHA256" ] \
  || die "SHA-256 windows.mozconfig nesedí s BSYS6_MOZCONFIG_SHA256 v config.sh – soubor na serveru se změnil, nepokračujte a zkontrolujte bsys6"
{
  printf '\n# ---------- Windows x86_64 (bsys6 assets/windows.mozconfig) ----------\n'
  echo "ac_add_options --target=x86_64-pc-windows-msvc"
  cat "$winmoz"
} >> "$SRC_DIR/mozconfig"

full_stamp > "$stamp_file"
info "Zdrojáky připravené: $SRC_DIR"
echo "Další krok: scripts/build.sh (příště, když se změní jen extension/, settings/ nebo theme/: prepare-source.sh --quick)"

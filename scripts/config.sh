# Společné nastavení build skriptů (načítá se přes `source`).

# Verze LibreWolfu, nad kterou stavíme (= Firefox 157.0, LibreWolf release 1).
# Při přechodu na novou verzi změnit tady a ověřit, že prepare-source.sh projde.
LW_VERSION="162.0-1"
# Pořadí sestavení Mantisu nad touto verzí LibreWolfu. Zvýšit při každém zveřejnění
# buildu se stejnou LW_VERSION (jinak ho nainstalované prohlížeče nepoznají jako nový),
# při změně LW_VERSION vrátit na 1. (1 = první build 2026-09-23, bez kontroly moneyas.cz)
MANTIS_RELEASE=1
LW_FORGE="https://librewolf.dev"
LW_SOURCE_URL="$LW_FORGE/api/packages/librewolf/generic/librewolf-source/$LW_VERSION/librewolf-$LW_VERSION.source.tar.gz"
# SHA-256 zdrojového balíku, zapsaný v repozitáři (check-update.sh --apply ho aktualizuje).
# Balík se ověřuje proti této hodnotě, ne jen proti souboru .sha256sum ze stejného
# serveru – podvržený server by musel podvrhnout i commit v tomto repozitáři.
LW_SOURCE_SHA256="a19a267b051e6f249454f95ef4d674e2a37d63656fe31a34f1cad66de8aa9834"
# Hlavní klíč „LibreWolf Maintainers <gpg@librewolf.net>“ (keys.openpgp.org, ověřený e-mail),
# jehož podklíč podepisuje zdrojové balíky (.sig). check-update.sh --apply podpis ověří dřív,
# než zapíše nový LW_SOURCE_SHA256 – .sha256sum ze stejného serveru by podvržený balík neodhalil.
LW_SIGNING_KEY_FPR="662E3CDD6FE329002D0CA5BB40339DD82B12EF16"

# Veřejný klíč Ed25519 pro podpis vydání (latest.json), base64 z scripts/release-key.sh.
# Prohlížeč s tímto klíčem nabídne instalaci jedním kliknutím jen u podepsaného vydání.
# Prázdný = build bez ověřování podpisu (aktualizace jen odkazem na stránku ke stažení).
# Soukromý klíč nikdy do repozitáře – leží jen u vydavatele (~/.config/mantis/release-key.pem).
MANTIS_RELEASE_PUBKEY="IzYr0mAy25gKYJtc2RS4Tx5UwvyVQZSCaMWRUqhUVvg="
# windows.mozconfig z buildovacího systému LibreWolfu (bsys6), jen z tagu stejné verze.
# Připojí se k mozconfig, který mach spouští jako shell – proto se ověřuje proti SHA-256
# zapsanému tady (check-update.sh --apply ho aktualizuje spolu s LW_VERSION), ne jen přes HTTPS.
BSYS6_MOZCONFIG_URL="$LW_FORGE/librewolf/bsys6/raw/tag/$LW_VERSION/assets/windows.mozconfig"
BSYS6_MOZCONFIG_SHA256="e2b81a37af4a570b5a78d858ecaa291c52526602cde54633f705fedcc700fa2b"
# Docker image se všemi nástroji pro cross-compilaci na Windows. Připnutý digestem: tag
# „windows“ se mění, digest ne. Nový digest: scripts/check-update.sh --pin-images
BSYS6_IMAGE="librewolf.dev/librewolf/bsys6:windows@sha256:7f891d14160f00faddb5a723c78ef4092b1c0c8fa4f0b5333e7796bbcf073285"

# VPN: wireproxy (WireGuard → SOCKS5), binárka pro Windows z GitHub releases
WIREPROXY_VERSION="v1.1.3"
WIREPROXY_URL="https://github.com/windtf/wireproxy/releases/download/$WIREPROXY_VERSION/wireproxy_windows_amd64.tar.gz"
WIREPROXY_LICENSE_URL="https://raw.githubusercontent.com/windtf/wireproxy/$WIREPROXY_VERSION/LICENSE"
WIREPROXY_SHA256="bce041ea9fe0f8a3351301dcbe29cdf6a523bb25cf9c62f17ebb5699a8051d0f"
# Docker image s Go pro kompilaci VPN pomocníka (vpn/host), připnutý digestem.
# Opravy bezpečnostních chyb ve standardní knihovně Go se do pomocníka dostanou jen novým
# překladem – před vydáním spusťte scripts/check-update.sh --pin-images (posune na nejnovější Go 1.x).
GO_IMAGE="golang:1.27.5@sha256:69a66737734b5ce5a8fd0d5f4a6f2cfa052d4c5771d9617947b0603680551deb"

# Názvy – interní názvy bez mezer (exe, profil), zobrazovaný název s mezerou.
APP_NAME="mantis"                 # mantis.exe, %APPDATA%\mantis
APP_BASENAME="Mantis"             # vendor, remoting, registry
APP_DISPLAYNAME="Mantis Browser"  # název v UI (brand.ftl)

# Jazyky, které se přibalí (UI se řídí jazykem Windows)
LOCALES="cs en-US"
# Jazyk instalátoru (NSIS umí jen jeden)
INSTALLER_LOCALE="cs"

# Microsoft Store (MSIX): ./scripts/build.sh --msix
# Identita z Partner Center → Mantis Browser → Product identity (opsaná 2026-09-24).
# MSIX_STORE=true (výchozí): balíček k nahrání do Storu (Store ho podepíše). Pro místní
#   test ho podepište testovacím certifikátem: scripts/sign-msix-test.sh.
# MSIX_STORE=false: nepodepsaný balíček (k vydavateli OID pro Add-AppxPackage -AllowUnsigned).
#   Prohlížeč ho NEJDE nainstalovat – nepodepsaný balíček nesmí mít „Executable activations“
#   (COM server, upozornění, startovní úloha…), které Firefox v manifestu má (0x80073D2B).
MSIX_STORE=${MSIX_STORE:-true}
MSIX_IDENTITY_NAME="Moneyas.MantisBrowser"
MSIX_PUBLISHER="CN=C7B646C8-A659-496B-ABF8-666877012789"
MSIX_PUBLISHER_DISPLAY_NAME="Moneyas"
# Název balíčku (Start, Store) – musí odpovídat názvu rezervovanému v Partner Center
MSIX_DISPLAYNAME="Mantis Browser"

# Zveřejnění instalátoru na webu (scripts/publish-installer.sh).
# Server a složku nastavte v scripts/config.local.sh (není v gitu), např.:
#   PUBLISH_HOST="uzivatel@server"
#   PUBLISH_DIR="/var/www/web/mantis/download"
PUBLISH_HOST=""
PUBLISH_DIR=""
PUBLISH_FILE="Mantis-Browser-Setup.exe"
PUBLISH_URL="https://moneyas.cz/mantis/download"
# Obecná nápověda (Nastavení → Nápověda / Získat pomoc, Nápověda → Získat pomoc, F1).
# „Zjistit více“ u jednotlivých voleb vede dál na nápovědu Mozilly (app.support.baseURL).
# Česky HELP_URL, v ostatních jazycích prohlížeče HELP_URL_EN.
HELP_URL="https://moneyas.cz/mantis/napoveda/"
HELP_URL_EN="https://moneyas.cz/mantis/help/"

# Texty z settings/policies.json jsou česky; policies nejdou přeložit, proto je
# prepare-source.sh v jiných jazycích prohlížeče nahradí těmito (nabídka Nápověda,
# hláška při pokusu nainstalovat jazykový balíček).
SUPPORT_MENU_TITLE_EN="Mantis Browser – report a problem"
BLOCKED_INSTALL_MESSAGE_EN="Mantis Browser doesn't allow installing language packs – Czech and English are already built in."

# Pracovní složka – musí být na disku WSL (ext4), ne na /mnt/c
WORK_DIR="${WORK_DIR:-$HOME/mantis-work}"
SRC_DIR="$WORK_DIR/src/librewolf-$LW_VERSION"
# Kořen zdrojáků (prepare-source.sh ho při plné přípravě smaže a rozbalí znovu)
SRC_ROOT="$WORK_DIR/src"
OUT_DIR="$WORK_DIR/out"

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Místní přepsání (soukromé údaje, jiné cesty) – v .gitignore
# shellcheck source=/dev/null
[ -f "$REPO_DIR/scripts/config.local.sh" ] && source "$REPO_DIR/scripts/config.local.sh"

# Kanál Mantis Experimental: MANTIS_CHANNEL=experimental před každým skriptem, např.
#   MANTIS_CHANNEL=experimental ./scripts/prepare-source.sh && MANTIS_CHANNEL=experimental ./scripts/build.sh
# Samostatný prohlížeč vedle Mantis Browseru: vlastní exe, profil (%APPDATA%\MantisExperimental),
# složka instalace, zdrojáky i výstup, vlastní stránka a latest.json na moneyas.cz/mantis/experimental/
# (aktualizace hledá jen tam). Klíč pro podpis vydání a VPN pomocník (cz.mantis.vpn) jsou společné.
MANTIS_CHANNEL="${MANTIS_CHANNEL:-stable}"
UPDATE_PAGE_URL="https://moneyas.cz/mantis/"
case "$MANTIS_CHANNEL" in
  stable) ;;
  experimental)
    APP_NAME="mantis-experimental"
    APP_BASENAME="MantisExperimental"
    APP_DISPLAYNAME="Mantis Experimental"
    PUBLISH_FILE="Mantis-Experimental-Setup.exe"
    PUBLISH_URL="https://moneyas.cz/mantis/experimental/download"
    UPDATE_PAGE_URL="https://moneyas.cz/mantis/experimental/"
    # vedle stabilní složky: …/mantis/download → …/mantis/experimental/download
    PUBLISH_DIR="${PUBLISH_DIR_EXPERIMENTAL:-${PUBLISH_DIR:+${PUBLISH_DIR%/download}/experimental/download}}"
    SUPPORT_MENU_TITLE_EN="Mantis Experimental – report a problem"
    BLOCKED_INSTALL_MESSAGE_EN="Mantis Experimental doesn't allow installing language packs – Czech and English are already built in."
    SRC_ROOT="$WORK_DIR/src-experimental"
    SRC_DIR="$SRC_ROOT/librewolf-$LW_VERSION"
    OUT_DIR="$WORK_DIR/out-experimental"
    ;;
  *) echo "CHYBA: neznámý MANTIS_CHANNEL=$MANTIS_CHANNEL (stable nebo experimental)" >&2; exit 1 ;;
esac

die()  { echo "CHYBA: $*" >&2; exit 1; }
info() { echo "==> $*"; }
warn() { echo "Varování: $*" >&2; }

# Nahradí text v souboru v $SRC_DIR; selže, pokud tam hledaný text není.
replace() {
  local file="$SRC_DIR/$1" from="$2" to="$3"
  [ -f "$file" ] || die "soubor $1 neexistuje (změnila se struktura LibreWolfu?)"
  grep -qF -- "$from" "$file" || die "v $1 chybí '$from' (změnila se struktura LibreWolfu?)"
  FROM="$from" TO="$to" perl -0pi -e 's/\Q$ENV{FROM}\E/$ENV{TO}/g' "$file"
}

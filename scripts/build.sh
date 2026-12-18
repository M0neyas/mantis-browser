#!/usr/bin/env bash
# Zkompiluje připravené zdrojáky v Docker image LibreWolfu a zabalí je do zipu.
# Předpoklad: scripts/prepare-source.sh proběhl.
#
# Výstup: $OUT_DIR/mantis-*.win64.zip (rozbalit a spustit mantis.exe),
# $OUT_DIR/mantis-*.win64.installer.exe (instalátor) a kopie do složky
# Stažené soubory ve Windows. Celý výpis: $OUT_DIR/build.log
#
# --msix: navíc balíček MSIX pro Microsoft Store (viz STORE.md). Pro místní test ho
#         podepište testovacím certifikátem: scripts/sign-msix-test.sh.
set -euo pipefail
source "$(dirname "$0")/config.sh"

# sccache (Mozilla): mezipaměť překladu C/C++ a Rustu. Obraz bsys6 ho nemá, proto statická
# binárka z GitHub releases ověřená SHA-256 a připojená do kontejneru jen pro čtení. Mezipaměť
# přežije --rm kontejneru i plnou přípravu zdrojáků (ta smaže obj-…); po zaplnění se mažou nejdéle
# nepoužité položky. Vypnutí: MANTIS_SCCACHE=false ./scripts/build.sh
# (Tady, ne v config.sh: změna config.sh by zneplatnila připravené zdrojáky pro --quick.)
SCCACHE_VERSION="v0.21.0"
SCCACHE_URL="https://github.com/mozilla/sccache/releases/download/$SCCACHE_VERSION/sccache-$SCCACHE_VERSION-x86_64-unknown-linux-musl.tar.gz"
SCCACHE_SHA256="178e37c0b0d48f8f95f72b6ea9e1f2c1327be93822dc98de36d25c851dc65c80"
MANTIS_SCCACHE="${MANTIS_SCCACHE:-true}"
SCCACHE_CACHE_SIZE="${SCCACHE_CACHE_SIZE:-25G}"

build_msix=false
for arg in "$@"; do
  case "$arg" in
    --msix) build_msix=true ;;
    *) die "neznámý parametr $arg (umím jen --msix)" ;;
  esac
done

# Verze MSIX ve tvaru A.B.C.D (čísla ≤ 65535, poslední 0). Stejně jako get_embedded_version
# v msix.py: X.Y.Z-R → X.(100Y+Z).(100R).0 – ten převod ale mach dělá, jen když --version
# nedostane, takže ho počítáme sami. R = 100 × release LibreWolfu + MANTIS_RELEASE,
# aby sestavení nad stejným LibreWolfem rostla (156.0.1-1, sestavení 3 → 156.1.10300.0).
lw_rel=${LW_VERSION##*-}
IFS=. read -r v_major v_minor v_patch <<< "${LW_VERSION%-*}"
msix_version="$v_major.$(( 100 * v_minor + ${v_patch:-0} )).$(( (lw_rel * 100 + MANTIS_RELEASE) * 100 )).0"
[[ "$msix_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.0$ ]] && (( (lw_rel * 100 + MANTIS_RELEASE) * 100 <= 65535 )) \
  || die "verze MSIX $msix_version není platná (čísla ≤ 65535)"
msix_unsigned=""
$MSIX_STORE || msix_unsigned="--unsigned"

[ -f "$SRC_DIR/mozconfig" ] || die "chybí připravené zdrojáky – nejdřív spusťte scripts/prepare-source.sh"

# Docker: bez systemd ve WSL se po restartu sám nespustí
if ! docker info >/dev/null 2>&1; then
  info "Spouštím Docker…"
  sudo service docker start >/dev/null 2>&1 || sudo systemctl start docker || true
  sleep 3
  docker info >/dev/null 2>&1 || die "Docker neběží nebo nemáte oprávnění (po setup-wsl.sh je potřeba 'wsl --shutdown' a znovu otevřít Ubuntu)"
fi

mkdir -p "$OUT_DIR"
log="$OUT_DIR/build.log"
start=$(date +%s)

# ---------------------------------------------------------------------------
# 1) VPN (pomocník + wireproxy) – trvá chvilku, proto před dlouhým buildem.
#    Když selže, prohlížeč se zabalí i tak, jen bez VPN.
vpn_ok=true
if ! "$REPO_DIR/scripts/package-vpn.sh"; then
  vpn_ok=false
  warn "VPN se nepodařilo připravit – prohlížeč se zabalí bez složky vpn (tlačítko VPN ohlásí chybějícího pomocníka)"
fi

# ---------------------------------------------------------------------------
# 2) Prohlížeč
info "Build v Dockeru ($BSYS6_IMAGE) – první build na 8jádrovém CPU se SSD zhruba 30–60 min"
info "Výpis se ukládá do $log"

# sccache: binárka do $WORK_DIR/sccache-bin/<verze>, mezipaměť v $WORK_DIR/sccache (zdrojáky jsou v kontejneru
# vždy na /src, takže nezměněné soubory se trefí i po plné přípravě a u nové verze LibreWolfu)
sccache_args=()
if [ "$MANTIS_SCCACHE" = true ]; then
  sccache_bin="$WORK_DIR/sccache-bin/$SCCACHE_VERSION"
  if [ ! -x "$sccache_bin/sccache" ]; then
    sccache_tgz="$WORK_DIR/download/sccache-$SCCACHE_VERSION.tar.gz"
    mkdir -p "$WORK_DIR/download"
    curl -fsSL --retry 3 -o "$sccache_tgz" "$SCCACHE_URL" || die "nepodařilo se stáhnout sccache ($SCCACHE_URL)"
    [ "$(sha256sum "$sccache_tgz" | awk '{print $1}')" = "$SCCACHE_SHA256" ] \
      || { rm -f "$sccache_tgz"; die "SHA-256 sccache nesedí s SCCACHE_SHA256 v build.sh – nepokračujte"; }
    mkdir -p "$sccache_bin"
    tar xzf "$sccache_tgz" -C "$sccache_bin" --strip-components=1 --wildcards '*/sccache'
    rm -f "$sccache_tgz"
  fi
  mkdir -p "$WORK_DIR/sccache"
  sccache_args=(-v "$sccache_bin":/opt/sccache:ro -v "$WORK_DIR/sccache":/sccache
    -e CCACHE=/opt/sccache/sccache -e SCCACHE_BIN=/opt/sccache/sccache
    -e SCCACHE_DIR=/sccache -e SCCACHE_CACHE_SIZE="$SCCACHE_CACHE_SIZE")
  info "sccache $SCCACHE_VERSION, mezipaměť $WORK_DIR/sccache (max $SCCACHE_CACHE_SIZE)"
fi

# Vše v jednom běhu kontejneru: virtualenv mach je v /root/.mozbuild a --rm ho smaže.
#   build → zip (cs + en-US) → přibalit VPN (/out/vpn) → instalátor (NSIS, česky)
# Selhání instalátoru build nezastaví, zip zůstane (značka /out/installer-failed).
rm -f "$OUT_DIR/installer-failed" "$OUT_DIR/msix-failed" "$OUT_DIR"/*.msix
if ! docker run --rm \
  -v "$SRC_DIR":/src -v "$OUT_DIR":/out -w /src \
  -e MOZBUILD=/root/.mozbuild \
  -e MOZBUILD_STATE_PATH=/root/.mozbuild \
  -e LOCALES="$LOCALES" -e APP_NAME="$APP_NAME" -e VPN_OK="$vpn_ok" \
  -e INSTALLER_LOCALE="$INSTALLER_LOCALE" \
  -e BUILD_MSIX="$build_msix" -e MSIX_VERSION="$msix_version" -e MSIX_UNSIGNED="$msix_unsigned" \
  -e MSIX_IDENTITY_NAME="$MSIX_IDENTITY_NAME" -e MSIX_PUBLISHER="$MSIX_PUBLISHER" \
  -e MSIX_PUBLISHER_DISPLAY_NAME="$MSIX_PUBLISHER_DISPLAY_NAME" \
  -e MANTIS_MSIX_DISPLAYNAME="$MSIX_DISPLAYNAME" \
  -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
  "${sccache_args[@]}" \
  "$BSYS6_IMAGE" \
  bash -euo pipefail -c '
    export PATH="/root/.cargo/bin:$PATH"
    trap "chown -R \"$HOST_UID:$HOST_GID\" /src /out ${SCCACHE_BIN:+/sccache}" EXIT
    obj=/src/obj-x86_64-pc-windows-msvc
    [ -z "${SCCACHE_BIN:-}" ] || "$SCCACHE_BIN" --zero-stats >/dev/null
    ./mach --no-interactive build
    if [ -n "${SCCACHE_BIN:-}" ]; then
      echo "==> sccache:"
      # celá statistika – včetně „Non-cacheable calls/reasons“ (proč se něco do mezipaměti nedostalo)
      "$SCCACHE_BIN" --show-stats || true
      "$SCCACHE_BIN" --stop-server >/dev/null 2>&1 || true
    fi
    rm -f "$obj"/dist/*.win64.zip "$obj"/dist/*.installer.exe
    ./mach --no-interactive package-multi-locale --locales $LOCALES
    zip=$(ls "$obj"/dist/*.win64.zip)
    unzip -l "$zip" "$APP_NAME/$APP_NAME.exe" >/dev/null || { echo "zip nemá složku $APP_NAME/"; exit 1; }
    if [ "$VPN_OK" = true ]; then
      stage=$(mktemp -d)
      mkdir "$stage/$APP_NAME" && cp -a /out/vpn "$stage/$APP_NAME/vpn"
      (cd "$stage" && zip -qr "$zip" "$APP_NAME/vpn")
      rm -rf "$stage"
    fi
    echo "==> Instalátor ($INSTALLER_LOCALE)"
    # texty z adresáře sloučeného při package-multi-locale (jinak ho nastavuje jen l10n.mk)
    gmake -C "$obj/browser/installer/windows" installer ZIP_IN="$zip" AB_CD="$INSTALLER_LOCALE" \
      REAL_LOCALE_MERGEDIR="$obj/browser/locales/merge-dir/$INSTALLER_LOCALE" \
      || touch /out/installer-failed
    if [ "$BUILD_MSIX" = true ]; then
      # Microsoft Store: ze stejného zipu (i s VPN), makemsix z image (linux64-msix-packaging)
      echo "==> MSIX $MSIX_VERSION (${MSIX_UNSIGNED:-pro Store})"
      makemsix=/root/.mozbuild/msix-packaging/makemsix
      [ -x "$makemsix" ] || makemsix=$(command -v makemsix || true)
      ./mach --no-interactive repackage msix --input "$zip" --channel unofficial --arch x86_64 \
        --version "$MSIX_VERSION" --identity-name "$MSIX_IDENTITY_NAME" \
        --publisher "$MSIX_PUBLISHER" --publisher-display-name "$MSIX_PUBLISHER_DISPLAY_NAME" \
        --makeappx "$makemsix" $MSIX_UNSIGNED \
        --output "/out/$APP_NAME-$MSIX_VERSION.x64.msix" \
        || touch /out/msix-failed
    fi
  ' 2>&1 | tee "$log"; then
  echo
  warn "build selhal – posledních 40 řádků:"
  tail -n 40 "$log" >&2
  die "celý výpis je v $log (pošlete ho Claudovi)"
fi

dist="$SRC_DIR/obj-x86_64-pc-windows-msvc/dist"
shopt -s nullglob
# package-multi-locale si sám udělá i anglický instalátor ze zipu bez VPN – ten nechceme
outputs=("$dist"/*.win64.zip "$dist"/*."$INSTALLER_LOCALE".win64.installer.exe)
[ ${#outputs[@]} -gt 0 ] || die "v $dist nevznikl žádný zip"
rm -f "$OUT_DIR"/*.win64.zip "$OUT_DIR"/*.installer.exe
cp "${outputs[@]}" "$OUT_DIR/"
for i in "${!outputs[@]}"; do outputs[$i]="$OUT_DIR/$(basename "${outputs[$i]}")"; done
msix_files=("$OUT_DIR"/*.msix)   # MSIX zapisuje kontejner rovnou do $OUT_DIR
shopt -u nullglob
outputs+=("${msix_files[@]}")

mins=$(( ($(date +%s) - start) / 60 ))
info "Hotovo za $mins min:"
printf '    %s\n' "${outputs[@]}"
$vpn_ok || warn "zip je bez VPN – viz chyba z package-vpn.sh výše"
[ -f "$OUT_DIR/installer-failed" ] && warn "instalátor se nepodařilo sestavit (zip je v pořádku) – chyba v $log"
[ -f "$OUT_DIR/msix-failed" ] && warn "MSIX se nepodařilo sestavit (zip a instalátor jsou v pořádku) – chyba v $log"
if $build_msix && [ ${#msix_files[@]} -gt 0 ]; then
  if $MSIX_STORE; then
    info "MSIX pro Store; pro místní test: scripts/sign-msix-test.sh (viz STORE.md)"
  else
    warn "nepodepsaný MSIX (MSIX_STORE=false) Windows nenainstaluje – manifest má Executable activations"
  fi
fi

# Kopie do Windows (Stažené soubory\Mantis)
if command -v wslpath >/dev/null && command -v cmd.exe >/dev/null; then
  win_home=$(cmd.exe /c "echo %USERPROFILE%" 2>/dev/null | tr -d '\r')
  if [ -n "$win_home" ]; then
    target="$(wslpath "$win_home")/Downloads/Mantis"
    mkdir -p "$target"
    rm -f "$target"/*.win64.zip "$target"/*.installer.exe "$target"/*.msix
    cp "${outputs[@]}" "$target/"
    info "Zkopírováno do Windows: $win_home\Downloads\Mantis"
  fi
fi

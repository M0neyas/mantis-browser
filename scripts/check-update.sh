#!/usr/bin/env bash
# Zjistí, jestli vyšel novější LibreWolf, než na kterém stavíme.
#   check-update.sh          jen vypíše stav
#   check-update.sh --apply  přepne LW_VERSION v config.sh na nejnovější verzi
#   check-update.sh --pin-images  připne BSYS6_IMAGE a GO_IMAGE na aktuální digest
#                                  (GO_IMAGE na nejnovější Go 1.x)
# Pak: prepare-source.sh + build.sh (a commit config.sh).
set -euo pipefail
source "$(dirname "$0")/config.sh"

if [ "${1:-}" = "--pin-images" ]; then
  command -v docker >/dev/null || die "chybí docker"
  digest_of() {
    docker buildx imagetools inspect "$1" | awk '$1 == "Digest:" {print $2; exit}'
  }
  bsys6_ref="${BSYS6_IMAGE%@*}"
  bsys6_digest=$(digest_of "$bsys6_ref")
  go_version=$(docker buildx imagetools inspect golang:1 \
    --format '{{ (index .Image "linux/amd64").Config.Env }}' \
    | tr ' []' '\n' | sed -n 's/^GOLANG_VERSION=//p')
  [[ "$go_version" =~ ^1\.[0-9]+(\.[0-9]+)?$ ]] || die "nepodařilo se zjistit verzi Go v golang:1 ($go_version)"
  go_digest=$(digest_of "golang:$go_version")
  for d in "$bsys6_digest" "$go_digest"; do
    [[ "$d" =~ ^sha256:[0-9a-f]{64}$ ]] || die "neplatný digest image: $d"
  done
  new_bsys6="$bsys6_ref@$bsys6_digest"
  new_go="golang:$go_version@$go_digest"
  sed -i -e "s|^BSYS6_IMAGE=\"[^\"]*\"|BSYS6_IMAGE=\"$new_bsys6\"|" \
    -e "s|^GO_IMAGE=\"[^\"]*\"|GO_IMAGE=\"$new_go\"|" "$REPO_DIR/scripts/config.sh"
  grep -qF "BSYS6_IMAGE=\"$new_bsys6\"" "$REPO_DIR/scripts/config.sh" \
    && grep -qF "GO_IMAGE=\"$new_go\"" "$REPO_DIR/scripts/config.sh" \
    || die "úprava config.sh se nepovedla"
  info "BSYS6_IMAGE = $new_bsys6"
  info "GO_IMAGE    = $new_go"
  echo "Zkontrolujte git diff scripts/config.sh a commitněte."
  exit 0
fi

command -v jq >/dev/null || die "chybí jq (spusťte scripts/setup-wsl.sh)"

latest=$(curl -fsSL "$LW_FORGE/api/v1/repos/librewolf/source/tags?limit=20" \
  | jq -r '.[].name' | grep -E '^[0-9]+\.[0-9]+(\.[0-9]+)?-[0-9]+$' \
  | sort -t- -k1,1V -k2,2n | tail -1)
[ -n "$latest" ] || die "nepodařilo se zjistit nejnovější verzi LibreWolfu"

echo "Aktuální build:  $LW_VERSION"
echo "Nejnovější:      $latest"

if [ "$latest" = "$LW_VERSION" ]; then
  info "Máte nejnovější verzi."
  exit 0
fi

newest=$(printf '%s\n%s\n' "$LW_VERSION" "$latest" | sort -t- -k1,1V -k2,2n | tail -1)
if [ "$newest" != "$latest" ]; then
  info "config.sh má novější verzi, než je na librewolf.dev – nic nedělám."
  exit 0
fi

if [ "${1:-}" != "--apply" ]; then
  echo "Je dostupná nová verze. Přepnout: scripts/check-update.sh --apply"
  exit 0
fi

# SHA-256 nového balíku: z .sha256sum na serveru, ověřený stažením celého balíku.
# Zapíše se do config.sh – při commitu zkontrolujte, že diff mění jen verzi a součet.
url="$LW_FORGE/api/packages/librewolf/generic/librewolf-source/$latest/librewolf-$latest.source.tar.gz"
dl="$WORK_DIR/download"
tarball="$dl/librewolf-$latest.source.tar.gz"
mkdir -p "$dl"
info "Stahuji zdrojový balík $latest kvůli kontrolnímu součtu"
if [ ! -f "$tarball" ]; then
  curl -fL --retry 3 -o "$tarball.part" "$url"
  mv "$tarball.part" "$tarball"
fi
published=$(curl -fsSL "$url.sha256sum" | awk '{print $1}')
new_sha=$(sha256sum "$tarball" | awk '{print $1}')
[[ "$new_sha" =~ ^[0-9a-f]{64}$ ]] && [ "$published" = "$new_sha" ] \
  || die "SHA-256 staženého balíku ($new_sha) nesedí se zveřejněným ($published) – smažte $tarball a zkuste znovu"

# Podpis GPG od LibreWolfu: klíč z keys.openpgp.org, ale přijme se jen podpis klíčem, jehož hlavní
# otisk je LW_SIGNING_KEY_FPR (VALIDSIG končí otiskem hlavního klíče). Dočasná klíčenka, nic se
# neukládá do uživatelovy.
command -v gpg >/dev/null || die "chybí gpg (spusťte scripts/setup-wsl.sh)"
curl -fsSL --retry 3 -o "$tarball.sig" "$url.sig" || die "nepodařilo se stáhnout podpis $url.sig"
gnupg=$(mktemp -d)
trap 'rm -rf "$gnupg"' EXIT
curl -fsSL --retry 3 "https://keys.openpgp.org/vks/v1/by-fingerprint/$LW_SIGNING_KEY_FPR" \
  | gpg --homedir "$gnupg" --batch --quiet --import 2>/dev/null \
  || die "nepodařilo se načíst klíč LibreWolfu $LW_SIGNING_KEY_FPR z keys.openpgp.org"
status=$(gpg --homedir "$gnupg" --batch --status-fd 1 --verify "$tarball.sig" "$tarball" 2>/dev/null) \
  || die "podpis zdrojového balíku $latest NEPLATÍ – nepokračujte a zkontrolujte librewolf.dev"
grep -qE "^\[GNUPG:\] VALIDSIG .* $LW_SIGNING_KEY_FPR\$" <<<"$status" \
  || die "balík $latest nepodepsal klíč LibreWolfu $LW_SIGNING_KEY_FPR – nepokračujte"
info "Podpis LibreWolfu ověřen (klíč $LW_SIGNING_KEY_FPR)."

# windows.mozconfig z tagu nové verze v bsys6 (podpis nemá – zapíše se jeho SHA-256 a diff
# souboru proti předchozí verzi se vypíše ke kontrole)
moz_url="$LW_FORGE/librewolf/bsys6/raw/tag/$latest/assets/windows.mozconfig"
new_moz="$dl/windows.mozconfig-$latest"
curl -fsSL --retry 3 -o "$new_moz" "$moz_url" \
  || die "bsys6 nemá tag $latest s windows.mozconfig ($moz_url) – počkejte, až LibreWolf tag vydá"
moz_sha=$(sha256sum "$new_moz" | awk '{print $1}')
old_moz="$dl/windows.mozconfig"
if [ -f "$old_moz" ] && ! cmp -s "$old_moz" "$new_moz"; then
  warn "windows.mozconfig se od minulé verze změnil – zkontrolujte rozdíl:"
  diff -u "$old_moz" "$new_moz" >&2 || true
fi

sed -i -e "s/^LW_VERSION=\"[^\"]*\"/LW_VERSION=\"$latest\"/" \
  -e "s/^LW_SOURCE_SHA256=\"[^\"]*\"/LW_SOURCE_SHA256=\"$new_sha\"/" \
  -e "s/^BSYS6_MOZCONFIG_SHA256=\"[^\"]*\"/BSYS6_MOZCONFIG_SHA256=\"$moz_sha\"/" \
  -e "s/^MANTIS_RELEASE=[0-9]*/MANTIS_RELEASE=1/" "$REPO_DIR/scripts/config.sh"
grep -q "^LW_VERSION=\"$latest\"" "$REPO_DIR/scripts/config.sh" \
  && grep -q "^LW_SOURCE_SHA256=\"$new_sha\"" "$REPO_DIR/scripts/config.sh" \
  && grep -q "^BSYS6_MOZCONFIG_SHA256=\"$moz_sha\"" "$REPO_DIR/scripts/config.sh" \
  || die "úprava config.sh se nepovedla"
info "LW_VERSION přepnuto na $latest, LW_SOURCE_SHA256 = $new_sha, BSYS6_MOZCONFIG_SHA256 = $moz_sha, MANTIS_RELEASE = 1."
echo "Další kroky:"
echo "  ./scripts/prepare-source.sh && ./scripts/build.sh"
echo "  git commit -am \"Update to LibreWolf $latest\" && git push"

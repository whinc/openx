#!/bin/sh
# curl -fsSL https://github.com/whinc/openx/releases/latest/download/install.sh | sh
#
# Installs the compiled binary for this machine: no Bun, no npm, no asset picking.
# The download is checked against the release's SHA256SUMS and nothing is
# installed when they disagree. OPENX_VERSION pins a release, OPENX_INSTALL_DIR
# moves the target (default ~/.local/bin), OPENX_BASE_URL points the download at a
# mirror. A file fetched by curl carries no macOS quarantine flag, so the binary
# runs without the xattr step a browser download needs.
set -eu

repo="whinc/openx"
version="${OPENX_VERSION:-latest}"
os="${OPENX_OS:-$(uname -s)}"
arch="${OPENX_ARCH:-$(uname -m)}"
dir="${OPENX_INSTALL_DIR:-${HOME:-}/.local/bin}"

die() {
    printf 'openx-install: %s\n' "$1" >&2
    exit 1
}

case $os in
    Darwin|darwin) os=darwin ;;
    Linux|linux) os=linux ;;
    *) die "unsupported OS '$os': openx ships darwin and linux only" ;;
esac
case $arch in
    arm64|aarch64) arch=arm64 ;;
    x86_64|amd64|x64) arch=x64 ;;
    *) die "unsupported architecture '$arch': openx ships arm64 and x64 only" ;;
esac

asset="openx-$os-$arch"
if [ -n "${OPENX_BASE_URL:-}" ]; then
    base=$OPENX_BASE_URL
elif [ "$version" = latest ]; then
    base="https://github.com/$repo/releases/latest/download"
else
    base="https://github.com/$repo/releases/download/v${version#v}"
fi
url="$base/$asset"
sums="$base/SHA256SUMS"

# The mapping above is what the tests check; nothing is downloaded for it.
if [ "${OPENX_DRYRUN:-0}" = 1 ]; then
    printf '%s\n' "$url"
    exit 0
fi

# HTTPS only, so a redirect cannot downgrade the download to plain http. A
# file:// base is a local mirror and skips the network options. -C - lets a
# retry resume the bytes already on disk; the progress bar only appears on a
# terminal, so a piped install stays quiet.
progress=
[ -t 2 ] && progress=--progress-bar
fetch() {
    case $base in
        file://*) curl -fsSL "$@" ;;
        *) curl -fsSL --retry 3 --connect-timeout 15 --max-time 900 -C - \
            --speed-limit 10240 --speed-time 60 $progress \
            --proto '=https' --proto-redir '=https' "$@" ;;
    esac
}

sha256() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | cut -d' ' -f1
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | cut -d' ' -f1
    else
        die "need sha256sum or shasum to verify the download"
    fi
}

check() {
    want=$(awk -v a="$1" '$2 == a || $2 == "*" a { print $1 }' "$tmp/SHA256SUMS")
    [ -n "$want" ] || die "$1 is not listed in $sums"
    [ ${#want} -eq 64 ] || die "malformed checksum for $1 in $sums"
}

command -v curl >/dev/null 2>&1 || die "curl is required"
tmp=$(mktemp -d) || die "cannot create a temporary directory"
trap 'rm -rf "$tmp"' EXIT INT TERM

fetch -o "$tmp/SHA256SUMS" "$sums" || die "download failed: $sums"

# Releases since 0.2 carry the compressed asset; 0.1.0 and older ship the bare
# binary, so fall back to it rather than failing on the .gz lookup.
file=$asset
url_file=$url
if awk -v a="$asset.gz" '$2 == a || $2 == "*" a { found = 1 } END { exit !found }' "$tmp/SHA256SUMS"; then
    file="$asset.gz"
    url_file="$url.gz"
fi
check "$file"

printf 'downloading %s\n' "$file"
fetch -o "$tmp/$file" "$url_file" || die "download failed: $url_file"
got=$(sha256 "$tmp/$file")
[ "$got" = "$want" ] || die "checksum mismatch for $file: expected $want, got $got"

if [ "$file" != "$asset" ]; then
    gzip -dc "$tmp/$file" > "$tmp/$asset" || die "cannot unpack $file"
fi
chmod 755 "$tmp/$asset"
# Prove the binary runs here before it replaces anything.
"$tmp/$asset" --version >/dev/null 2>&1 || die "$asset does not run on this machine"

mkdir -p "$dir" || die "cannot create $dir"
mv -f "$tmp/$asset" "$dir/openx" || die "cannot write $dir/openx"

printf 'installed %s (%s)\n' "$dir/openx" "$("$dir/openx" --version | head -n 1)"
case ":${PATH}:" in
    *":$dir:"*) ;;
    *) printf 'add it to PATH: export PATH="%s:${PATH}"\n' "$dir" ;;
esac
# Another openx earlier on PATH keeps answering the command after this install.
on_path=$(command -v openx 2>/dev/null || true)
if [ -n "$on_path" ] && [ "$on_path" != "$dir/openx" ]; then
    printf 'note: %s wins on PATH; remove it to run the one just installed\n' "$on_path"
fi

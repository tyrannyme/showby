#!/bin/sh
# Installs showby on Linux or macOS, with no admin rights.
#
#   curl -fsSL https://raw.githubusercontent.com/tyrannyme/showby/main/scripts/install.sh | sh
#
# SHOWBY_VERSION      a release such as v0.1.0 (default: the latest release)
# SHOWBY_INSTALL_DIR  where to put the binary (default: ~/.local/bin)
set -eu

repo="tyrannyme/showby"
version="${SHOWBY_VERSION:-latest}"
dir="${SHOWBY_INSTALL_DIR:-$HOME/.local/bin}"

fail() {
  printf 'showby install: %s\n' "$1" >&2
  exit 1
}

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "this script is for Linux and macOS, and this is $(uname -s). On Windows, use install.ps1." ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) fail "there is no showby binary for $(uname -m) processors. Binaries exist for x64 and arm64." ;;
esac

# A shell running under Rosetta reports x86_64 on Apple silicon; the native binary is better.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then
  arch=arm64
fi

if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then
  fail "this Linux uses musl (Alpine, for example), and showby's Linux binaries need glibc."
fi

asset="showby-$os-$arch"
if [ "$version" = latest ]; then
  base="https://github.com/$repo/releases/latest/download"
else
  case "$version" in
    v*) ;;
    *) version="v$version" ;;
  esac
  base="https://github.com/$repo/releases/download/$version"
fi

download() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --proto '=https' --tlsv1.2 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    fail "this script needs curl or wget to download showby."
  fi
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d ' ' -f 1
  else
    fail "this script needs sha256sum or shasum to check the download."
  fi
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' INT TERM

printf 'Downloading %s (%s)\n' "$asset" "$version"
download "$base/$asset" "$tmp/$asset" ||
  fail "could not download $base/$asset. Check that release $version exists and has a $asset file."
download "$base/checksums.txt" "$tmp/checksums.txt" ||
  fail "could not download $base/checksums.txt."

expected="$(awk -v name="$asset" '$2 == name { print $1 }' "$tmp/checksums.txt")"
[ -n "$expected" ] || fail "checksums.txt has no line for $asset, so the download cannot be checked."
actual="$(sha256 "$tmp/$asset")"
if [ "$actual" != "$expected" ]; then
  fail "the SHA-256 of $asset is $actual but checksums.txt says $expected. Nothing was installed; try again, and report it if it happens twice."
fi

mkdir -p "$dir" || fail "could not create $dir. Set SHOWBY_INSTALL_DIR to a folder you can write."
chmod 755 "$tmp/$asset"
mv -f "$tmp/$asset" "$dir/showby" || fail "could not write $dir/showby."
printf 'Installed showby %s to %s/showby\n' "$version" "$dir"

case ":$PATH:" in
  *":$dir:"*)
    printf 'Start it with: showby serve\n'
    ;;
  *)
    printf '\n%s is not on your PATH. To add it, ' "$dir"
    case "${SHELL:-}" in
      */fish) printf 'run this once:\n  fish_add_path %s\n' "$dir" ;;
      *)
        case "${SHELL:-}" in
          */zsh) rc="$HOME/.zshrc" ;;
          */bash) if [ "$os" = darwin ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
          *) rc="your shell's startup file" ;;
        esac
        printf 'put this line in %s and open a new terminal:\n' "$rc"
        printf '  export PATH="%s:$PATH"\n' "$dir"
        ;;
    esac
    printf 'Until then, start it with: %s/showby serve\n' "$dir"
    ;;
esac

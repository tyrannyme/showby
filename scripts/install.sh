#!/bin/sh
# Installs showby on Linux or macOS, with no admin rights and no questions.
#
#   curl -fsSL https://showby.tyranny.me/install.sh | sh
#
# SHOWBY_VERSION        a release such as v0.1.0 (default: the latest release)
# SHOWBY_INSTALL_DIR    where to put the binary (default: ~/.local/bin)
# SHOWBY_DOWNLOAD_BASE  a folder URL holding the binaries and checksums.txt, in place of
#                       the GitHub release (for a mirror, or to test against a local copy)
#
# Exits 0 when showby is installed and runs, and 1 on any failure, with a line saying why.
set -eu

repo="tyrannyme/showby"
version="${SHOWBY_VERSION:-latest}"
dir="${SHOWBY_INSTALL_DIR:-$HOME/.local/bin}"

fail() {
  printf 'showby install failed: %s\n' "$1" >&2
  exit 1
}

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "this script is for Linux and macOS, and this is $(uname -s). On Windows, run in PowerShell: irm https://showby.tyranny.me/install.ps1 | iex" ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) fail "there is no showby binary for $(uname -m) processors; binaries exist for x64 and arm64. See https://github.com/$repo#readme to build it from source." ;;
esac

# A shell running under Rosetta reports x86_64 on Apple silicon; the native binary is better.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then
  arch=arm64
fi

if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then
  fail "this Linux uses musl (Alpine, for example), and showby's Linux binaries need glibc."
fi

asset="showby-$os-$arch"
if [ -n "${SHOWBY_DOWNLOAD_BASE:-}" ]; then
  base="${SHOWBY_DOWNLOAD_BASE%/}"
  proto=""
elif [ "$version" = latest ]; then
  base="https://github.com/$repo/releases/latest/download"
  proto="=https"
else
  case "$version" in
    v*) ;;
    *) version="v$version" ;;
  esac
  base="https://github.com/$repo/releases/download/$version"
  proto="=https"
fi

download() {
  if command -v curl >/dev/null 2>&1; then
    if [ -n "$proto" ]; then
      curl -fsSL --proto "$proto" --tlsv1.2 -o "$2" "$1"
    else
      curl -fsSL -o "$2" "$1"
    fi
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    fail "this script needs curl or wget to download showby. Install one of them and run it again."
  fi
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d ' ' -f 1
  else
    fail "this script needs sha256sum or shasum to check the download. Install one of them and run it again."
  fi
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' INT TERM

# The files for Macs can join a release some time after the others, so take the newest release that
# has this one. If GitHub's list can't be read, the latest release it stays.
if [ "$os" = darwin ] && [ "$version" = latest ] && [ -z "${SHOWBY_DOWNLOAD_BASE:-}" ] &&
  download "https://api.github.com/repos/$repo/releases" "$tmp/releases" 2>/dev/null; then
  newest="$(grep -o "/$repo/releases/download/v[0-9.]*/$asset\"" "$tmp/releases" | head -n 1 | cut -d / -f 6)"
  if [ -n "$newest" ]; then
    version="$newest"
    base="https://github.com/$repo/releases/download/$version"
  fi
fi

printf 'Downloading %s (%s) from %s\n' "$asset" "$version" "$base"
download "$base/$asset" "$tmp/$asset" ||
  fail "could not download $base/$asset. Check the network (a proxy is read from HTTPS_PROXY), and that the $version release has a file called $asset."
download "$base/checksums.txt" "$tmp/checksums.txt" ||
  fail "could not download $base/checksums.txt, so the download cannot be checked."

expected="$(awk -v name="$asset" '$2 == name { print $1 }' "$tmp/checksums.txt")"
[ -n "$expected" ] || fail "checksums.txt has no line for $asset, so the download cannot be checked."
actual="$(sha256 "$tmp/$asset")"
if [ "$actual" != "$expected" ]; then
  fail "the SHA-256 of the downloaded $asset is $actual, but checksums.txt says $expected. Nothing was installed. Do not run the download; report it at https://github.com/$repo/issues."
fi
printf 'Checked its SHA-256 against checksums.txt\n'

mkdir -p "$dir" || fail "could not create $dir. Set SHOWBY_INSTALL_DIR to a folder you can write, and run this again."
chmod 755 "$tmp/$asset"
mv -f "$tmp/$asset" "$dir/showby" || fail "could not write $dir/showby. Set SHOWBY_INSTALL_DIR to a folder you can write, and run this again."

installed="$("$dir/showby" --version 2>/dev/null)" ||
  fail "$dir/showby was installed but does not run on this machine. Report it with the output of: uname -sm"
printf 'Installed showby %s to %s/showby\n' "$installed" "$dir"

case ":$PATH:" in
  *":$dir:"*)
    printf 'Next: showby --version, then showby try\n'
    ;;
  *)
    case "${SHELL:-}" in
      */zsh) rc="$HOME/.zshrc" ;;
      */bash) if [ "$os" = darwin ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
      */fish) rc="" ;;
      *) rc="$HOME/.profile" ;;
    esac
    printf '\n%s is not on PATH. To put it there for new terminals, run this once:\n' "$dir"
    if [ -z "$rc" ]; then
      printf '  fish_add_path %s\n' "$dir"
    else
      printf "  echo 'export PATH=\"%s:\$PATH\"' >> %s\n" "$dir" "$rc"
    fi
    printf 'Next, until then: %s/showby --version, then %s/showby try\n' "$dir" "$dir"
    ;;
esac

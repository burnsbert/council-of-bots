#!/bin/sh
# Tool and libc inventory inside a container image (Phase 0, S8). Never fails.
. /etc/os-release 2>/dev/null
echo "os=$ID $VERSION_ID"
echo "user=$(id -u) binsh=$(readlink -f /bin/sh 2>/dev/null)"
for t in curl wget tar xz unxz gzip sha256sum shasum openssl getconf ldd bash timeout mktemp awk sed readlink stat; do
  p=$(command -v "$t" 2>/dev/null)
  echo "tool $t=${p:-MISSING}"
done
if command -v wget >/dev/null 2>&1; then
  echo "wget-help-first=$(wget --help 2>&1 | head -1)"
  wget -q --https-only -O /dev/null https://nodejs.org/dist/index.tab 2>/dev/null
  echo "wget-https-only-exit=$?"
  wget -q -O /dev/null https://nodejs.org/dist/index.tab 2>/dev/null
  echo "wget-plain-exit=$?"
fi
if command -v tar >/dev/null 2>&1; then echo "tar-version=$(tar --version 2>&1 | head -1)"; fi
echo "getconf-glibc=$(getconf GNU_LIBC_VERSION 2>&1)"
echo "getconf-longbit=$(getconf LONG_BIT 2>&1)"
out=$(ldd --version 2>&1)
echo "ldd-exit=$?"
echo "ldd-first=$(printf '%s\n' "$out" | head -1)"
for f in /etc/ssl/certs/ca-certificates.crt /etc/pki/tls/certs/ca-bundle.crt /etc/ssl/ca-bundle.pem /etc/ssl/cert.pem; do
  [ -e "$f" ] && echo "ca=$f"
done
for f in /lib64/ld-linux-x86-64.so.2 /lib/ld-linux-aarch64.so.1 /lib/ld-linux-armhf.so.3 /lib/ld-musl-x86_64.so.1 /lib/ld-musl-aarch64.so.1 /lib/ld-linux.so.2; do
  [ -e "$f" ] && echo "loader=$f -> $(readlink -f "$f" 2>/dev/null)"
done
for f in /usr/lib/libstdc++.so.6 /lib/libstdc++.so.6 /usr/lib/x86_64-linux-gnu/libstdc++.so.6 /usr/lib/aarch64-linux-gnu/libstdc++.so.6 /usr/lib64/libstdc++.so.6; do
  [ -e "$f" ] && echo "libstdcxx=$f"
done
for f in /usr/lib/libgcc_s.so.1 /lib/libgcc_s.so.1 /lib/x86_64-linux-gnu/libgcc_s.so.1 /usr/lib64/libgcc_s.so.1; do
  [ -e "$f" ] && echo "libgcc=$f"
done
exit 0

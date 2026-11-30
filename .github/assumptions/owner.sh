#!/bin/sh
# Debian as root: owner of extracted files with and without --no-same-owner (S8c). Never fails.
apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq curl xz-utils ca-certificates >/dev/null 2>&1
echo "apt-exit=$?"
case $(uname -m) in
  x86_64) s=linux-x64 ;;
  aarch64) s=linux-arm64 ;;
  *) echo "arch=$(uname -m) skipped"; exit 0 ;;
esac
base=https://nodejs.org/dist/latest-v24.x
f=$(curl -fsSL "$base/SHASUMS256.txt" | grep "$s.tar.xz" | awk '{print $2}')
curl -fsSL -o /tmp/n.tar.xz "$base/$f"
echo "curl-exit=$?"
mkdir -p /tmp/a /tmp/b
tar -xJf /tmp/n.tar.xz -C /tmp/a
echo "default-owner=$(stat -c %u:%g /tmp/a/*/bin/node)"
tar -xJf /tmp/n.tar.xz -C /tmp/b --no-same-owner
echo "no-same-owner=$(stat -c %u:%g /tmp/b/*/bin/node)"
exit 0

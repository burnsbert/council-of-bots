#!/bin/sh
# 32-bit userland containers (S17): what uname/getconf report, and on armv7 whether
# the official Node 22 armv7l build downloads and runs. Never fails.
echo "uname-m=$(uname -m) longbit=$(getconf LONG_BIT 2>&1)"
for f in /lib/ld-linux-armhf.so.3 /lib/ld-linux.so.2 /lib64/ld-linux-x86-64.so.2 /lib/ld-linux-aarch64.so.1; do
  [ -e "$f" ] && echo "loader=$f"
done
if [ "$1" = armv7 ]; then
  apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq curl xz-utils ca-certificates >/dev/null 2>&1
  echo "apt-exit=$?"
  base=https://nodejs.org/dist/latest-v22.x
  f=$(curl -fsSL "$base/SHASUMS256.txt" | grep 'linux-armv7l.tar.xz' | awk '{print $2}')
  cd /tmp && curl -fsSL -o n.tar.xz "$base/$f" && tar -xJf n.tar.xz --no-same-owner
  echo "download-extract-exit=$? asset=$f"
  ./node-*/bin/node -e "require('node:sqlite');console.log('smoke', process.version, process.arch)"
  echo "smoke-exit=$?"
fi
exit 0

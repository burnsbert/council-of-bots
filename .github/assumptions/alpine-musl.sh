#!/bin/sh
# Alpine x64: download the official musl Node 24 with BusyBox wget, extract with
# BusyBox tar flags the plan needs, smoke-test before and after adding libstdc++ (S8). Never fails.
cd /tmp || exit 0
base=https://nodejs.org/dist/latest-v24.x
f=$(wget -qO- "$base/SHASUMS256.txt" | grep 'linux-x64-musl.tar.xz' | awk '{print $2}')
echo "asset=$f"
wget -q --https-only -O n.tar.xz "$base/$f" 2>/dev/null
echo "wget-https-only-exit=$?"
wget -q -O n.tar.xz "$base/$f"
echo "wget-plain-exit=$? size=$(wc -c < n.tar.xz)"
mkdir -p a b
tar -xJf n.tar.xz -C a --no-same-owner --exclude '*/bin/npm' --exclude '*/bin/npx' --exclude '*/bin/corepack'
echo "tar-xJf-flags-exit=$?"
xzcat n.tar.xz 2>/dev/null | tar -xf - -C b 2>/dev/null
echo "xzcat-pipe-exit=$?"
d=a/${f%.tar.xz}
ls "$d/bin" 2>&1 | tr '\n' ' '; echo
echo "owner=$(stat -c %u "$d/bin/node" 2>&1)"
"$d/bin/node" -v >/dev/null 2>&1
echo "node-before-libstdcxx-exit=$?"
"$d/bin/node" -v 2>&1 | head -2
apk add --no-cache libstdc++ >/dev/null 2>&1
echo "apk-libstdcxx-exit=$?"
"$d/bin/node" -e "require('node:sqlite');console.log('smoke', process.version)"
echo "smoke-exit=$?"
"$d/bin/node" "$d/lib/node_modules/npm/bin/npm-cli.js" --version
echo "npm-exit=$?"
exit 0

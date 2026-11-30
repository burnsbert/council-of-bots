#!/bin/sh
# Runs the container probes on a Linux runner (S8, S17). Never fails.
here=$(cd "$(dirname "$0")" && pwd)
arch=$(uname -m)
echo "host-arch=$arch"
for img in alpine:3 debian:stable-slim fedora:latest ubuntu:24.04; do
  echo "===== S8 probe $img ====="
  docker run --rm -v "$here:/a:ro" "$img" sh /a/container-probe.sh || echo "docker-exit=$?"
done
if [ "$arch" = x86_64 ]; then
  echo "===== S8 alpine musl runtime (x64) ====="
  docker run --rm -v "$here:/a:ro" alpine:3 sh /a/alpine-musl.sh || echo "docker-exit=$?"
  echo "===== S17 linux/386 userland on x64 ====="
  docker run --rm --platform linux/386 -v "$here:/a:ro" debian:stable-slim sh /a/arch32.sh || echo "docker-exit=$?"
else
  echo "===== S8 alpine arm64: apk nodejs version ====="
  docker run --rm alpine:3 sh -c 'apk add --no-cache nodejs npm >/dev/null 2>&1; echo "apk-exit=$?"; node -v; npm -v; node -e "require(\"node:sqlite\");console.log(\"sqlite ok\")"' || echo "docker-exit=$?"
  echo "===== S17 linux/arm/v7 on arm64 ====="
  docker run --rm --platform linux/arm/v7 -v "$here:/a:ro" debian:stable-slim sh /a/arch32.sh armv7 || echo "docker-exit=$?"
fi
echo "===== S8c extraction owner as root ====="
docker run --rm -v "$here:/a:ro" debian:stable-slim sh /a/owner.sh || echo "docker-exit=$?"
exit 0

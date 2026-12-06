#!/usr/bin/env bash
# Fails if a Dreamflash screen uses an accent-colored Rainbow component without AccentColorProvider
# (the v0.2.0/v0.2.1 launch crash).
set -u
BAD=0
for f in $(grep -rlE "TintButton|IconOrb|useAccentColor" src/features/flash --include=*.tsx); do
  if ! grep -q "AccentColorProvider" "$f"; then echo "::error file=$f::uses an accent component without AccentColorProvider"; BAD=1; fi
done
[ $BAD = 0 ] && echo "accent guard: ok"
exit $BAD

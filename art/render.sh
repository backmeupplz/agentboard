#!/bin/sh
# render.sh <landing kit folder>: renders every picture of the site's toys and encodes them into site/img/toys.
# Needs the kit's Blender venv, ffmpeg and avifenc. The renders go to a temporary folder.
set -e
cd "$(dirname "$0")"
export KIT=${1:?the landing kit folder}
TMP=$(mktemp -d); OUT=../site/img/toys
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$OUT"
for s in robots board props; do PYTHONDONTWRITEBYTECODE=1 "$KIT/blender/.venv/bin/python" $s.py "$TMP"; done
for r in pip bram nori tuck; do
  ffmpeg -v error -y -i "$TMP/$r-%02d.png" -vf tile=11x1:color=black@0 -frames:v 1 "$TMP/$r.png"
done
for f in pip bram nori tuck board-wide board-wide-night board-phone board-phone-night keys printer chest; do
  avifenc -q 45 --qalpha 55 -s 3 "$TMP/$f.png" "$OUT/$f.avif" >/dev/null
done
ls -l "$OUT"

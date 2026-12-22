#!/bin/sh
# Read-only. Run inside the existing Linux application container.
set -u
found=0
for fd in /proc/[0-9]*/fd/*; do
  target=$(readlink "$fd" 2>/dev/null) || continue
  case "$target" in
    */kadr.sqlite|*/kadr.sqlite-wal|*/kadr.sqlite-shm|*/kadr.sqlite" (deleted)"|*/kadr.sqlite-*" (deleted)")
      proc=${fd%/fd/*}
      printf 'fd=%s cwd=%s open=%s\n' "$fd" "$(readlink "$proc/cwd")" "$target"
      stat -Lc 'device=%d inode=%i bytes=%s' "$fd" 2>/dev/null || :
      found=1 ;;
  esac
done
if [ "$found" = 0 ]; then
  echo 'No visible open SQLite descriptors. Do not restart. Ask Amvera support.'
fi
for path in /app/data/kadr.sqlite /data/kadr.sqlite; do
  if [ -e "$path" ]; then
    stat -Lc '%n device=%d inode=%i bytes=%s' "$path"
  fi
done
awk '$5=="/data" || $5=="/app/data" {print "mount", $5, "device", $3}' /proc/self/mountinfo
df -k /data /app

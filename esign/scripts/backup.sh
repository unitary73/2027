#!/usr/bin/env bash
# 매일 새벽 백업 (crontab: 30 3 * * * /opt/esign/scripts/backup.sh)
# DB와 암호화된 파일을 묶어 /var/backups/esign 에 보관하고, 30일 지난 백업은 정리한다.
set -euo pipefail
SRC=/opt/esign/data
DEST=/var/backups/esign
mkdir -p "$DEST"
STAMP=$(date +%Y%m%d-%H%M)
sqlite3 "$SRC/esign.db" ".backup '$DEST/esign-$STAMP.db'"
tar czf "$DEST/files-$STAMP.tar.gz" -C "$SRC" files
find "$DEST" -type f -mtime +30 -name 'esign-*.db' -print -exec unlink {} \;
find "$DEST" -type f -mtime +30 -name 'files-*.tar.gz' -print -exec unlink {} \;

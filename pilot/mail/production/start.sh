#!/bin/sh
set -eu
umask 0077
# Serve only the image's pinned application tree. The upstream update entrypoint runs Composer on restart.
install -d -m 0700 -o www-data -g www-data /var/roundcube/db /tmp/roundcube-temp
for data in /var/roundcube/db/sqlite.db /var/roundcube/db/sqlite.db-wal /var/roundcube/db/sqlite.db-shm /var/roundcube/db/sqlite.db-journal; do
    if [ -f "$data" ]; then
        chown www-data:www-data "$data"
        chmod 0600 "$data"
    fi
done
runuser -u www-data -- bin/initdb.sh --dir=/usr/src/roundcubemail/SQL --update
exec apache2-foreground

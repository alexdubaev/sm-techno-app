FROM roundcube/roundcubemail:1.7.7-apache@sha256:b67ff95c367b3c191bc2379e2dc3a4f51ea7d4709614c0233ca79d3ecc6a77a1
WORKDIR /usr/src/roundcubemail
COPY webmail.conf /etc/apache2/sites-available/000-default.conf
COPY mail.inc.php config/config.inc.php
COPY encrypted.php program/lib/Roundcube/session/encrypted.php
COPY crm_mail/ plugins/crm_mail/
COPY start.sh /usr/local/bin/start-crm-mail
# Elastic loads this compiled stylesheet inside its editor and embedded messages.
RUN grep -Fq "define('RCMAIL_VERSION', '1.7.7');" program/include/iniset.php \
    && test -x bin/initdb.sh && test -f vendor/autoload.php \
    && test -s skins/elastic/styles/embed.min.css \
    && printf '\n' >> skins/elastic/styles/embed.min.css \
    && cat plugins/crm_mail/touch-scroll.css >> skins/elastic/styles/embed.min.css \
    && sed -i 's/\r$//' /usr/local/bin/start-crm-mail && chmod 0755 /usr/local/bin/start-crm-mail \
    && install -d /var/empty && a2enmod headers rewrite \
    && printf 'upload_max_filesize=12M\npost_max_size=13M\ndisplay_errors=Off\nzend.exception_ignore_args=On\n' > /usr/local/etc/php/conf.d/mail.ini
ENTRYPOINT ["/usr/local/bin/start-crm-mail"]

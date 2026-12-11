<?php

$crm = (string) getenv('SM_TECHNO_MAIL_CRM_ORIGIN');
$origin = (string) getenv('SM_TECHNO_MAIL_ORIGIN');
$loopback = getenv('SM_TECHNO_MAIL_LOCAL_LOOPBACK') === '1';
$scheme = $loopback ? 'http' : 'https';
foreach ([$origin, $crm] as $value) {
    if (!preg_match("~^{$scheme}://[a-z0-9.-]+(?::[1-9][0-9]{0,4})?$~D", $value) || !parse_url($value, PHP_URL_HOST)) {
        throw new RuntimeException('Invalid mail origin configuration.');
    }
}
$host = parse_url($origin, PHP_URL_HOST);
$crm_host = parse_url($crm, PHP_URL_HOST);
if (($loopback && (!in_array($host, ['127.0.0.1', 'localhost'], true) || $host !== $crm_host
        || (parse_url($origin, PHP_URL_PORT) ?? 80) === (parse_url($crm, PHP_URL_PORT) ?? 80)))
    || (!$loopback && $host === $crm_host)) {
    throw new RuntimeException('Invalid origin isolation configuration.');
}
$key = base64_decode((string) getenv('SM_TECHNO_MAIL_SESSION_KEY'), true);
if (!is_string($key) || strlen($key) !== 32) {
    throw new RuntimeException('Mail session key unavailable.');
}
$config['db_dsnw'] = 'sqlite:////var/roundcube/db/sqlite.db?mode=0600';
$config['temp_dir'] = '/tmp/roundcube-temp';
$config['log_driver'] = 'stdout';
$config['plugins'] = ['crm_mail'];
$config['skin'] = 'elastic';
$config['des_key'] = $key;
$config['cipher_method'] = 'AES-256-GCM';
$config['session_storage'] = 'encrypted';
$config['session_name'] = 'sm_techno_mail';
$config['session_auth_name'] = 'sm_techno_mail_auth';
$config['session_path'] = '/webmail/';
$config['session_samesite'] = 'Strict';
$config['session_lifetime'] = 15;
$config['request_path'] = 'REQUEST_URI';
$config['request_url'] = $origin;
$config['use_https'] = !$loopback;
$config['assets_path'] = '/webmail/static.php/';
$config['use_secure_urls'] = 24;
$config['x_frame_options'] = false;

$config['language'] = 'ru_RU';
$config['product_name'] = 'Почта CRM';
$config['identities_level'] = 4;
$config['login_lc'] = 1;
$config['imap_conn_options'] = $config['smtp_conn_options'] = [
    'ssl' => ['verify_peer' => true, 'verify_peer_name' => true, 'allow_self_signed' => false],
];
// Message headers are cached in the Roundcube database (volume mail_roundcube_state) to avoid IMAP round trips.
$config['imap_cache'] = 'db';
$config['messages_cache'] = true;
$config['imap_cache_ttl'] = '10d';
$config['messages_cache_ttl'] = '10d';
$config['imap_timeout'] = $config['smtp_timeout'] = 6;
$config['smtp_user'] = '%u';
$config['smtp_pass'] = '%p';
$config['smtp_auth_type'] = 'PLAIN';
$config['enable_installer'] = false;
$config['enable_spellcheck'] = false;
$config['show_images'] = 0;
$config['dont_override'] = ['show_images', 'skin', 'language', 'identities_level', 'imap_host', 'smtp_host'];
$config['log_session_id'] = 0;
$config['smtp_log'] = $config['log_logins'] = $config['log_session'] = false;
$config['imap_debug'] = $config['smtp_debug'] = $config['session_debug'] = false;
$config['display_version'] = false;

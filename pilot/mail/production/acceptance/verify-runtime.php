<?php
// This script only runs inside the local synthetic Roundcube container.
require '/usr/src/roundcubemail/program/include/iniset.php';
require '/usr/src/roundcubemail/plugins/crm_mail/crm_mail.php';
$plugin = (new ReflectionClass(crm_mail::class))->newInstanceWithoutConstructor();
$_SESSION['username'] = 'author@example.test';
foreach ([
    ['author@example.test', 'author@example.test', true],
    ['other@example.test', 'author@example.test', false],
    ['author@example.test', 'other@example.test', false],
] as [$envelope, $header, $allowed]) {
    $message = new Mail_mime();
    $message->headers(['From' => $header], true);
    $res = $plugin->enforce_sender(['from' => $envelope, 'message' => $message]);
    if (empty($res['abort']) !== $allowed) {
        throw new RuntimeException('Unexpected sender policy');
    }
}
$db = new PDO('sqlite:/var/roundcube/db/sqlite.db');
$rows = $db->query('SELECT vars FROM session')->fetchAll(PDO::FETCH_COLUMN);
if (!$rows) {
    throw new RuntimeException('No native session to verify');
}
foreach ($rows as $data) {
    // The native DB driver base64-encodes the AEAD ciphertext stored by our session driver.
    $stored = base64_decode($data, true);
    $raw = base64_decode($stored, true);
    if (!$raw || !str_starts_with($raw, '##') || str_contains($stored, 'username|')) {
        throw new RuntimeException('Unexpected session encoding');
    }
}

<?php

final class crm_mail_receipt_spool
{
    private const RETRY_INTERVAL = 15;
    private PDO $db;
    private string $key;

    public function __construct(string $file, string $runtimeKey)
    {
        $this->key = hash_hkdf('sha256', $runtimeKey, SODIUM_CRYPTO_SECRETBOX_KEYBYTES, 'crm-mail-receipts-v1');
        $this->db = new PDO('sqlite:' . $file, options: [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        if (!chmod($file, 0600)) {
            throw new RuntimeException('Receipt storage permissions unavailable.');
        }

        $this->db->exec('PRAGMA busy_timeout=1000');
        $this->db->exec('PRAGMA synchronous=FULL');
        $this->db->exec(
            'CREATE TABLE IF NOT EXISTS crm_mail_receipts (
                id TEXT PRIMARY KEY NOT NULL, payload BLOB NOT NULL, retry_after INTEGER NOT NULL
            )',
        );
        $this->db->exec('CREATE INDEX IF NOT EXISTS crm_mail_receipts_due ON crm_mail_receipts(retry_after, id)');
    }

    public function remember(array $receipt, int $now): string
    {
        $id = hash('sha256', $receipt['permit']);
        $nonce = random_bytes(SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        $payload = $nonce . sodium_crypto_secretbox(json_encode($receipt, JSON_THROW_ON_ERROR), $nonce, $this->key);
        $statement = $this->db->prepare(
            'INSERT INTO crm_mail_receipts(id,payload,retry_after) VALUES (:id,:payload,:retry_after)
             ON CONFLICT(id) DO NOTHING',
        );
        $statement->bindValue(':id', $id);
        $statement->bindValue(':payload', $payload, PDO::PARAM_LOB);
        $statement->bindValue(':retry_after', $now + self::RETRY_INTERVAL, PDO::PARAM_INT);
        $statement->execute();
        return $id;
    }

    public function claim(int $now): ?array
    {
        // Reserve one due receipt across PHP workers. Crashes can delay replay, not lose it.
        $statement = $this->db->prepare(
            'UPDATE crm_mail_receipts SET retry_after=:retry_after WHERE id=(
                SELECT id FROM crm_mail_receipts WHERE retry_after<=:now ORDER BY retry_after, id LIMIT 1
            ) RETURNING id,payload',
        );
        $statement->bindValue(':now', $now, PDO::PARAM_INT);
        $statement->bindValue(':retry_after', $now + self::RETRY_INTERVAL, PDO::PARAM_INT);
        $statement->execute();
        $row = $statement->fetch(PDO::FETCH_ASSOC);
        $statement->closeCursor();
        if (!$row) {
            return null;
        }

        $nonce = substr($row['payload'], 0, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        $ciphertext = substr($row['payload'], SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        $payload = sodium_crypto_secretbox_open($ciphertext, $nonce, $this->key);
        if ($payload === false) {
            return null;
        }
        $receipt = json_decode($payload, true, flags: JSON_THROW_ON_ERROR);
        if (!is_array($receipt) || !is_string($receipt['permit'] ?? null)
            || !hash_equals($row['id'], hash('sha256', $receipt['permit']))) {
            return null;
        }

        return ['id' => $row['id'], 'receipt' => $receipt];
    }

    public function complete(string $id): void
    {
        $statement = $this->db->prepare('DELETE FROM crm_mail_receipts WHERE id=?');
        $statement->execute([$id]);
    }
}

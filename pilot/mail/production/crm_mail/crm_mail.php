<?php

require_once __DIR__ . '/receipt_spool.php';

class crm_mail extends rcube_plugin
{
    private const MAIL_PATH = '/webmail/';
    private const GATEWAY = 'http://mail-authority:8011/_internal/mail/';
    private const RECEIPT_DB = '/var/roundcube/db/crm_mail_receipts.db';
    private const WORKBOOK_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    private const ORIGINAL_UNAVAILABLE = 'Исходное письмо перемещено, удалено или изменилось. Ответ с КП недоступен.';
    private const REPLY_ACCESS_CHANGED = 'Доступ к исходному ящику или сессии CRM изменился. Откройте ответ заново из заявки.';
    private ?array $granted = null;
    private ?array $reply = null;
    private ?string $composeId = null;
    private array $sendAttachments = [];
    private ?array $receipt = null;
    private ?string $password = null;
    private rcmail $app;

    public function init()
    {
        $this->app = rcmail::get_instance();
        $this->add_hook('write_log', static function (array $entry): array {
            // Roundcube error messages can include a URL, a login or server-supplied text.
            $entry['line'] = 'Mail runtime event';
            return $entry;
        });
        $this->add_hook('startup', [$this, 'gate']);
        $this->add_hook('authenticate', [$this, 'authenticate']);
        $this->add_hook('login_after', [$this, 'after_login']);
        $this->add_hook('login_failed', [$this, 'deny']);
        $this->add_hook('unauthenticated', [$this, 'deny']);
        $this->add_hook('logout_after', [$this, 'deny']);
        $this->add_hook('ready', [$this, 'browser_checks']);
        $this->add_hook('message_compose', [$this, 'start_reply']);
        $this->add_hook('message_compose_body', [$this, 'reply_thread']);
        $this->add_hook('attachment_get', [$this, 'inspect_reply_attachment']);
        $this->add_hook('message_before_send', [$this, 'enforce_sender']);
        $this->add_hook('message_sent', [$this, 'confirm_reply_delivery']);
        $this->add_hook('message_send_error', [$this, 'explain_delivery_error']);
        $this->register_action('plugin.crm-mail-check', [$this, 'heartbeat']);
    }

    public function gate(array $route): array
    {
        if (($_SERVER['HTTP_HOST'] ?? '') !== substr($this->app->config->get('request_url'), strpos($this->app->config->get('request_url'), '://') + 3)) {
            $this->deny();
        }

        if (isset($_POST['crm_ticket'])) {
            $ticket = $_POST['crm_ticket'];
            if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST'
                || ($_SERVER['REQUEST_URI'] ?? '') !== self::MAIL_PATH
                || ($_SERVER['HTTP_ORIGIN'] ?? '') !== getenv('SM_TECHNO_MAIL_CRM_ORIGIN')
                || ($_SERVER['HTTP_SEC_FETCH_SITE'] ?? '') !== 'same-site'
                || !is_string($ticket) || !$this->opaque($ticket)
                || count($_POST) !== 1) {
                $this->deny();
            }

            $grant = $this->bridge('redeem', ['ticket' => $ticket]);
            if (!isset($grant['mailbox'], $grant['lease']) || !$this->opaque($grant['lease'])) {
                $this->deny();
            }
            $mailbox = $grant['mailbox'];
            if (!is_string($mailbox) || !$this->configure_provider($grant['provider'] ?? null)) {
                $this->deny();
            }
            $password = $grant['password'] ?? null;
            unset($grant['password']);
            if (!is_string($password) || $password === '') {
                $this->deny();
            }

            // Invalidate the previous Roundcube session before using native Roundcube IMAP login.
            $this->app->kill_session();
            $this->granted = $grant;
            $this->password = $password;
            return ['task' => 'login', 'action' => 'login'];
        }

        $lease = $_SESSION['crm_mail_lease'] ?? null;
        $mailbox = $_SESSION['username'] ?? null;
        if ($route['task'] === 'login' || !$this->opaque($lease) || !is_string($mailbox)
            || empty($_SESSION['user_id'])) {
            $this->deny();
        }

        // Check the native URL before checking CRM. Leave valid sessions intact when their owners
        // open a copied URL from a different session.
        if (!$this->app->check_request()) {
            $this->deny();
        }
        $this->composeId = rcube_utils::get_input_string('_id', rcube_utils::INPUT_GPC);
        $pending = $_SESSION['crm_mail_pending_reply'] ?? null;
        $this->reply = $_SESSION['crm_mail_replies'][$this->composeId] ?? null;
        $grant = $this->bridge('check', ['lease' => $lease]);
        if (($grant['mailbox'] ?? null) !== $mailbox
            || !$this->configure_provider($grant['provider'] ?? null)) {
            $this->app->kill_session();
            $this->deny_mail($this->reply || $pending ? self::REPLY_ACCESS_CHANGED : null);
        }

        if ($pending || $this->reply) {
            $this->app->config->set('compose_save_localstorage', false);
            if ($route['task'] === 'mail' && $route['action'] === 'compose') {
                $this->app->config->set('drafts_mbox', '');
                $this->app->config->set('draft_autosave', 0);
            }
        }
        if ($this->reply && $route['action'] === 'send' &&
            (!empty($_GET['_saveonly']) || !empty($_POST['_draft']) || !empty($_POST['_draft_saveid'])
                || !empty($_POST['_is_html']) || isset($_POST['_pgpmime']))) {
            $this->deny_mail('Ответ с КП отправляется из открытой формы. Сохранение черновика и смена формата недоступны.');
        }

        return $route;
    }

    public function authenticate(array $args): array
    {
        if ($this->granted === null || $this->password === null) {
            $this->deny();
        }
        $args['host'] = $this->app->config->get('imap_host');
        $args['user'] = $this->granted['mailbox'];
        $args['pass'] = $this->password;
        $args['valid'] = true;
        // The CRM exchange authenticates the first request before a native session cookie exists.
        $args['cookiecheck'] = false;
        $this->password = null;
        return $args;
    }

    public function after_login(array $args): array
    {
        $_SESSION['crm_mail_lease'] = $this->granted['lease'];
        $reply = $this->granted['reply'] ?? null;
        if (!$reply) {
            return ['_task' => 'mail'];
        }
        $_SESSION['crm_mail_pending_reply'] = $reply;
        return ['_task' => 'mail', '_action' => 'compose', '_mbox' => 'INBOX', '_reply_uid' => $reply['uid']];
    }

    private function original_subject(array $reply): string
    {
        $storage = $this->app->get_storage();
        $storage->set_folder('INBOX');
        $storage->set_options(['all_headers' => true]);
        $folder = $storage->folder_data('INBOX');
        if ((string) ($folder['UIDVALIDITY'] ?? '') !== (string) $reply['uidvalidity']) {
            $this->deny_mail(self::ORIGINAL_UNAVAILABLE);
        }
        $header = $storage->get_message_headers($reply['uid'], 'INBOX', true);
        $raw = $storage->get_raw_headers($reply['uid']);
        if (!$header || !empty($header->flags['DELETED']) || !is_string($raw)) {
            $this->deny_mail(self::ORIGINAL_UNAVAILABLE);
        }
        $raw = preg_replace('/\r?\n[\t ]+/', ' ', $raw);
        preg_match_all('/^Message-ID:[\t ]*([^\r\n]*)/mi', $raw, $ids);
        preg_match_all('/^Reply-To:[\t ]*([^\r\n]*)/mi', $raw, $replyTo);
        preg_match_all('/^From:[\t ]*([^\r\n]*)/mi', $raw, $from);
        $addresses = $replyTo[1] ?: $from[1];
        if (count($ids[1]) !== 1 || trim($ids[1][0]) !== $reply['messageId']
            || $header->messageID !== $reply['messageId'] || count($addresses) !== 1
            || !$this->address_matches($addresses[0], $reply['address'])) {
            $this->deny_mail(self::ORIGINAL_UNAVAILABLE);
        }
        return rcmail_sendmail::reply_subject(str_replace("\n", '', (string) $header->get('subject')));
    }

    private function address_matches(mixed $value, string $address): bool
    {
        if (!is_string($value)) {
            return false;
        }
        $addresses = rcube_mime::decode_address_list($value, addronly: true);
        return count($addresses) === 1 && reset($addresses) === $address;
    }

    public function start_reply(array $compose): array
    {
        $reply = $_SESSION['crm_mail_pending_reply'] ?? null;
        if (!$reply) {
            return $compose;
        }
        $params = $compose['param'];
        if ((string) ($params['reply_uid'] ?? '') !== (string) $reply['uid']
            || ($params['mbox'] ?? '') !== 'INBOX' || !empty($params['all'])
            || !empty($params['draft_uid']) || !empty($params['forward_uid']) || !empty($params['uid'])) {
            $this->deny_mail(self::ORIGINAL_UNAVAILABLE);
        }
        $subject = $this->original_subject($reply);
        $workbook = $this->bridge('reply-compose', [
            'lease' => $_SESSION['crm_mail_lease'],
            'compose_id' => $compose['id'],
        ], true);
        $data = isset($workbook['data']) ? base64_decode($workbook['data'], true) : false;
        if (!$data || ($workbook['mimeType'] ?? null) !== self::WORKBOOK_MIME
            || !isset($workbook['name'], $workbook['sha256']) || hash('sha256', $data) !== $workbook['sha256']) {
            $this->deny_mail($workbook['detail'] ?? 'Не удалось приложить клиентский файл КП. Откройте ответ заново из заявки.');
        }

        unset($_SESSION['crm_mail_pending_reply']);
        $_SESSION['crm_mail_replies'][$compose['id']] = $reply + [
            'name' => $workbook['name'], 'sha256' => $workbook['sha256'], 'subject' => $subject,
        ];
        $compose['param'] = ['mbox' => 'INBOX', 'reply_uid' => $reply['uid'], 'html' => false,
            'to' => $reply['address'], 'subject' => $subject];
        $compose['attachments'] = [[
            'name' => $workbook['name'], 'mimetype' => self::WORKBOOK_MIME, 'data' => $data, 'size' => strlen($data),
        ]];
        return $compose;
    }

    public function reply_thread(array $args): array
    {
        if ($this->reply) {
            $compose = &$_SESSION['compose_data_' . $this->composeId];
            if (($compose['mode'] ?? null) !== rcmail_sendmail::MODE_REPLY
                || ($compose['reply_msgid'] ?? null) !== $this->reply['messageId']) {
                $this->deny_mail(self::ORIGINAL_UNAVAILABLE);
            }
            $compose['references'] = $this->reply['references'];
        }
        return $args;
    }

    public function inspect_reply_attachment(array $attachment): array
    {
        if ($this->reply && $this->app->action === 'send') {
            $path = $attachment['path'] ?? '';
            $checksum = $path && is_file($path) ? hash_file('sha256', $path) : false;
            $this->sendAttachments[] = [$attachment['name'], $attachment['mimetype'], $checksum];
        }
        return $attachment;
    }

    private function authorize_reply(array $args): array
    {
        $reply = $this->reply;
        $headers = $args['message']->headers();
        $address = $reply['address'];
        $subject = rcube_mime::decode_header((string) ($headers['Subject'] ?? ''), RCUBE_CHARSET);
        $references = trim(preg_replace('/[\r\n\t ]+/', ' ', (string) ($headers['References'] ?? '')));
        $invalid = ['abort' => true, 'error' => 'Проверьте получателя, тему и клиентский файл КП. При необходимости откройте ответ заново из заявки.'];
        if ($this->app->action !== 'send'
            || !$this->address_matches($args['mailto'], $address)
            || !$this->address_matches($headers['To'] ?? null, $address)
            || !empty($headers['Cc']) || !empty($headers['Bcc'])
            || $subject !== $reply['subject']
            || ($headers['In-Reply-To'] ?? null) !== $reply['messageId']
            || $references !== $reply['references']
            || $this->sendAttachments !== [[$reply['name'], self::WORKBOOK_MIME, $reply['sha256']]]) {
            return $invalid;
        }
        if ($this->original_subject($reply) !== $reply['subject']) {
            return $invalid;
        }
        $claim = $this->bridge('reply-authorize', [
            'lease' => $_SESSION['crm_mail_lease'], 'compose_id' => $this->composeId, 'address' => $address,
            'original_id' => $reply['messageId'], 'references' => $reply['references'],
            'outbound_id' => $headers['Message-ID'] ?? '', 'filename' => $reply['name'], 'sha256' => $reply['sha256'],
        ], true);
        if (!$this->opaque($claim['permit'] ?? null) || !is_string($claim['company'] ?? null)) {
            return ['abort' => true, 'error' => $claim['detail'] ?? self::REPLY_ACCESS_CHANGED];
        }
        $this->receipt = ['company' => $claim['company'], 'permit' => $claim['permit'], 'outbound_id' => $headers['Message-ID']];
        return $args;
    }

    public function confirm_reply_delivery(array $args): array
    {
        if ($this->receipt && $this->receipt['outbound_id'] === ($args['headers']['Message-ID'] ?? null)) {
            $spool = null;
            $stored = null;
            try {
                $spool = $this->receipt_spool();
                // Only message_sent can enqueue: Roundcube has already received SMTP acceptance.
                $stored = $spool->remember($this->receipt, time());
            } catch (Throwable) {
                rcube::write_log('errors', 'CRM reply receipt could not be stored.');
            }
            $acknowledged = $this->deliver_receipt($this->receipt) || $this->deliver_receipt($this->receipt);
            if ($acknowledged) {
                if ($stored) {
                    try {
                        $spool->complete($stored);
                    } catch (Throwable) {
                        // Deletion can be retried after an idempotent acknowledgement.
                        rcube::write_log('errors', 'CRM reply receipt could not be removed.');
                    }
                }
                $this->app->output->command('plugin.crm-mail-reply-recorded', []);
            } else {
                if ($stored) {
                    $_SESSION['crm_mail_waiting_receipt_id'] = $stored;
                } else {
                    $_SESSION['crm_mail_delivery_receipt'] = $this->receipt;
                }
                $this->app->output->command('plugin.crm-mail-reply-receipt-pending', []);
            }
            unset($_SESSION['crm_mail_replies'][$this->composeId]);
        }
        return $args;
    }

    public function browser_checks(array $args): array
    {
        if (!($this->app->output instanceof rcmail_output_html)) {
            return $args;
        }

        if ($args['task'] === 'mail' && $args['action'] === 'show' && !$this->app->output->get_env('framed')) {
            // 1.7.7 immediately marks the message read on IMAP, then pings a native parent list.
            // A standalone message view embedded by CRM has no such list to update.
            $this->app->output->add_script(<<<'JS'
if (window.parent !== window) {
    try { void window.parent.location.origin; }
    catch { rcmail.set_unread_message = function () {}; }
}
JS, 'head_top');
        }

        // The CRM chooses the appearance for this skin, including message preview frames.
        $this->app->config->set('dark_mode_support', false);
        $this->app->output->set_env('dark_mode_support', false);
        $this->include_stylesheet('crm-mail.css');

        if ($this->reply && $args['action'] === 'compose') {
            $this->app->output->set_env('crm_mail_client_reply', true);
        }
        $this->app->output->set_env('crm_mail_origin', getenv('SM_TECHNO_MAIL_CRM_ORIGIN'));
        if (!$this->app->output->get_env('framed')) {
            $this->app->output->set_env('crm_mail_check_url', $this->app->url([
                '_task' => 'mail',
                '_action' => 'plugin.crm-mail-check',
            ], true, false, true));
            $this->include_script('bridge.js');
        } elseif ($args['task'] === 'mail' && $args['action'] === 'preview') {
            $this->include_script('bridge.js');
        }
        return $args;
    }

    private function receipt_spool(): crm_mail_receipt_spool
    {
        return new crm_mail_receipt_spool(self::RECEIPT_DB, $this->app->config->get('des_key'));
    }

    private function deliver_receipt(array $receipt): bool
    {
        return !empty($this->bridge('reply-delivered', $receipt)['acknowledged']);
    }

    private function replay_receipt(): bool
    {
        if (!is_file(self::RECEIPT_DB)) {
            return false;
        }
        try {
            $spool = $this->receipt_spool();
            $entry = $spool->claim(time());
            if (!$entry || !$this->deliver_receipt($entry['receipt'])) {
                return false;
            }
            $spool->complete($entry['id']);
            if (($_SESSION['crm_mail_waiting_receipt_id'] ?? null) === $entry['id']) {
                unset($_SESSION['crm_mail_waiting_receipt_id']);
                return true;
            }
        } catch (Throwable) {
            rcube::write_log('errors', 'CRM reply receipt could not be replayed.');
        }
        return false;
    }

    public function heartbeat(): never
    {
        $receipt = $_SESSION['crm_mail_delivery_receipt'] ?? null;
        $recorded = $this->replay_receipt();
        if ($receipt && $this->deliver_receipt($receipt)) {
            unset($_SESSION['crm_mail_delivery_receipt']);
            $recorded = true;
        }
        if ($recorded) {
            header('X-CRM-Mail-Reply-Recorded: 1');
        }
        http_response_code(204);
        exit;
    }

    public function enforce_sender(array $args): array
    {
        $mailbox = $_SESSION['username'] ?? '';
        $blocked = ['abort' => true, 'error' => 'sendingfailed'];
        if (!is_string($args['from']) || strcasecmp($args['from'], $mailbox) !== 0 || !$mailbox) {
            return $blocked;
        }
        $from_seen = false;
        foreach ($args['message']->headers() as $name => $value) {
            $name = strtolower($name);
            if (in_array($name, ['resent-from', 'resent-sender'], true)) {
                return $blocked;
            }
            if (in_array($name, ['from', 'sender'], true)) {
                $addresses = rcube_mime::decode_address_list($value, addronly: true);
                if (count($addresses) !== 1 || strcasecmp(reset($addresses), $mailbox) !== 0) {
                    return $blocked;
                }
                $from_seen = $from_seen || $name === 'from';
            }
        }
        if (!$from_seen) {
            return $blocked;
        }
        $args['from'] = $mailbox;
        return $this->reply ? $this->authorize_reply($args) : $args;
    }

    public function explain_delivery_error(array $args): array
    {
        $label = $args['error']['label'] ?? null;
        if ($this->receipt) {
            // These labels occur before DATA. For DATA itself, roundcube 1.7.7 preserves
            // an explicit 4xx/5xx SMTP reply in vars.msg, otherwise the outcome is uncertain.
            $refused = in_array($label, ['smtpconnerror', 'smtpautherror', 'smtpfromerror', 'smtptoerror',
                'smtputf8error', 'smtpsizeerror'], true)
                || ($label === 'smtperror' && preg_match('/\A\[[45][0-9]{2}\] /', $args['error']['vars']['msg'] ?? ''));
            if ($refused && !empty($this->bridge('reply-rejected', $this->receipt)['rejected'])) {
                return ['error' => 'Почтовый сервер отклонил письмо. Чтобы попробовать снова, откройте ответ из заявки.'];
            }
            return ['error' => 'Не удалось подтвердить отправку. Проверьте папку «Отправленные» перед повтором.'];
        }
        if ($label === 'smtperror') {
            return ['error' => 'Не удалось подтвердить отправку. Перед повтором проверьте папку «Отправленные».'];
        }

        return $args;
    }

    public function deny(): never
    {
        $this->deny_mail(null);
    }

    private function deny_mail(?string $reason): never
    {
        http_response_code(403);
        header('Content-Type: text/html; charset=UTF-8');
        echo '<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Почта CRM</title></head>';
        echo '<body data-crm-mail-denied="true" data-crm-origin="' . htmlspecialchars(getenv('SM_TECHNO_MAIL_CRM_ORIGIN'), ENT_QUOTES) . '"><main><h1>Почта недоступна</h1>';
        echo '<p id="crm-mail-denial">' . htmlspecialchars($reason ?? 'Откройте раздел «Почта» в CRM ещё раз.',
            ENT_QUOTES) . '</p></main>';
        echo '<script src="/webmail/static.php/plugins/crm_mail/bridge.js"></script></body></html>';
        exit;
    }

    private function opaque(mixed $value): bool
    {
        return is_string($value) && (bool) preg_match('/\A[A-Za-z0-9_-]{32,128}\z/D', $value);
    }

    private function configure_provider(mixed $provider): bool
    {
        $hosts = match ($provider) {
            'yandex' => ['imap.yandex.ru', 'smtp.yandex.ru'],
            'reg_ru' => ['mail.hosting.reg.ru', 'mail.hosting.reg.ru'],
            default => null,
        };
        if ($hosts === null) {
            return false;
        }
        $this->app->config->set('imap_host', 'ssl://' . $hosts[0] . ':993');
        $this->app->config->set('smtp_host', 'ssl://' . $hosts[1] . ':465');
        return true;
    }

    private function bridge(string $action, array $claim, bool $explain = false): array
    {
        $key = getenv('SM_TECHNO_MAIL_BRIDGE_SECRET');
        if (!$this->opaque($key)) {
            return [];
        }

        $handle = curl_init(self::GATEWAY . $action);
        curl_setopt_array($handle, [
            CURLOPT_HTTPHEADER => [
                'Content-Type: application/json',
                'X-Mail-Bridge-Key: ' . $key,
            ],
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => json_encode($claim, JSON_THROW_ON_ERROR),
            CURLOPT_CONNECTTIMEOUT_MS => 1000,
            CURLOPT_TIMEOUT_MS => 2500,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTP,
            CURLOPT_PROXY => '',
        ]);

        $response = curl_exec($handle);
        $status = curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
        curl_close($handle);

        if (!is_string($response)) {
            return [];
        }
        $result = json_decode($response, true) ?? [];
        if ($status === 200) {
            return $result;
        }
        if ($explain && in_array($status, [403, 404, 409], true) && is_string($result['detail'] ?? null)) {
            return ['detail' => $result['detail']];
        }
        return [];
    }
}

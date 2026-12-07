<?php

class crm_mail extends rcube_plugin
{
    private const MAIL_PATH = '/webmail/';
    private const GATEWAY = 'http://mail-authority:8011/_internal/mail/';
    private ?array $granted = null;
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
        $this->add_hook('message_before_send', [$this, 'enforce_sender']);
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
        $grant = $this->bridge('check', ['lease' => $lease]);
        if (($grant['mailbox'] ?? null) !== $mailbox
            || !$this->configure_provider($grant['provider'] ?? null)) {
            $this->app->kill_session();
            $this->deny();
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
        return ['_task' => 'mail'];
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

    public function heartbeat(): never
    {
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
        return $args;
    }

    public function explain_delivery_error(array $args): array
    {
        if (($args['error']['label'] ?? null) === 'smtperror') {
            return ['error' => 'Не удалось подтвердить отправку. Перед повтором проверьте папку «Отправленные».'];
        }

        return $args;
    }

    public function deny(): never
    {
        http_response_code(403);
        header('Content-Type: text/html; charset=UTF-8');
        echo '<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Почта CRM</title></head>';
        echo '<body data-crm-mail-denied="true" data-crm-origin="' . htmlspecialchars(getenv('SM_TECHNO_MAIL_CRM_ORIGIN'), ENT_QUOTES) . '"><main><h1>Почта недоступна</h1>';
        echo '<p>Откройте раздел «Почта» в CRM ещё раз.</p></main>';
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

    private function bridge(string $action, array $claim): array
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

        return $status === 200 && is_string($response) ? (json_decode($response, true) ?? []) : [];
    }
}

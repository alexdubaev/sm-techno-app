<?php

// Preserve the native DB driver's merge, expiry and GC semantics around encrypted session data.
class rcube_session_encrypted extends rcube_session_db
{
    public function read($key)
    {
        $encrypted = parent::read($key);
        if ($encrypted === '') {
            return '';
        }
        $plain = rcube::get_instance()->decrypt($encrypted);
        if (!is_string($plain) || !str_starts_with($plain, $key . "\0")) {
            $this->destroy($key);
            return $this->vars = '';
        }
        return $this->vars = substr($plain, strlen($key) + 1);
    }

    protected function save($key, $vars)
    {
        return parent::save($key, $this->encrypt_vars($key, $vars));
    }

    protected function update($key, $newvars, $oldvars)
    {
        if ($newvars === $oldvars) {
            return parent::update($key, '', '');
        }
        return parent::update($key, $this->encrypt_vars($key, $newvars), '');
    }

    private function encrypt_vars($key, $vars): string
    {
        $encrypted = rcube::get_instance()->encrypt($key . "\0" . $vars);
        if (!$encrypted) {
            throw new RuntimeException('Session storage unavailable.');
        }
        return $encrypted;
    }
}

import re
from pathlib import Path

PRODUCTION = Path(__file__).resolve().parents[1] / "pilot" / "mail" / "production"


def test_only_static_assets_are_cacheable_and_everything_else_stays_no_store():
    conf = (PRODUCTION / "webmail.conf").read_text(encoding="utf-8")
    headers = re.findall(r'Header always set Cache-Control "([^"]+)"', conf)
    assert headers == ["no-store", "public, max-age=604800"]
    block = re.search(r'<LocationMatch "([^"]+)">(.*?)</LocationMatch>', conf.split('"no-store"', 1)[1], re.S)
    assert block and "max-age=604800" in block.group(2)
    assert 'Cache-Control "public, max-age=604800" "expr=%{REQUEST_STATUS} == 200"' in block.group(2)
    pattern = block.group(1)
    assert re.search(pattern, "/webmail/static.php/plugins/crm_mail/bridge.js")
    assert re.search(pattern, "/webmail/" + "a" * 24 + "/static.php/skins/elastic/styles/styles.min.css")
    for private in ("/webmail/", "/webmail/?_task=mail", "/webmail/" + "a" * 24 + "/?_task=mail&_action=list"):
        assert not re.search(pattern, private)


def test_roundcube_caches_message_headers_in_its_database_for_ten_days():
    config = (PRODUCTION / "mail.inc.php").read_text(encoding="utf-8")
    assert "$config['imap_cache'] = 'db';" in config
    assert "$config['messages_cache'] = true;" in config
    assert "$config['imap_cache_ttl'] = '10d';" in config
    assert "$config['messages_cache_ttl'] = '10d';" in config

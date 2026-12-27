"""Small standard-library authentication and origin primitives for ZeroTrack."""
import hashlib
import hmac
import ipaddress
import re
import secrets
from urllib.parse import urlsplit

SESSION_LIFETIME = 12 * 60 * 60
COOKIE_NAME = "zt_session"
# Deliberate bounded cost. Revisit capacity and KDF policy before public deployment.
SCRYPT_N = 2 ** 15
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_MAXMEM = 64 * 1024 * 1024


def normalize_email(value):
    if not isinstance(value, str) or not 3 <= len(value) <= 254:
        raise ValueError("Invalid email")
    if not re.fullmatch(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+", value):
        raise ValueError("Invalid email")
    return value.lower()


def password_bytes(value):
    if not isinstance(value, str) or not 12 <= len(value) <= 128:
        raise ValueError("Password must contain 12–128 characters")
    try:
        return value.encode("utf-8")
    except UnicodeError as exc:
        raise ValueError("Invalid password encoding") from exc


def derive_password(password, salt_hex):
    return hashlib.scrypt(password_bytes(password), salt=bytes.fromhex(salt_hex),
                          n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P,
                          maxmem=SCRYPT_MAXMEM).hex()


def make_password(password):
    salt = secrets.token_hex(16)
    return salt, derive_password(password, salt)


def verify_password(password, salt, digest):
    return hmac.compare_digest(derive_password(password, salt), digest)


def session_digest(token):
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        return None
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def pseudonym(key_hex, ip, ua, timestamp):
    # Only a site-specific, UTC-day pseudonym is persisted, not the IP or UA.
    # Length-prefix the components to avoid ambiguities.
    message = f"{int(timestamp // 86400)}:{len(ip)}:{ip}:{len(ua)}:{ua}".encode("utf-8", errors="replace")
    return hmac.new(bytes.fromhex(key_hex), message, hashlib.sha256).hexdigest()[:32]


def normalize_origin(value):
    """Strict HTTP(S) origin, no paths, login, query, fragment or wildcards."""
    if not isinstance(value, str) or not 1 <= len(value) <= 512:
        raise ValueError("Expected an HTTP(S) origin")
    if not value.isascii() or any(ord(c) <= 32 or ord(c) == 127 for c in value):
        raise ValueError("Invalid origin")
    try:
        u = urlsplit(value)
        host = u.hostname
        port = u.port
    except ValueError as exc:
        raise ValueError("Invalid origin") from exc
    if (u.scheme not in ("http", "https") or not host or u.username is not None
            or u.password is not None or u.path != "" or u.query or u.fragment
            or "?" in value or "#" in value or "\\" in value or "%" in value
            or u.netloc.endswith(":")):
        raise ValueError("Expected an HTTP(S) origin")
    try:
        address = ipaddress.ip_address(host)
        hostname = f"[{address.compressed}]" if address.version == 6 else address.compressed
    except ValueError:
        if len(host) > 253 or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", p)
                                      for p in host.split(".")):
            raise ValueError("Invalid hostname")
        if all(c in "0123456789." for c in host):
            raise ValueError("Invalid IP address")
        hostname = host
    if port == 0:
        raise ValueError("Invalid port")
    default_port = 443 if u.scheme == "https" else 80
    normalized = f"{u.scheme}://{hostname}" + (f":{port}" if port is not None and port != default_port else "")
    # Permit case/default port during setup, but never credentials/paths.
    return normalized

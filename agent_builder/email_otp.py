"""Email OTP delivery via Gmail App Password SMTP (zero demo fallback).

Environment variables:
- ``TECTONIC_SMTP_USER``: Gmail / service account email (e.g. ``service@gmail.com``)
- ``TECTONIC_SMTP_APP_PASSWORD``: 16-character Gmail App Password (spaces ignored)
- ``TECTONIC_SMTP_HOST``: SMTP host (default: ``smtp.gmail.com``)
- ``TECTONIC_SMTP_PORT``: SMTP port (default: ``465`` for SSL, or ``587`` for STARTTLS)
- ``TECTONIC_SENDER_NAME``: Display name (default: ``Tectonic Agent Studio``)
"""

from __future__ import annotations

import hashlib
import hmac
import html
import logging
import os
import re
import secrets
import smtplib
import socket
import ssl
from email.message import EmailMessage
from email.utils import formataddr

logger = logging.getLogger("tectonic.email_otp")

_EMAIL_RE = re.compile(r"^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]{2,}$")
_RESERVED_DOMAINS = frozenset({"localhost", "localdomain", "tectonic.local", "invalid", "test", "local"})

OTP_TTL_SECONDS = 600  # 10 minutes
OTP_RESEND_COOLDOWN_SECONDS = 30
OTP_MAX_ATTEMPTS = 5


class EmailDeliveryError(ValueError):
    """Raised when an email address is invalid, unreachable, or SMTP cannot deliver the OTP."""


def smtp_config() -> dict[str, str | int]:
    user = (os.getenv("TECTONIC_SMTP_USER") or "").strip()
    raw_password = os.getenv("TECTONIC_SMTP_APP_PASSWORD") or ""
    # Google displays 16-char App Passwords in 4-char groups separated by spaces.
    app_password = "".join(raw_password.split())
    host = (os.getenv("TECTONIC_SMTP_HOST") or "smtp.gmail.com").strip() or "smtp.gmail.com"
    try:
        port = int((os.getenv("TECTONIC_SMTP_PORT") or "465").strip())
    except ValueError:
        port = 465
    sender_email = (os.getenv("TECTONIC_SENDER_EMAIL") or user).strip()
    sender_name = (os.getenv("TECTONIC_SENDER_NAME") or "Tectonic Agent Studio").strip() or "Tectonic Agent Studio"
    return {
        "user": user,
        "password": app_password,
        "host": host,
        "port": port,
        "sender_email": sender_email,
        "sender_name": sender_name,
    }


def is_smtp_configured() -> bool:
    cfg = smtp_config()
    return bool(cfg["user"] and cfg["password"])


def _check_domain_reachable(domain: str) -> bool:
    """Verify via DNS that the email domain resolves before attempting SMTP delivery."""
    try:
        results = socket.getaddrinfo(domain, None)
        return bool(results)
    except OSError:
        return False


def validate_deliverable_email(email: str) -> str:
    """Validate syntax and domain DNS reachability; returns normalized lowercase email."""
    clean = (email or "").strip().lower()
    if not clean or len(clean) > 254 or not _EMAIL_RE.match(clean):
        raise EmailDeliveryError("Please enter a valid email address.")
    local, _, domain = clean.partition("@")
    if not local or not domain or ".." in clean or domain.startswith("-") or domain.endswith("-"):
        raise EmailDeliveryError("Please enter a valid email address.")
    tld = domain.rsplit(".", 1)[-1]
    if domain in _RESERVED_DOMAINS or tld in _RESERVED_DOMAINS:
        raise EmailDeliveryError("Invalid email domain. Please enter a real email address.")
    if not _check_domain_reachable(domain):
        raise EmailDeliveryError(
            f"Invalid email address: domain '{domain}' does not appear to exist or accept mail."
        )
    return clean


def generate_otp_code() -> str:
    """Return a cryptographically random 6-digit numeric OTP."""
    return f"{secrets.randbelow(900000) + 100000:06d}"


def hash_otp(email: str, otp: str, secret: str) -> str:
    payload = f"{email.strip().lower()}:{otp.strip()}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()


def verify_otp_hash(email: str, otp: str, expected_hash: str, secret: str) -> bool:
    candidate = hash_otp(email, otp, secret)
    return hmac.compare_digest(candidate, expected_hash)


def _build_otp_message(
    *,
    recipient_email: str,
    username: str,
    otp_code: str,
    sender_name: str,
    sender_email: str,
) -> EmailMessage:
    msg = EmailMessage()
    msg["Subject"] = f"{otp_code} is your Tectonic verification code"
    msg["From"] = formataddr((sender_name, sender_email))
    msg["To"] = recipient_email
    msg.set_content(
        f"Hello {username},\n\n"
        f"Your Tectonic Agent Studio verification code is: {otp_code}\n\n"
        f"This code expires in {OTP_TTL_SECONDS // 60} minutes.\n"
        "If you did not request this account, you can safely ignore this email.\n"
    )
    msg.add_alternative(
        f"""\
<!DOCTYPE html>
<html>
  <body style="margin:0;padding:24px;background:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#e2e8f0;">
    <div style="max-width:480px;margin:0 auto;background:#111827;border:1px solid #1e293b;border-radius:16px;padding:28px;">
      <div style="font-size:13px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:#38bdf8;margin-bottom:8px;">
        Tectonic Agent Studio
      </div>
      <h1 style="margin:0 0 12px;font-size:20px;color:#f8fafc;">Verify your email address</h1>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#cbd5e1;">
        Hi <strong>{html.escape(username)}</strong>, enter this 6-digit code to finish creating your Tectonic workspace:
      </p>
      <div style="background:#0b1220;border:1px solid #334155;border-radius:12px;padding:18px;text-align:center;margin-bottom:20px;">
        <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.25em;color:#ffffff;">
          {otp_code}
        </span>
      </div>
      <p style="margin:0;font-size:12px;line-height:1.5;color:#94a3b8;">
        Expires in {OTP_TTL_SECONDS // 60} minutes. Never share this code with anyone.
      </p>
    </div>
  </body>
</html>
""",
        subtype="html",
    )
    return msg


def _send_via_smtp(msg: EmailMessage, cfg: dict[str, str | int]) -> None:
    host = str(cfg["host"])
    port = int(cfg["port"])
    user = str(cfg["user"])
    password = str(cfg["password"])
    context = ssl.create_default_context()

    if port == 465:
        with smtplib.SMTP_SSL(host, port, timeout=15, context=context) as server:
            server.login(user, password)
            refused = server.send_message(msg)
    else:
        with smtplib.SMTP(host, port, timeout=15) as server:
            server.ehlo()
            server.starttls(context=context)
            server.ehlo()
            server.login(user, password)
            refused = server.send_message(msg)

    if refused:
        raise smtplib.SMTPRecipientsRefused(refused)


def send_otp_email(*, recipient_email: str, username: str, otp_code: str) -> None:
    """Send a 6-digit verification OTP via real SMTP (Gmail App Password). Never uses a demo fallback."""
    cfg = smtp_config()
    if not cfg["user"] or not cfg["password"]:
        raise EmailDeliveryError(
            "Email verification service is not configured. Set TECTONIC_SMTP_USER and TECTONIC_SMTP_APP_PASSWORD."
        )

    msg = _build_otp_message(
        recipient_email=recipient_email,
        username=username,
        otp_code=otp_code,
        sender_name=str(cfg["sender_name"]),
        sender_email=str(cfg["sender_email"]),
    )

    try:
        _send_via_smtp(msg, cfg)
    except smtplib.SMTPAuthenticationError as exc:
        logger.warning("Gmail SMTP authentication failed for sender %s (code=%s)", cfg["user"], exc.smtp_code)
        raise EmailDeliveryError(
            "Email service authentication failed. Verify TECTONIC_SMTP_USER and your 16-character Gmail App Password."
        ) from exc
    except (smtplib.SMTPRecipientsRefused, smtplib.SMTPSenderRefused, smtplib.SMTPDataError) as exc:
        logger.warning("SMTP rejected recipient %s: %s", recipient_email, type(exc).__name__)
        raise EmailDeliveryError(
            "Invalid email address or mail server rejected delivery — unable to send OTP."
        ) from exc
    except (smtplib.SMTPException, OSError, TimeoutError) as exc:
        logger.warning("SMTP error sending OTP to %s: %s", recipient_email, exc)
        raise EmailDeliveryError(
            "Unable to deliver verification OTP to that email address right now. Please verify your email and try again."
        ) from exc

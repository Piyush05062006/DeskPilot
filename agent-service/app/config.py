"""Settings from the .env file at the project root (shared with the gateway)."""
import os
import ssl
from pathlib import Path

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[2] / ".env")

JWT_SECRET = os.environ["JWT_SECRET"]
MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")

STORE_NAME = os.getenv("STORE_NAME") or "DeskPilot"
RETURN_WINDOW_DAYS = int(os.getenv("RETURN_WINDOW_DAYS") or 7)
DEMO_DATA = (os.getenv("DEMO_DATA") or "").lower() == "true"

MONGO_URI = os.getenv("MONGO_URI", "mongodb://127.0.0.1:27017")
MONGO_DB = os.getenv("MONGO_DB", "deskpilot")

DB = {
    "host": os.getenv("DB_HOST", "127.0.0.1"),
    "port": int(os.getenv("DB_PORT", "3306")),
    "user": os.getenv("DB_USER", "root"),
    "password": os.getenv("DB_PASSWORD", ""),
    "database": os.getenv("DB_NAME", "deskpilot"),
}
# Hosted databases need an encrypted, verified connection.
if os.getenv("DB_SSL") == "true":
    context = ssl.create_default_context(cadata=os.getenv("DB_SSL_CA") or None)
    # Python 3.13 also rejects some providers' older certificate formats, which Node accepts.
    # The certificate chain and host name are still verified.
    context.verify_flags &= ~ssl.VERIFY_X509_STRICT
    DB["ssl"] = context

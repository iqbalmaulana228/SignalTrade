"""Setup pytest: pakai database sementara dan matikan scheduler saat tes."""
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

os.environ["DB_PATH"] = os.path.join(tempfile.mkdtemp(), "test_bot.db")
os.environ["SCHEDULER_ENABLED"] = "false"
os.environ["TELEGRAM_BOT_TOKEN"] = ""
os.environ["TELEGRAM_CHAT_ID"] = ""
os.environ["DASHBOARD_TOKEN"] = ""

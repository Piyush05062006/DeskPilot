import os
import subprocess
from pathlib import Path

import pytest

# Tests use their own databases, never the ones the app uses.
os.environ["MONGO_DB"] = "deskpilot_test"
os.environ["DB_NAME"] = "deskpilot_test"
os.environ.update(DEMO_DATA="true", STORE_NAME="DeskPilot", RETURN_WINDOW_DAYS="7")


@pytest.fixture(scope="session", autouse=True)
def seeded_database():
    gateway = Path(__file__).resolve().parents[2] / "gateway"
    subprocess.run(
        ["node", "--env-file=../.env", "db/setup.js", "--reset"], cwd=gateway, check=True
    )

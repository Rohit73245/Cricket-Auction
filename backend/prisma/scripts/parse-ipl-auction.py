from pathlib import Path
from datetime import datetime
import re
import json

folder = Path("prisma/data/players/IPL/2026")
text = (folder / "raw/auction-list.txt").read_text()

countries = (
    "India|Australia|New Zealand|South Africa|England|"
    "Sri Lanka|Afghanistan|West Indies|Bangladesh|"
    "Ireland|Malaysia|Zimbabwe"
)

pattern = (
    rf"^\s*(\d+)\s+\d+\s+[A-Z]+\d+\s+"
    rf"(.+?)\s+({countries})(?:\s+[A-Z]+)?\s+"
    r"(\d{2}/\d{2}/\d{4})\s+\d+\s+"
    r"(BATTER|BOWLER|ALL-ROUNDER|WICKETKEEPER)\s+"
    r".*?\b(Capped|Uncapped|Associate)\s+(\d+)"
)

roles = {
    "BATTER": "BATTER",
    "BOWLER": "BOWLER",
    "ALL-ROUNDER": "ALL_ROUNDER",
    "WICKETKEEPER": "WICKET_KEEPER"
}

players = []

for line in text.splitlines():
    m = re.match(pattern, line)
    if not m:
        continue

    classification = m[6].upper()

    players.append({
        "serial": int(m[1]),
        "name": " ".join(m[2].split()),
        "nationality": m[3],
        "dateOfBirth": datetime.strptime(m[4], "%d/%m/%Y").date().isoformat(),
        "role": roles[m[5]],
        "classification": classification,
        "isCapped": None if classification == "ASSOCIATE" else classification == "CAPPED",
        "isRetained": False,
        "basePrice": int(m[7]) * 100000
    })

if sorted(p["serial"] for p in players) != list(range(1, 370)):
    raise SystemExit("Missing or duplicate player serials.")

output = folder / "auction-list-extracted.json"

output.write_text(json.dumps(players, indent=2, ensure_ascii=False))

print("Players extracted:", len(players))
print("Saved to:", output)

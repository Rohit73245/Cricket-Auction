from pathlib import Path
from datetime import datetime
import re
import json

folder = Path("prisma/data/players/IPL/2026")
text = (folder / "raw/auction-list-2025.txt").read_text()

countries = (
    "Afghanistan|Australia|Bangladesh|England|India|Ireland|"
    "New Zealand|Scotland|South Africa|Sri Lanka|USA|West Indies|Zimbabwe"
)

pattern = (
    rf"^\s*(\d+)\s+\d+\s+[A-Z]+\d+\s+"
    rf"(.+?)\s+({countries})(?:\s+[A-Z]+)?\s+"
    r"(\d{2}/\d{2}/\d{4})\s+\d+\s+"
    r"(BATTER|BOWLER|ALL-ROUNDER|WICKETKEEPER)"
    r"\s+.*?\b(Capped|Uncapped|Associate)\s+(\d+)"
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

    players.append({
        "serial": int(m[1]),
        "name": " ".join(m[2].split()),
        "nationality": m[3],
        "dateOfBirth": datetime.strptime(m[4], "%d/%m/%Y").date().isoformat(),
        "role": roles[m[5]],
        "historicalClassification": m[6].upper(),
        "sourceSeason": "2025"
    })

if sorted(p["serial"] for p in players) != list(range(1, 578)):
    raise SystemExit("Missing or duplicate player serials.")

output = folder / "auction-list-2025-extracted.json"
output.write_text(json.dumps(players, indent=2, ensure_ascii=False))

print("Players extracted:", len(players))
print("Saved to:", output)

from pathlib import Path
import re
import json

folder = Path("prisma/data/players/IPL/2026")
text = (folder / "raw/retained-players.txt").read_text()

lines = []
for line in text.splitlines():
    line = line.strip()
    if not line:
        continue
    if line.startswith(("https://", "TATA IPL 2026 Player Retentions Announced")):
        continue
    lines.append(line)

text = " ".join(lines)
text = text.split("The list of retained players is as below.")[1]
text = text.split("Notes: Amounts")[0]

pattern = (
    r"(?:Chennai Super Kings|Delhi Capitals|Gujarat Titans|Kolkata Knight Riders|Lucknow Super Giants|Mumbai Indians|Punjab Kings|Rajasthan Royals|Royal Challengers Bengaluru|Sunrisers Hyderabad)\s+\((CSK|DC|GT|KKR|LSG|MI|PBKS|RR|RCB|SRH)\)"
    r"\s+(\d+) players retained \| (\d+) overseas \| Total"
    r"\s+spent: ₹[\d.]+ \| Cap remaining: ₹[\d.]+"
)

teams = list(re.finditer(pattern, text))
players = []

for i, team in enumerate(teams):
    end = teams[i+1].start() if i+1 < len(teams) else len(text)
    names = text[team.end():end].strip().rstrip(".")

    records = []
    for name in names.split(","):
        name = name.strip()
        overseas = name.startswith("*")
        traded = "(T)" in name

        records.append({
            "name": name.lstrip("*").replace("(T)", "").strip(),
            "retainedTeam": team[1],
            "isOverseas": overseas,
            "isTraded": traded,
            "isRetained": True
        })

    if len(records) != int(team[2]):
        raise SystemExit(f"Player count mismatch: {team[1]}")

    if sum(p["isOverseas"] for p in records) != int(team[3]):
        raise SystemExit(f"Overseas count mismatch: {team[1]}")

    players.extend(records)
    print(team[1], len(records))

if len(teams) != 10 or len(players) != 173:
    raise SystemExit("Retention count mismatch.")

if len({p["name"].casefold() for p in players}) != 173:
    raise SystemExit("Duplicate player names detected.")

output = folder / "retained-players-extracted.json"
output.write_text(json.dumps(players, indent=2, ensure_ascii=False))

print("Total retained players:", len(players))
print("Overseas:", sum(p["isOverseas"] for p in players))
print("Saved to:", output)

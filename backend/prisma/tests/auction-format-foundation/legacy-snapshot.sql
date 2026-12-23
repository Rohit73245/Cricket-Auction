SELECT 'Auction', (
  to_jsonb(a) - ARRAY['format','rulebookId','datasetId']
)::text FROM "Auction" a ORDER BY a.id;

SELECT 'AuctionTeam', (
  to_jsonb(t) - ARRAY[
    'retentionDeduction','retentionInitializedAt'
  ]
)::text FROM "AuctionTeam" t ORDER BY t.id;

SELECT 'AuctionPlayer', to_jsonb(p)::text
FROM "AuctionPlayer" p ORDER BY p.id;

SELECT 'Bid', to_jsonb(b)::text
FROM "Bid" b ORDER BY b.id;

SELECT 'Player', to_jsonb(p)::text
FROM "Player" p ORDER BY p.id;

SELECT 'LeagueRules', to_jsonb(r)::text
FROM "LeagueRules" r ORDER BY r.id;

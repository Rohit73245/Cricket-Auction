import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

interface HistoricalTeam {
  name: string;
  short: string;
  color: string;
}

const paths = [
  '../../../shared/historical-teams.json',
  '../../../../shared/historical-teams.json',
].map(path => fileURLToPath(new URL(path, import.meta.url)));

const datasetPath = paths.find(path => existsSync(path));

if (!datasetPath) {
  throw new Error('Shared historical team dataset not found.');
}

export const HISTORICAL_TEAMS: Record<
  string,
  Record<string, HistoricalTeam[]>
> = JSON.parse(readFileSync(datasetPath, 'utf8'));

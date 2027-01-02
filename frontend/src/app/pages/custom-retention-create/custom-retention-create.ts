import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { CustomRetentionApiService } from '../../services/custom-retention-api';
import type { CustomRetentionCurrency } from '../../services/custom-retention-response';

export interface CustomTeamDraftRow {
  readonly teamCode: string;
  readonly teamName: string;
  readonly logoUrl: string;
}

export interface CustomPreviousPlayerRow {
  readonly name: string;
  readonly role: string;
  readonly nationality: string;
  readonly basePrice: string;
  readonly previousTeam: string;
}

const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

/**
 * Parses a simple RFC-style CSV with header row:
 * name,role,nationality,basePrice,previousTeam
 */
export function parsePreviousSquadCsv(text: string): CustomPreviousPlayerRow[] {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0);

  if (lines.length < 2) {
    throw new Error('CSV must include a header row and at least one player.');
  }

  const header = lines[0]!.split(',').map(cell => cell.trim().toLowerCase());
  const indexOf = (name: string) => header.indexOf(name);
  const nameIdx = indexOf('name');
  const roleIdx = indexOf('role');
  const natIdx = indexOf('nationality');
  const priceIdx = indexOf('baseprice');
  const teamIdx = indexOf('previousteam');

  if (nameIdx < 0 || roleIdx < 0 || priceIdx < 0 || teamIdx < 0) {
    throw new Error(
      'CSV header must contain: name, role, basePrice, previousTeam (optional: nationality).',
    );
  }

  const players: CustomPreviousPlayerRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i]!.split(',').map(cell => cell.trim());
    const name = cells[nameIdx] ?? '';
    const role = (cells[roleIdx] ?? '').toUpperCase();
    const nationality = natIdx >= 0 ? (cells[natIdx] ?? '') : '';
    const basePrice = cells[priceIdx] ?? '';
    const previousTeam = cells[teamIdx] ?? '';

    if (!name || !role || !previousTeam || !DECIMAL_PATTERN.test(basePrice)) {
      throw new Error(`Invalid CSV row ${i + 1}: check name, role, previousTeam and exact decimal basePrice.`);
    }

    players.push({ name, role, nationality, basePrice, previousTeam });
  }

  return players;
}

@Component({
  selector: 'app-custom-retention-create',
  imports: [RouterLink, FormsModule],
  templateUrl: './custom-retention-create.html',
  styleUrl: '../league-selection/league-selection.css',
})
export class CustomRetentionCreate implements OnInit {
  private readonly api = inject(CustomRetentionApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly name = signal('');
  readonly visibility = signal<'PRIVATE' | 'PUBLIC'>('PRIVATE');
  readonly currency = signal<CustomRetentionCurrency>('INR');
  readonly teamPurse = signal('100000000.00');

  readonly teams = signal<readonly CustomTeamDraftRow[]>([
    { teamCode: 'TMA', teamName: 'Team A', logoUrl: '' },
    { teamCode: 'TMB', teamName: 'Team B', logoUrl: '' },
  ]);

  readonly newTeamCode = signal('');
  readonly newTeamName = signal('');
  readonly newTeamLogo = signal('');

  readonly players = signal<readonly CustomPreviousPlayerRow[]>([]);
  readonly newPlayerName = signal('');
  readonly newPlayerRole = signal('BATTER');
  readonly newPlayerNationality = signal('');
  readonly newPlayerBasePrice = signal('1000000.00');
  readonly newPlayerTeam = signal('TMA');

  readonly csvMessage = signal('');
  readonly error = signal('');
  readonly submitting = signal(false);

  readonly canSubmit = computed(() => {
    const trimmed = this.name().trim();
    return (
      !this.submitting() &&
      trimmed.length >= 3 &&
      trimmed.length <= 40 &&
      DECIMAL_PATTERN.test(this.teamPurse().trim()) &&
      this.teams().length >= 2 &&
      this.players().length >= 1
    );
  });

  ngOnInit(): void {
    const qp = this.route.snapshot.queryParamMap;
    const name = qp.get('name');
    const visibility = qp.get('visibility');
    if (name) {
      this.name.set(name.slice(0, 40));
    }
    if (visibility === 'PRIVATE' || visibility === 'PUBLIC') {
      this.visibility.set(visibility);
    }
  }

  addTeam(): void {
    const code = this.newTeamCode().trim().toUpperCase();
    const name = this.newTeamName().trim();
    const logoUrl = this.newTeamLogo().trim();
    if (!code || !name) {
      this.error.set('Enter both team code and team name.');
      return;
    }
    if (this.teams().some(t => t.teamCode === code)) {
      this.error.set(`Team code ${code} already exists.`);
      return;
    }
    this.error.set('');
    this.teams.update(list => [...list, { teamCode: code, teamName: name, logoUrl }]);
    this.newTeamCode.set('');
    this.newTeamName.set('');
    this.newTeamLogo.set('');
  }

  removeTeam(teamCode: string): void {
    this.teams.update(list => list.filter(t => t.teamCode !== teamCode));
    this.players.update(list => list.filter(p => p.previousTeam !== teamCode));
  }

  addPlayer(): void {
    const name = this.newPlayerName().trim();
    const role = this.newPlayerRole().trim().toUpperCase();
    const nationality = this.newPlayerNationality().trim();
    const basePrice = this.newPlayerBasePrice().trim();
    const previousTeam = this.newPlayerTeam().trim();

    if (!name || !role || !previousTeam) {
      this.error.set('Enter player name, role and previous team.');
      return;
    }
    if (!DECIMAL_PATTERN.test(basePrice)) {
      this.error.set('Base price must be an exact decimal string (e.g. 1000000.00).');
      return;
    }
    this.error.set('');
    this.players.update(list => [
      ...list,
      { name, role, nationality, basePrice, previousTeam },
    ]);
    this.newPlayerName.set('');
  }

  removePlayer(index: number): void {
    this.players.update(list => list.filter((_, i) => i !== index));
  }

  onCsvSelected(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) return;
    this.csvMessage.set('');
    this.error.set('');

    const lower = file.name.trim().toLowerCase();
    if (lower.endsWith('.xlsx')) {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (!(result instanceof ArrayBuffer)) {
          this.error.set('Could not read Excel file.');
          if (input) input.value = '';
          return;
        }
        const bytes = new Uint8Array(result);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
          binary += String.fromCharCode(bytes[i]!);
        }
        const contentBase64 = btoa(binary);
        this.api.importPreviousSquadFile(file.name, contentBase64).subscribe({
          next: res => {
            const imported: CustomPreviousPlayerRow[] = res.players.map(p => ({
              name: p.name,
              role: p.role,
              nationality: p.nationality ?? '',
              basePrice: p.basePrice,
              previousTeam: p.previousTeam,
            }));
            this.players.update(existing => [...existing, ...imported]);
            this.csvMessage.set(`Imported ${imported.length} players from ${res.fileName} (${res.format}).`);
            if (input) input.value = '';
          },
          error: () => {
            this.error.set('Unable to import Excel file. Verify .xlsx format and required columns.');
            if (input) input.value = '';
          },
        });
      };
      reader.onerror = () => {
        this.error.set('Could not read the selected Excel file.');
        if (input) input.value = '';
      };
      reader.readAsArrayBuffer(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parsePreviousSquadCsv(String(reader.result ?? ''));
        this.players.update(existing => [...existing, ...parsed]);
        this.csvMessage.set(`Imported ${parsed.length} players from ${file.name}.`);
      } catch (err) {
        this.error.set(err instanceof Error ? err.message : 'Unable to parse CSV file.');
      } finally {
        if (input) input.value = '';
      }
    };
    reader.onerror = () => {
      this.error.set('Could not read the selected file.');
      if (input) input.value = '';
    };
    reader.readAsText(file);
  }

  createDraft(): void {
    if (!this.canSubmit()) return;

    this.submitting.set(true);
    this.error.set('');

    this.api
      .createDraft({
        name: this.name().trim(),
        visibility: this.visibility(),
        configuration: {
          currency: this.currency(),
          teamPurse: this.teamPurse().trim(),
          teams: this.teams().map(t => ({
            teamCode: t.teamCode,
            teamName: t.teamName,
            ...(t.logoUrl ? { logoUrl: t.logoUrl } : {}),
          })),
          previousPlayers: this.players().map(p => ({
            playerId: null,
            name: p.name,
            role: p.role,
            ...(p.nationality ? { nationality: p.nationality } : {}),
            basePrice: p.basePrice,
            previousTeam: p.previousTeam,
          })),
        },
      })
      .subscribe({
        next: result => {
          this.submitting.set(false);
          void this.router.navigate(['/auctions', result.auctionId, 'custom-retention']);
        },
        error: err => {
          this.submitting.set(false);
          if (err instanceof HttpErrorResponse && (err.status === 401 || err.status === 403)) {
            this.error.set('Sign in with a verified account to create a Fully Customised retention auction.');
            return;
          }
          this.error.set('Unable to create Fully Customised Custom Retention draft. Check your teams, purse and player entries.');
        },
      });
  }
}

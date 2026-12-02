import { Transform } from 'class-transformer';

import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
} from 'class-validator';

export enum AuctionModeInput {
  EXISTING_LEAGUE = 'EXISTING_LEAGUE',
  CUSTOM = 'CUSTOM',
}

export enum AuctionVisibilityInput {
  PRIVATE = 'PRIVATE',
  PUBLIC = 'PUBLIC',
}

export class CreateAuctionDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : value
  )
  @IsString()
  @IsNotEmpty()
  @Matches(/^[\s\S]{3,40}$/, {
    message: 'Auction name must contain 3–40 characters.',
  })
  name!: string;

  @IsEnum(AuctionModeInput)
  mode!: AuctionModeInput;

  @IsEnum(AuctionVisibilityInput)
  visibility: AuctionVisibilityInput = AuctionVisibilityInput.PRIVATE;

  @ValidateIf((o) => o.mode === AuctionModeInput.EXISTING_LEAGUE)
  @IsString()
  @IsNotEmpty()
  leagueId?: string;

  @ValidateIf((o) => o.mode === AuctionModeInput.EXISTING_LEAGUE)
  @IsString()
  @IsNotEmpty()
  season?: string;
}

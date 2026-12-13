import {
  IsString,
  Length,
  Matches,
  ValidateIf,
} from 'class-validator';

export class GoogleAuthenticationDto {
  @IsString()
  @Length(1, 8192)
  @Matches(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$(?![\s\S])/)
  credential!: string;

  @IsString()
  @Length(43, 43)
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  nonce!: string;
}

export class GoogleEnrollmentDto {
  @IsString()
  @Length(43, 43)
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  token!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  fullName?: string;

  @IsString()
  username!: string;
}

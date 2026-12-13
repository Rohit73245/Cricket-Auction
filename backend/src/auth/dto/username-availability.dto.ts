import {
  IsString,
  Length,
  Matches,
} from 'class-validator';

export class UsernameAvailabilityDto {
  @IsString()
  @Length(3, 20)
  @Matches(/^[A-Za-z0-9_.-]{3,20}$/)
  @Matches(/^[^\s]+$/u)
  username!: string;
}

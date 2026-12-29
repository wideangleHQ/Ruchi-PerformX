import { IsString, Matches, MaxLength } from 'class-validator';

import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_POLICY,
  PASSWORD_POLICY_MESSAGE,
} from '../../../common/helpers/password-policy';

/** Body of `PATCH /users/:id/admin-reset-password`. The actor comes from the token. */
export class AdminResetPasswordDto {
  @IsString()
  @Matches(PASSWORD_POLICY, { message: PASSWORD_POLICY_MESSAGE })
  @MaxLength(PASSWORD_MAX_LENGTH)
  newPassword!: string;

  @IsString()
  @MaxLength(PASSWORD_MAX_LENGTH)
  confirmPassword!: string;
}

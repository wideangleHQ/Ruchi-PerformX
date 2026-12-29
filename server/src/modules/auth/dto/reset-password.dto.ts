import { IsJWT, IsNotEmpty, IsString, Matches } from 'class-validator';

import { PASSWORD_POLICY } from '../../../common/helpers/password-policy';

export class ResetPasswordDto {
  @IsNotEmpty()
  @IsJWT()
  resetToken!: string;

  @IsNotEmpty()
  @IsString()
  @Matches(PASSWORD_POLICY)
  newPassword!: string;
}

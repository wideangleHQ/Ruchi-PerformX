/** Lower, upper, digit, symbol, at least eight. The rule of the forgot-password flow. */
export const PASSWORD_POLICY = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;

export const PASSWORD_POLICY_MESSAGE =
  'Password needs at least 8 characters with an upper case letter, a lower case letter, a number and a symbol';

/** bcrypt ignores everything after 72 bytes, so a longer password would be silently cut. */
export const PASSWORD_MAX_LENGTH = 72;

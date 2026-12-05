/**
 * A refusal with a message for the person who asked, such as "That campaign is already gone." Handlers show it as a
 * toast or flash. Real errors (a DbError, say) aren't UserErrors, so they still reach the error page.
 */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}

/**
 * A refusal with a message for the person who asked, such as "That campaign is already gone." The PHP app threw a
 * RuntimeException for these and let PDOExceptions (real errors) through; here those are DbError.
 */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}

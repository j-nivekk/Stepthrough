import type { ExternalAccountsInfo, PasswordSource } from '../types';

/** Tags an account that signs in with another system's password cannot have: administrators must get in while that
 *  system is down, and shared and visitor accounts are many people on one password of Stepthrough's own. */
export const LOCAL_ONLY_TAGS = ['admin', 'shared', 'visitor'];

/** What the other system is called on this page: lower case, as the rest of the page. */
export function externalLabel(external: ExternalAccountsInfo | null | undefined): string {
  return (external?.label ?? 'the other system').toLocaleLowerCase();
}

export function isExternal(user: { password_source?: PasswordSource }): boolean {
  return user.password_source === 'external';
}

/** Why an account with these tags cannot sign in with the other system's password, or null. */
export function externalTagProblem(tags: string[], label: string): string | null {
  const found = LOCAL_ONLY_TAGS.filter((tag) => tags.includes(tag));
  if (!found.length) return null;
  return `an account with a ${label} password cannot be ${found.join(' or ')}: those keep a stepthrough password.`;
}

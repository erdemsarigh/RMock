/**
 * Drops the Domain attribute, so a cookie set by a mock stays on the mock host
 * and never reaches the other sites under the same parent domain.
 */
export function hostOnlyCookie(value: string): string {
  return value.replace(/;\s*domain\s*(=[^;]*)?(?=;|$)/gi, "");
}

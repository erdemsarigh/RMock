// Used by the panel in the browser. Kept free of zod and Liquid so its bundle leaves them out.

export const MAX_RULES = 500;

/** Makes text render as itself, for bodies that come from outside and may contain `{{` or `{%`. */
export function escapeTemplate(text: string): string {
  return text.replace(/\{[{%]/g, (open) => `{{ '${open}' }}`);
}

/** The dashboard speaks English and Turkish. Without a choice it follows the browser. */
export type Language = "en" | "tr";

const KEY = "rmock-language";

function read(): Language {
  let chosen: string | null = null;
  try {
    chosen = localStorage.getItem(KEY);
  } catch { /* storage is blocked */ }
  if (chosen === "en" || chosen === "tr") return chosen;
  return navigator.language.toLowerCase().startsWith("tr") ? "tr" : "en";
}

/** Fixed while the page is open, so texts can be picked once when a module loads. */
export const language: Language = typeof navigator === "undefined" ? "en" : read();

export const t = <T,>(en: T, tr: T): T => (language === "tr" ? tr : en);

export function switchLanguage() {
  try {
    localStorage.setItem(KEY, t("tr", "en"));
  } catch { /* storage is blocked: stays in the browser's language */ }
  location.reload();
}

import { escapeTemplate, type Rule } from "@bee/engine";
import type { BodyState, LogEntry } from "./api.ts";
import { searchOf } from "./har.ts";
import { language, t } from "./i18n.ts";

const FAILURES: Record<number, string> = {
  401: t("401 Unauthorized", "401 Yetkisiz"), 429: t("429 Too many requests", "429 Çok fazla istek"), 500: t("500 Server error", "500 Sunucu hatası"),
  503: t("503 Unavailable", "503 Hizmet yok"), 504: t("504 after 30 seconds", "504, 30 saniye bekleyip"),
};

/** A rule for the same method and path. Answers with what the log shows, or with a failure when `status` is given. */
export function ruleFrom(e: LogEntry, status?: number): Rule {
  const base = {
    id: crypto.randomUUID(), enabled: true, state: [],
    match: { method: e.method as Rule["match"]["method"], path: e.path, query: [], headers: [], body: [] },
  };
  if (status) {
    return {
      ...base, name: `${t("Failure", "Hata senaryosu")}: ${status}`,
      action: {
        type: "mock", status, delayMs: status === 504 ? 30_000 : 0, body: JSON.stringify({ error: `simulated ${status}` }),
        headers: status === 429 ? { "retry-after": "30" } : {},
      },
    };
  }
  const isJson = !e.responseType || /^application\/json\b/i.test(e.responseType);
  return {
    ...base, name: "",
    action: {
      type: "mock", status: e.status, delayMs: 0, body: escapeTemplate(e.responseBody),
      headers: isJson ? {} : { "content-type": e.responseType! },
    },
  };
}

/** Entries recorded before `state` existed were cut at 64,000 characters. */
const isWhole = (text: string, state?: BodyState) => !state && text.length < 64_000;

export function Detail({ entry: e, url, onRule, notice }: {
  entry: LogEntry; url: string; onRule?: (status?: number) => void; notice: string;
}) {
  const canCopy = isWhole(e.body, e.bodyState);
  const canRule = isWhole(e.responseBody, e.responseBodyState);
  const leaves = e.status >= 300 && e.status < 400 && /^(https?:)?\/\//i.test(e.responseHeaders?.location ?? "");
  const search = searchOf(e);
  return (
    <div className="detail">
      <div className="row">
        <button disabled={!canCopy} title={canCopy ? undefined : t("The request body was not recorded in full", "İstek gövdesinin tamamı kaydedilmedi")}
          onClick={() => navigator.clipboard.writeText(toCurl(e, url))}>{t("Copy as cURL", "cURL olarak kopyala")}</button>
        <button disabled={!onRule || !canRule} title={canRule ? undefined : t("The response was not recorded in full", "Yanıtın tamamı kaydedilmedi")} onClick={() => onRule?.()}>{t("Turn into rule", "Kurala çevir")}</button>
        <select aria-label={t("Return an error for this request", "Bu istek için hata döndür")} disabled={!onRule} value="" onChange={(x) => onRule?.(Number(x.target.value))}>
          <option value="" disabled>{t("Return error…", "Hata döndür…")}</option>
          {Object.entries(FAILURES).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
        </select>
      </div>
      {notice && <p className="ok" role="status">{notice}</p>}
      <p className="muted">
        {t("Total", "Toplam")} {e.durationMs} ms
        {e.upstreamMs !== undefined && ` · ${e.outcome.startsWith("tunnel") ? t("local service", "yerel servis") : t("real API", "gerçek API")} ${e.upstreamMs} ms`}
        {!!e.delayMs && ` · ${t("added delay", "eklenen gecikme")} ${e.delayMs} ms`}
      </p>
      {e.changes?.includes("cookies") && <p className="note">{t("Cookies in the response were not passed to the client, for security.", "Yanıttaki çerezler güvenlik için istemciye iletilmedi.")}</p>}
      {e.changes?.includes("html") && <p className="note">{t("The HTML response was sent as plain text, for security.", "HTML yanıt güvenlik için düz metin olarak gönderildi.")}</p>}
      {leaves && <p className="note">{t("A client that follows this redirect leaves RMock, so its next request does not show up here.", "Bu yönlendirmeyi izleyen istemcinin sonraki isteği RMock'tan geçmez ve burada görünmez.")}</p>}
      <h3>{t("Request", "İstek")}</h3>
      {search && <Pairs value={[...new URLSearchParams(search)]} />}
      <Pairs value={Object.entries(e.headers)} />
      <Body text={e.body} state={e.bodyState} size={e.bodySize} />
      <h3>{t("Response", "Yanıt")}</h3>
      {e.responseHeaders && <Pairs value={Object.entries(e.responseHeaders)} />}
      <Body text={e.responseBody} state={e.responseBodyState} size={e.responseSize} />
    </div>
  );
}

function Pairs({ value }: { value: [string, string][] }) {
  return <pre>{value.map(([k, v]) => `${k}: ${v}`).join("\n")}</pre>;
}

function Body({ text, state, size }: { text: string; state?: BodyState; size?: number }) {
  const bytes = size === undefined ? "" : ` (${size.toLocaleString(language)} ${t("bytes", "bayt")})`;
  return (
    <>
      {text && <pre>{pretty(text)}</pre>}
      {state === "binary" && <p className="note">{t("The body is not text, so its content was not recorded", "Gövde metin değil, içeriği kaydedilmedi")}{bytes}.</p>}
      {state === "cut" && <p className="note">{text ? `${t("Only the first 64,000 bytes of the body were recorded", "Gövdenin yalnızca ilk 64.000 baytı kaydedildi")}${bytes}.` : t("The body is over the 1 MB limit, so it was not read.", "Gövde 1 MB sınırını aştığı için okunmadı.")}</p>}
    </>
  );
}

function pretty(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

function toCurl(e: LogEntry, url: string): string {
  const skip = /^(host|content-length|connection|accept-encoding|cf-.*|x-forwarded-.*|x-real-ip)$/;
  return [
    `curl -X ${e.method} ${quote(url + e.path + searchOf(e))}`,
    ...Object.entries(e.headers).filter(([k]) => !skip.test(k)).map(([k, v]) => `-H ${quote(`${k}: ${v}`)}`),
    ...(e.body ? [`--data-raw ${quote(e.body)}`] : []),
  ].join(" \\\n  ");
}

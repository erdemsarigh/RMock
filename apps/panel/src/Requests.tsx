import { useEffect, useRef, useState, type RefObject } from "react";
import { clearRequests, listRequests, type LogEntry, type RequestFilter } from "./api.ts";
import { Detail } from "./Detail.tsx";
import { toHar } from "./har.ts";
import { language, t } from "./i18n.ts";

const LIVE_LIMIT = 200;
const MAX_EXPORT = 1000;

const OUTCOME: Record<string, string> = {
  mock: t("rule", "kural"), proxy: t("forwarded", "iletildi"), tunnel: t("tunnel", "tünel"), unmatched: t("no match", "eşleşmedi"), preflight: "CORS",
  "proxy-error": t("forwarding error", "iletim hatası"), "tunnel-error": t("tunnel error", "tünel hatası"), "template-error": t("template error", "şablon hatası"), "too-large": t("too large", "çok büyük"),
};
const PERIODS: Record<string, [label: string, ms: number]> = {
  "1h": [t("Last hour", "Son 1 saat"), 3_600_000], "24h": [t("Last 24 hours", "Son 24 saat"), 86_400_000], "7d": [t("Last 7 days", "Son 7 gün"), 7 * 86_400_000],
};
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const STATUSES: Record<string, string> = {
  2: "2xx", 3: "3xx", 4: "4xx", 5: "5xx", 401: "401", 404: "404", 429: "429", 500: "500", 502: "502", 503: "503", 504: "504",
};

const EMPTY = { text: "", method: "", status: "", outcome: "", period: "" };
type Form = typeof EMPTY;

function toFilter({ period, ...rest }: Form): RequestFilter {
  return { ...rest, from: period ? String(Date.now() - PERIODS[period]![1]) : "" };
}

/** Puts itself in `listener` to hear about live entries. `connection` goes up each time the live connection opens. */
export function Requests({ name, url, listener, connection, onRule }: {
  name: string; url: string; listener: RefObject<(entry: LogEntry) => void>; connection: number;
  onRule?: (entry: LogEntry, status?: number) => string;
}) {
  const [form, setForm] = useState<Form>(EMPTY);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const filtered = Object.values(form).some(Boolean);
  /** Goes up when the list starts over, so an answer to the old question is dropped. */
  const round = useRef(0);
  const limit = useRef(LIVE_LIMIT);
  const refresh = useRef<ReturnType<typeof setTimeout>>(undefined);
  const now = useRef({ form, filtered });
  now.current = { form, filtered };

  const merge = (incoming: LogEntry[]) => setEntries((old) => {
    const byId = new Map([...old, ...incoming].map((e) => [e.id, e]));
    const all = [...byId.values()].sort((a, b) => b.id - a.id);
    if (all.length > limit.current) setMore(true);
    return all.slice(0, limit.current);
  });

  const load = async (replace: boolean) => {
    const mine = replace ? ++round.current : round.current;
    try {
      const page = await listRequests(name, toFilter(now.current.form));
      if (mine !== round.current) return;
      setError("");
      if (replace) {
        limit.current = LIVE_LIMIT;
        setEntries(page.requests);
        setMore(page.more);
      } else merge(page.requests);
    } catch (e) {
      if (mine === round.current) setError((e as Error).message);
    }
  };

  // Also runs on every (re)connect, so what happened while offline is not missed.
  useEffect(() => {
    if (connection === 0) return;
    const timer = setTimeout(() => void load(true), form.text ? 300 : 0);
    return () => clearTimeout(timer);
  }, [name, form, connection]);

  useEffect(() => {
    listener.current = (entry) => {
      if (!now.current.filtered) return merge([entry]);
      // The server decides what matches; at most one look a second under load.
      refresh.current ??= setTimeout(() => {
        refresh.current = undefined;
        void load(false);
      }, 1000);
    };
  }, [name]);
  useEffect(() => () => clearTimeout(refresh.current), []);

  const loadMore = async () => {
    const mine = round.current;
    try {
      const page = await listRequests(name, { ...toFilter(form), before: String(entries.at(-1)!.id) });
      if (mine !== round.current) return;
      limit.current = Math.max(limit.current, entries.length + page.requests.length + LIVE_LIMIT);
      merge(page.requests);
      setMore(page.more);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const clear = () => clearRequests(name).then(() => {
    round.current++;
    setEntries([]);
    setMore(false);
  }, (e) => setError(e.message));

  const download = async () => {
    const filter = toFilter(form);
    const found: LogEntry[] = [];
    try {
      for (let next = true; next && found.length < MAX_EXPORT;) {
        setStatus(`${t("Requests prepared", "Hazırlanan istek")}: ${found.length}…`);
        const page = await listRequests(name, { ...filter, before: found.length > 0 ? String(found.at(-1)!.id) : "" });
        found.push(...page.requests);
        next = page.more;
        if (!next || found.length >= MAX_EXPORT) {
          setStatus(next ? t(`Downloaded the newest ${found.length} requests. Narrow the filter for older ones.`, `En yeni ${found.length} istek indirildi. Daha eskiler için filtreyi daralt.`) : t(`Requests downloaded: ${found.length}.`, `${found.length} istek indirildi.`));
        }
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(toHar(found, url), null, 2)], { type: "application/json" }));
      link.download = `${name}.har`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    } catch (e) {
      setStatus("");
      setError((e as Error).message);
    }
  };

  const pick = (key: keyof Form, label: string, options: [string, string][]) => (
    <select aria-label={label} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })}>
      <option value="">{label}: {t("all", "tümü")}</option>
      {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
    </select>
  );

  return (
    <section>
      <div className="bar">
        <h2>{t("Requests", "İstekler")}</h2>
        <button disabled={entries.length === 0} onClick={download}>{t("Download HAR", "HAR indir")}</button>
        <button onClick={clear} title={t("Deletes the whole history, whatever the filter shows", "Filtreden bağımsız olarak tüm geçmişi siler")}>{t("Clear all", "Tümünü temizle")}</button>
      </div>
      <div className="row" role="search">
        <input className="grow" type="search" aria-label={t("Search requests", "İsteklerde ara")} placeholder={t("Search path, header or body", "Yol, başlık veya gövdede ara")} maxLength={200}
          value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} />
        {pick("method", t("Method", "Metot"), METHODS.map((m) => [m, m]))}
        {pick("status", t("Status", "Durum"), Object.entries(STATUSES))}
        {pick("outcome", t("Outcome", "Sonuç"), Object.entries(OUTCOME))}
        {pick("period", t("Time", "Zaman"), Object.entries(PERIODS).map(([key, [label]]) => [key, label]))}
        {filtered && <button onClick={() => setForm(EMPTY)}>{t("Clear filter", "Filtreyi kaldır")}</button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {status && <p className="ok" role="status">{status}</p>}
      {entries.length === 0 && (
        <p className="empty">{filtered ? t("No requests match the filter.", "Filtreye uyan istek yok.") : t("No requests yet. Send one to the address above.", "Henüz istek yok. Yukarıdaki adrese bir istek gönder.")}</p>
      )}
      <ul className="log">
        {entries.map((e) => (
          <li key={e.id}>
            <button aria-expanded={e.id === selected} onClick={() => {
              setNotice("");
              setSelected(e.id === selected ? null : e.id);
            }}>
              <b>{e.method}</b>
              <span className="path">{e.path}{e.search}</span>
              <span className="muted">{OUTCOME[e.outcome] ?? e.outcome}</span>
              <span className={e.status >= 400 ? "bad" : "good"}>{e.status}</span>
              <time dateTime={new Date(e.at).toISOString()}>{when(e.at)}</time>
            </button>
            {e.id === selected && (
              <Detail entry={e} url={url} notice={notice} onRule={onRule && ((status) => setNotice(onRule(e, status)))} />
            )}
          </li>
        ))}
      </ul>
      {more && <button onClick={loadMore}>{t("Show older", "Daha eskileri göster")}</button>}
    </section>
  );
}

function when(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(language);
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString(language, { day: "numeric", month: "short" })} ${time}`;
}

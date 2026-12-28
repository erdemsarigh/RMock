import { useEffect, useRef, useState, type RefObject } from "react";
import { clearRequests, listRequests, type LogEntry, type RequestFilter } from "./api.ts";
import { Detail } from "./Detail.tsx";
import { toHar } from "./har.ts";

const LIVE_LIMIT = 200;
const MAX_EXPORT = 1000;

const OUTCOME: Record<string, string> = {
  mock: "kural", proxy: "iletildi", tunnel: "tünel", unmatched: "eşleşmedi", preflight: "CORS",
  "proxy-error": "iletim hatası", "tunnel-error": "tünel hatası", "template-error": "şablon hatası", "too-large": "çok büyük",
};
const PERIODS: Record<string, [label: string, ms: number]> = {
  "1h": ["Son 1 saat", 3_600_000], "24h": ["Son 24 saat", 86_400_000], "7d": ["Son 7 gün", 7 * 86_400_000],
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
        setStatus(`${found.length} istek hazırlandı…`);
        const page = await listRequests(name, { ...filter, before: found.length > 0 ? String(found.at(-1)!.id) : "" });
        found.push(...page.requests);
        next = page.more;
        if (!next || found.length >= MAX_EXPORT) {
          setStatus(next ? `En yeni ${found.length} istek indirildi. Daha eskiler için filtreyi daralt.` : `${found.length} istek indirildi.`);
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
      <option value="">{label}: tümü</option>
      {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
    </select>
  );

  return (
    <section>
      <div className="bar">
        <h2>İstekler</h2>
        <button disabled={entries.length === 0} onClick={download}>HAR indir</button>
        <button onClick={clear} title="Filtreden bağımsız olarak tüm geçmişi siler">Tümünü temizle</button>
      </div>
      <div className="row" role="search">
        <input className="grow" type="search" aria-label="İsteklerde ara" placeholder="Yol, başlık veya gövdede ara" maxLength={200}
          value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} />
        {pick("method", "Metot", METHODS.map((m) => [m, m]))}
        {pick("status", "Durum", Object.entries(STATUSES))}
        {pick("outcome", "Sonuç", Object.entries(OUTCOME))}
        {pick("period", "Zaman", Object.entries(PERIODS).map(([key, [label]]) => [key, label]))}
        {filtered && <button onClick={() => setForm(EMPTY)}>Filtreyi kaldır</button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {status && <p className="ok" role="status">{status}</p>}
      {entries.length === 0 && (
        <p className="empty">{filtered ? "Filtreye uyan istek yok." : "Henüz istek yok. Yukarıdaki adrese bir istek gönder."}</p>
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
      {more && <button onClick={loadMore}>Daha eskileri göster</button>}
    </section>
  );
}

function when(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString("tr");
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString("tr", { day: "numeric", month: "short" })} ${time}`;
}

import type { EndpointConfig, State } from "@bee/engine";
import { useEffect, useState } from "react";
import {
  clearRequests, deleteEndpoint, listRequests, loadConfig, resetState, saveConfig, watch, type LogEntry,
} from "./api.ts";
import { Rules } from "./Rules.tsx";

const MAX_SHOWN = 200;

export function Dashboard({ name, onLeave }: { name: string; onLeave: () => void }) {
  const [url, setUrl] = useState("");
  const [config, setConfig] = useState<EndpointConfig | null>(null);
  const [state, setState] = useState<State>({});
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [live, setLive] = useState(false);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const fail = (e: Error) => setError(e.message);
    loadConfig(name).then((r) => {
      setConfig(r.config);
      setState(r.state);
      setUrl(r.url);
    }, fail);
    const add = (incoming: LogEntry[]) =>
      setEntries((old) => {
        const byId = new Map([...old, ...incoming].map((e) => [e.id, e]));
        return [...byId.values()].sort((a, b) => b.id - a.id).slice(0, MAX_SHOWN);
      });
    return watch(name, (e) => add([e]), (on) => {
      setLive(on);
      // Fetch on every (re)connect, so requests made while offline are not missed.
      if (on) listRequests(name).then((r) => add(r.requests), fail);
    });
  }, [name]);

  const save = async (next: EndpointConfig) => {
    const saved = await saveConfig(name, next);
    setConfig(saved.config);
  };

  const q = filter.toLowerCase();
  const shown = entries.filter((e) => `${e.method} ${e.path} ${e.status} ${e.body}`.toLowerCase().includes(q));
  const current = entries.find((e) => e.id === selected);

  return (
    <div className="dash">
      <header>
        <button onClick={onLeave}>← Endpointler</button>
        <strong>{name}</strong>
        <code>{url}</code>
        <button onClick={() => navigator.clipboard.writeText(url)}>Kopyala</button>
        <span className={live ? "live on" : "live"}>{live ? "Canlı" : "Bağlanıyor"}</span>
        <button className="right" onClick={() => setDeleting(true)}>Sil</button>
      </header>
      {deleting && (
        <div className="confirm" role="alertdialog" aria-label="Endpoint'i sil">
          <p><b>{name}</b> silinsin mi? Kuralları ve istek geçmişi geri getirilemez, adresi 404 döner.</p>
          <button className="danger" onClick={() => deleteEndpoint(name).then(onLeave, (e) => setError(e.message))}>Kalıcı olarak sil</button>
          <button autoFocus onClick={() => setDeleting(false)}>Vazgeç</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="cols">
        <section>
          <div className="bar">
            <h2>İstekler</h2>
            <input aria-label="İsteklerde ara" placeholder="Ara" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <button onClick={() => clearRequests(name).then(() => setEntries([]), (e) => setError(e.message))}>Temizle</button>
          </div>
          {shown.length === 0 && <p className="empty">Henüz istek yok. Yukarıdaki adrese bir istek gönder.</p>}
          <ul className="log">
            {shown.map((e) => (
              <li key={e.id}>
                <button aria-expanded={e.id === selected} onClick={() => setSelected(e.id === selected ? null : e.id)}>
                  <b>{e.method}</b>
                  <span className="path">{e.path}</span>
                  <span className="muted">{OUTCOME[e.outcome] ?? e.outcome}</span>
                  <span className={e.status >= 400 ? "bad" : "good"}>{e.status}</span>
                  <time>{new Date(e.at).toLocaleTimeString("tr")}</time>
                </button>
                {current?.id === e.id && <Detail entry={e} url={url} />}
              </li>
            ))}
          </ul>
        </section>
        <section>
          {config && <Rules config={config} onSave={save} />}
          <div className="bar">
            <h2>Durum</h2>
            <button onClick={() => loadConfig(name).then((r) => setState(r.state))}>Yenile</button>
            <button onClick={() => resetState(name).then(() => setState({}))}>Sıfırla</button>
          </div>
          <pre>{JSON.stringify(state, null, 2)}</pre>
        </section>
      </div>
    </div>
  );
}

const OUTCOME: Record<string, string> = {
  mock: "kural", proxy: "iletildi", unmatched: "eşleşmedi", preflight: "CORS",
  "proxy-error": "iletim hatası", "template-error": "şablon hatası",
};

function Detail({ entry, url }: { entry: LogEntry; url: string }) {
  return (
    <div className="detail">
      <button onClick={() => navigator.clipboard.writeText(toCurl(entry, url))}>cURL olarak kopyala</button>
      <span className="muted"> {entry.durationMs} ms</span>
      {Object.keys(entry.query).length > 0 && <><h3>Sorgu</h3><Pairs value={entry.query} /></>}
      <h3>Başlıklar</h3><Pairs value={entry.headers} />
      {entry.body && <><h3>İstek gövdesi</h3><pre>{pretty(entry.body)}</pre></>}
      {entry.responseBody && <><h3>Yanıt gövdesi</h3><pre>{pretty(entry.responseBody)}</pre></>}
    </div>
  );
}

function Pairs({ value }: { value: Record<string, string> }) {
  return <pre>{Object.entries(value).map(([k, v]) => `${k}: ${v}`).join("\n")}</pre>;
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
  const query = new URLSearchParams(e.query).toString();
  const skip = /^(host|content-length|connection|accept-encoding|cf-.*|x-forwarded-.*|x-real-ip)$/;
  return [
    `curl -X ${e.method} ${quote(url + e.path + (query ? `?${query}` : ""))}`,
    ...Object.entries(e.headers).filter(([k]) => !skip.test(k)).map(([k, v]) => `-H ${quote(`${k}: ${v}`)}`),
    ...(e.body ? [`--data-raw ${quote(e.body)}`] : []),
  ].join(" \\\n  ");
}

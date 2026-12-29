import type { EndpointConfig, State } from "@bee/engine";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  deleteEndpoint, loadConfig, resetState, saveConfig, watch, type LogEntry, type TunnelStatus, type Usage,
} from "./api.ts";
import { ruleFrom } from "./Detail.tsx";
import { Monitor } from "./Monitor.tsx";
import { Requests } from "./Requests.tsx";
import { addRules, Rules, type Draft } from "./Rules.tsx";
import { Tunnel } from "./Tunnel.tsx";

export function Dashboard({ name, onLeave }: { name: string; onLeave: () => void }) {
  const [url, setUrl] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [traffic, setTraffic] = useState<Usage | null>(null);
  const [tunnel, setTunnel] = useState<TunnelStatus | null>(null);
  const [state, setState] = useState<State>({});
  const [published, setPublished] = useState<EndpointConfig | null>(null);
  const onEntry = useRef<(e: LogEntry) => void>(() => {});
  const [connection, setConnection] = useState(0);
  const [live, setLive] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const fail = (e: Error) => setError(e.message);
    loadConfig(name).then((r) => {
      setDraft({ config: r.config, json: null });
      setPublished(r.config);
      setUsage(r.usage);
      setTraffic(r.traffic);
      setState(r.state);
      setUrl(r.url);
      setTunnel(r.tunnel);
    }, fail);
    return watch(name, {
      onEntry: (e, used, bytes) => {
        onEntry.current(e);
        setUsage(used);
        setTraffic(bytes);
      },
      onTunnel: setTunnel,
      onStatus: (on) => {
        setLive(on);
        if (!on) return;
        // Fetch on every (re)connect, so what happened while offline is not missed.
        setConnection((n) => n + 1);
        loadConfig(name).then((r) => setTunnel(r.tunnel), fail);
      },
    });
  }, [name]);

  const toRule = (entry: LogEntry, status?: number) => {
    try {
      const result = addRules(draft!, [ruleFrom(entry, status)], "top");
      setDraft(result.draft);
      return result.message;
    } catch (e) {
      return (e as Error).message;
    }
  };

  /** Publishes the forwarding setting alone and leaves unpublished rule edits in the draft. */
  const saveForwarding = async (next: Pick<EndpointConfig, "fallbackTarget" | "fallbackDelayMs">) => {
    const { config, json } = draft!;
    const text = json === null ? null : JSON.stringify({ ...JSON.parse(json), ...next }, null, 2);
    setPublished((await saveConfig(name, { ...published!, ...next })).config);
    setDraft({ config: { ...config, ...next }, json: text });
  };

  return (
    <div className="dash">
      <header>
        <button onClick={onLeave}>← Endpointler</button>
        <strong>{name}</strong>
        <code>{url}</code>
        <button onClick={() => navigator.clipboard.writeText(url)}>Kopyala</button>
        <span className={live ? "live on" : "live"}>{live ? "Canlı" : "Bağlanıyor"}</span>
        {usage && <Quota usage={usage}>Bugün {usage.count.toLocaleString("tr")} / {usage.limit.toLocaleString("tr")} istek</Quota>}
        {traffic && <Quota usage={traffic}>Tüm endpointlerin: {megabytes(traffic.count)} / {megabytes(traffic.limit)} MB trafik</Quota>}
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
      {published && draft && <Monitor url={url} value={published} tunneled={tunnel?.connected ?? false} onSave={saveForwarding} />}
      <div className="cols">
        <Requests name={name} url={url} listener={onEntry} connection={connection} onRule={draft ? toRule : undefined} />
        <section>
          {draft && <Rules draft={draft} onDraft={setDraft} onSave={async (next) => {
            const { config } = await saveConfig(name, next);
            setPublished(config);
            return config;
          }} />}
          {tunnel && <Tunnel name={name} status={tunnel} onStatus={setTunnel} />}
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

const megabytes = (bytes: number) => (bytes / 1_000_000).toLocaleString("tr", { maximumFractionDigits: 2 });

function Quota({ usage, children }: { usage: Usage; children: ReactNode }) {
  const full = usage.count >= usage.limit;
  const reset = new Date(Date.parse(usage.day) + 86_400_000).toLocaleTimeString("tr", { hour: "2-digit", minute: "2-digit" });
  return (
    <span className={full ? "bad" : "muted"}>
      {children}
      {full && `. Sınır doldu, saat ${reset} olunca sıfırlanır.`}
    </span>
  );
}

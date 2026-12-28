import { useState } from "react";
import { createTunnelToken, disableTunnel, type TunnelStatus } from "./api.ts";

/** Sends requests that no rule matched to a service on the user's own computer. */
export function Tunnel({ name, status, onStatus }: { name: string; status: TunnelStatus; onStatus: (s: TunnelStatus) => void }) {
  const [token, setToken] = useState("");
  const [port, setPort] = useState("3000");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    await work().catch((e: Error) => setError(e.message));
    setBusy(false);
  };
  const create = () => run(async () => {
    setToken((await createTunnelToken(name)).token);
    onStatus({ enabled: true, connected: false });
  });
  const disable = () => run(async () => {
    await disableTunnel(name);
    setToken("");
    onStatus({ enabled: false, connected: false });
  });

  const download = `curl -O ${location.origin}/rmock-tunnel.mjs`;
  const start = `node rmock-tunnel.mjs --port ${port || "3000"} --token ${token || "<token>"}`;
  return (
    <>
      <div className="bar">
        <h2>Yerel tünel</h2>
        {status.enabled && <span className={status.connected ? "live on" : "live"}>{status.connected ? "Bağlı" : "Bağlı değil"}</span>}
        <button disabled={busy} onClick={create}>{status.enabled ? "Token yenile" : "Tüneli aç"}</button>
        {status.enabled && <button disabled={busy} onClick={disable}>Kapat</button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {!status.enabled && <p className="empty">Hiçbir kurala uymayan istekleri kendi bilgisayarındaki servise iletir. Webhook denemek için uygundur.</p>}
      {status.enabled && (
        <div className="adder">
          <label>Yerel port
            <input inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))} />
          </label>
          <Command title="1. Aracı indir (Node.js 22 veya üstü gerekir)" text={download} />
          <Command title="2. Tüneli başlat" text={start} disabled={!token} />
          {token
            ? <p className="muted">Token yalnızca şimdi görünüyor. Bunu bilen biri tüneline gelen istekleri alabilir, paylaşma.</p>
            : <p className="muted">Token yalnızca oluşturulurken gösterilir. Kaybettiysen yenile; eski token çalışmaz olur.</p>}
        </div>
      )}
    </>
  );
}

function Command({ title, text, disabled }: { title: string; text: string; disabled?: boolean }) {
  return (
    <div className="command">
      <div className="bar">
        <h3>{title}</h3>
        <button className="right" disabled={disabled} onClick={() => navigator.clipboard.writeText(text)}>Kopyala</button>
      </div>
      <pre>{text}</pre>
    </div>
  );
}

import { useState } from "react";
import { createTunnelToken, disableTunnel, type TunnelStatus } from "./api.ts";
import { t } from "./i18n.ts";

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
        <h2>{t("Local tunnel", "Yerel tünel")}</h2>
        {status.enabled && <span className={status.connected ? "live on" : "live"}>{status.connected ? t("Connected", "Bağlı") : t("Not connected", "Bağlı değil")}</span>}
        <button disabled={busy} onClick={create}>{status.enabled ? t("Renew token", "Token yenile") : t("Turn on tunnel", "Tüneli aç")}</button>
        {status.enabled && <button disabled={busy} onClick={disable}>{t("Turn off", "Kapat")}</button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {!status.enabled && <p className="empty">{t("Sends requests that match no rule to a service on your own computer. Handy for testing webhooks.", "Hiçbir kurala uymayan istekleri kendi bilgisayarındaki servise iletir. Webhook denemek için uygundur.")}</p>}
      {status.enabled && (
        <div className="adder">
          <label>{t("Local port", "Yerel port")}
            <input inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))} />
          </label>
          <Command title={t("1. Download the tool (needs Node.js 22 or later)", "1. Aracı indir (Node.js 22 veya üstü gerekir)")} text={download} />
          <Command title={t("2. Start the tunnel", "2. Tüneli başlat")} text={start} disabled={!token} />
          {token
            ? <p className="muted">{t("The token is only shown now. Anyone who has it can receive your tunnel's requests, so do not share it.", "Token yalnızca şimdi görünüyor. Bunu bilen biri tüneline gelen istekleri alabilir, paylaşma.")}</p>
            : <p className="muted">{t("The token is only shown when it is created. If you lost it, renew it; the old one stops working.", "Token yalnızca oluşturulurken gösterilir. Kaybettiysen yenile; eski token çalışmaz olur.")}</p>}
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
        <button className="right" disabled={disabled} onClick={() => navigator.clipboard.writeText(text)}>{t("Copy", "Kopyala")}</button>
      </div>
      <pre>{text}</pre>
    </div>
  );
}

import { upstreamUrl, type EndpointConfig } from "@bee/engine";
import { useState } from "react";
import { t } from "./i18n.ts";

type Forwarding = Pick<EndpointConfig, "fallbackTarget" | "fallbackDelayMs">;

/** Puts the endpoint in front of a real API, so its traffic shows up in the request list. */
export function Monitor({ url, value, tunneled, onSave }: { url: string; value: Forwarding; tunneled: boolean; onSave: (f: Forwarding) => Promise<void> }) {
  const active = value.fallbackTarget !== null;
  const [target, setTarget] = useState(value.fallbackTarget ?? "");
  const [delay, setDelay] = useState(String(value.fallbackDelayMs ?? 0));
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (next: Forwarding, done: string) => {
    setBusy(true);
    await onSave(next).then(
      () => setMessage({ text: done, bad: false }),
      (e: Error) => setMessage({ text: e.message, bad: true }),
    );
    setBusy(false);
  };
  const start = () => {
    const checked = upstreamUrl(target.trim(), "/", "", [new URL(url).hostname]);
    if ("error" in checked) {
      return setMessage({ text: t("The address must start with https:// and use a public domain name. It cannot be an RMock address.", "Adres https:// ile başlayan, herkese açık bir alan adı olmalı. RMock adresi olamaz."), bad: true });
    }
    void save({ fallbackTarget: target.trim(), fallbackDelayMs: Number(delay) }, t("Saved. New requests are forwarded to this address.", "Kaydedildi. Yeni istekler bu adrese iletilir."));
  };

  return (
    <form className="monitor" onSubmit={(e) => { e.preventDefault(); start(); }}>
      <div className="bar">
        <h2>{t("Watch a real API", "Gerçek API'yi izle")}</h2>
        <span className={active && !tunneled ? "live on" : "live"}>{!active ? t("Off", "Kapalı") : tunneled ? t("Tunnel goes first", "Tünel önde") : t("Forwarding", "İletiliyor")}</span>
      </div>
      <p className="muted">
        {active
          ? t(
            <>Use <code>{url}</code> in your app instead of the real API. RMock answers requests that match a rule, the rest go to the real API.</>,
            <>Uygulamanda gerçek API'nin yerine <code>{url}</code> adresini kullan. Kurala uyan istekleri RMock yanıtlar, diğerleri gerçek API'ye gider.</>,
          )
          : t("Requests that match no rule are forwarded to the real API. You see each request and response in the list below.", "Kurala uymayan istekler gerçek API'ye iletilir. İstek ve yanıtın tamamını aşağıdaki listede görürsün.")}
      </p>
      {active && tunneled && <p className="note">{t("While the local tunnel is connected, these requests go to your computer instead of the real API.", "Yerel tünel bağlıyken bu istekler gerçek API yerine senin bilgisayarına gider.")}</p>}
      <div className="row end">
        <label className="grow">{t("Real API address", "Gerçek API'nin adresi")}
          <input type="url" required placeholder="https://api.example.com" value={target} onChange={(e) => setTarget(e.target.value)} />
        </label>
        <label>{t("Added delay (ms)", "Eklenen gecikme (ms)")}
          <input type="number" required min={0} max={30000} value={delay} onChange={(e) => setDelay(e.target.value)} />
        </label>
        <button className="primary" disabled={busy}>{active ? t("Save", "Kaydet") : t("Start watching", "İzlemeyi başlat")}</button>
        {active && <button type="button" disabled={busy} onClick={() => save({ fallbackTarget: null, fallbackDelayMs: 0 }, t("Forwarding stopped.", "İletme durduruldu."))}>{t("Stop", "Durdur")}</button>}
      </div>
      {message && <p className={message.bad ? "error" : "ok"} role="status">{message.text}</p>}
    </form>
  );
}

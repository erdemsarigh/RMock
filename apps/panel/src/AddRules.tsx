import type { Rule } from "@bee/engine";
import { useState } from "react";
import { draftRules } from "./api.ts";

type Props = { onAdd: (rules: Rule[], where: "top" | "bottom") => string; onClose: () => void };

/** Imports rules from an API document. The file is read in the browser and never uploaded. */
export function ImportForm({ onAdd, onClose }: Props) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<Result>(null);

  const run = (source: string) => attempt(setResult, async () => {
    const { rulesFromOpenApi } = await import("@bee/openapi");
    return onAdd(rulesFromOpenApi(source), "bottom");
  });
  return (
    <form className="adder" onSubmit={(e) => { e.preventDefault(); void run(text); }}>
      <h3>OpenAPI veya Swagger belgesinden kural oluştur</h3>
      <label>Dosya seç (JSON veya YAML)
        <input type="file" accept=".json,.yaml,.yml" onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) await run(await file.text());
        }} />
      </label>
      <textarea className="code" rows={5} aria-label="Belge içeriği" placeholder="veya içeriği buraya yapıştır"
        value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      <div className="row">
        <button className="primary" disabled={!text.trim()}>İçe aktar</button>
        <button type="button" onClick={onClose}>Kapat</button>
      </div>
      <Outcome value={result} />
    </form>
  );
}

export function DraftForm({ onAdd, onClose }: Props) {
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);

  const run = async () => {
    setBusy(true);
    await attempt(setResult, async () => {
      const { rules, note } = await draftRules(prompt);
      return [rules.length > 0 ? onAdd(rules, "top") : "", note].filter(Boolean).join("\n");
    });
    setBusy(false);
  };
  return (
    <form className="adder" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <h3>İstediğin API'yi anlat, AI taslak hazırlasın</h3>
      <textarea rows={4} maxLength={4000} aria-label="API tarifi" value={prompt} onChange={(e) => setPrompt(e.target.value)}
        placeholder="Örnek: Sipariş listesi ve tek sipariş dönsün. Olmayan sipariş için 404, POST için yeni numarayla 201 versin." />
      <p className="muted">Yazdığın tarif Anthropic'e gönderilir. Taslak, sen yayınlayana kadar çalışmaz.</p>
      <div className="row">
        <button className="primary" disabled={busy || !prompt.trim()}>{busy ? "Hazırlanıyor…" : "Taslak hazırla"}</button>
        <button type="button" onClick={onClose}>Kapat</button>
      </div>
      <Outcome value={result} />
    </form>
  );
}

type Result = { text: string; bad: boolean } | null;

async function attempt(show: (r: Result) => void, work: () => Promise<string>) {
  show(null);
  try {
    show({ text: await work(), bad: false });
  } catch (e) {
    show({ text: (e as Error).message, bad: true });
  }
}

function Outcome({ value }: { value: Result }) {
  return value && <p className={value.bad ? "error" : "ok"} role="status">{value.text}</p>;
}

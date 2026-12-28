import type { Rule } from "@bee/engine";
import { useState } from "react";

/** Imports rules from an API document. The file is read in the browser and never uploaded. */
export function ImportForm({ onAdd, onClose }: { onAdd: (rules: Rule[]) => string; onClose: () => void }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<Result>(null);

  const run = (source: string) => attempt(setResult, async () => {
    const { rulesFromOpenApi } = await import("@bee/openapi");
    return onAdd(rulesFromOpenApi(source));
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

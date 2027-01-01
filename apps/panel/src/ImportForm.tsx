import type { Rule } from "@bee/engine";
import { useState } from "react";
import { t } from "./i18n.ts";

/** Imports rules from an API document. The file is read in the browser and never uploaded. */
export function ImportForm({ onAdd, onClose }: { onAdd: (rules: Rule[]) => string; onClose: () => void }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<Result>(null);

  const run = (source: string) => attempt(setResult, async () => {
    const { rulesFromOpenApi } = await import("@bee/openapi");
    return onAdd(rulesFromOpenApi(source, t));
  });
  return (
    <form className="adder" onSubmit={(e) => { e.preventDefault(); void run(text); }}>
      <h3>{t("Create rules from an OpenAPI or Swagger document", "OpenAPI veya Swagger belgesinden kural oluştur")}</h3>
      <label>{t("Choose a file (JSON or YAML)", "Dosya seç (JSON veya YAML)")}
        <input type="file" accept=".json,.yaml,.yml" onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) await run(await file.text());
        }} />
      </label>
      <textarea className="code" rows={5} aria-label={t("Document content", "Belge içeriği")} placeholder={t("or paste the content here", "veya içeriği buraya yapıştır")}
        value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      <div className="row">
        <button className="primary" disabled={!text.trim()}>{t("Import", "İçe aktar")}</button>
        <button type="button" onClick={onClose}>{t("Close", "Kapat")}</button>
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

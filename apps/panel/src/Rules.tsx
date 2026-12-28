import type { EndpointConfig, Rule } from "@bee/engine";
import { useState } from "react";

const METHODS = ["ANY", "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

const newRule = (): Rule => ({
  id: crypto.randomUUID(),
  name: "",
  enabled: true,
  match: { method: "GET", path: "/hello/:name", query: [], headers: [], body: [] },
  state: [],
  action: { type: "mock", status: 200, headers: {}, body: '{ "message": "Merhaba {{ request.params.name }}" }', delayMs: 0 },
});

export function Rules({ config, onSave }: { config: EndpointConfig; onSave: (c: EndpointConfig) => Promise<void> }) {
  const [draft, setDraft] = useState(config);
  const [json, setJson] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);

  const setRules = (rules: Rule[]) => setDraft({ ...draft, rules });
  const update = (rule: Rule) => setRules(draft.rules.map((r) => (r.id === rule.id ? rule : r)));
  const move = (i: number, by: number) => {
    const rules = [...draft.rules];
    const [rule] = rules.splice(i, 1);
    rules.splice(i + by, 0, rule!);
    setRules(rules);
  };
  const save = async () => {
    try {
      const next = json === null ? draft : (JSON.parse(json) as EndpointConfig);
      await onSave(next);
      setDraft(next);
      setMessage({ text: "Yayınlandı", bad: false });
    } catch (e) {
      setMessage({ text: (e as Error).message, bad: true });
    }
  };
  const toggleJson = () => {
    if (json === null) return setJson(JSON.stringify(draft, null, 2));
    try {
      setDraft(JSON.parse(json));
      setJson(null);
    } catch (e) {
      setMessage({ text: (e as Error).message, bad: true });
    }
  };

  return (
    <>
      <div className="bar">
        <h2>Kurallar</h2>
        {json === null && <button onClick={() => setRules([...draft.rules, newRule()])}>Kural ekle</button>}
        <button onClick={toggleJson}>{json === null ? "JSON olarak düzenle" : "Forma dön"}</button>
        <button className="primary" onClick={save}>Yayınla</button>
      </div>
      {message && <p className={message.bad ? "error" : "ok"} role="status">{message.text}</p>}
      {json !== null ? (
        <textarea className="code" rows={24} value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} />
      ) : (
        <>
          {draft.rules.map((rule, i) => (
            <RuleCard
              key={rule.id} rule={rule} onChange={update}
              onUp={i > 0 ? () => move(i, -1) : undefined}
              onDown={i < draft.rules.length - 1 ? () => move(i, 1) : undefined}
              onDelete={() => setRules(draft.rules.filter((r) => r.id !== rule.id))}
            />
          ))}
          <label>Eşleşmeyen istekleri ilet
            <input
              placeholder="https://api.example.com (boşsa 404 döner)" value={draft.fallbackTarget ?? ""}
              onChange={(e) => setDraft({ ...draft, fallbackTarget: e.target.value || null })}
            />
          </label>
        </>
      )}
    </>
  );
}

function RuleCard({ rule, onChange, onUp, onDown, onDelete }: {
  rule: Rule; onChange: (r: Rule) => void; onUp?: () => void; onDown?: () => void; onDelete: () => void;
}) {
  const { match, action } = rule;
  const extra = match.query.length + match.headers.length + match.body.length + rule.state.length;
  return (
    <fieldset className="rule">
      <div className="row">
        <input type="checkbox" aria-label="Kural açık" checked={rule.enabled} onChange={(e) => onChange({ ...rule, enabled: e.target.checked })} />
        <select aria-label="Metot" value={match.method} onChange={(e) => onChange({ ...rule, match: { ...match, method: e.target.value as Rule["match"]["method"] } })}>
          {METHODS.map((m) => <option key={m}>{m}</option>)}
        </select>
        <input className="grow" aria-label="Yol" value={match.path} onChange={(e) => onChange({ ...rule, match: { ...match, path: e.target.value } })} />
        <button aria-label="Yukarı taşı" disabled={!onUp} onClick={onUp}>↑</button>
        <button aria-label="Aşağı taşı" disabled={!onDown} onClick={onDown}>↓</button>
        <button onClick={onDelete}>Sil</button>
      </div>
      {action.type === "mock" ? (
        <>
          <div className="row">
            <label>Durum kodu
              <input type="number" min={200} max={599} value={action.status} onChange={(e) => onChange({ ...rule, action: { ...action, status: Number(e.target.value) } })} />
            </label>
            <label>Gecikme (ms)
              <input type="number" min={0} max={30000} value={action.delayMs} onChange={(e) => onChange({ ...rule, action: { ...action, delayMs: Number(e.target.value) } })} />
            </label>
          </div>
          <textarea className="code" aria-label="Yanıt gövdesi" rows={5} value={action.body} spellCheck={false}
            onChange={(e) => onChange({ ...rule, action: { ...action, body: e.target.value } })} />
        </>
      ) : (
        <label>Hedef
          <input value={action.target} onChange={(e) => onChange({ ...rule, action: { ...action, target: e.target.value } })} />
        </label>
      )}
      {extra > 0 && <p className="muted">{extra} ek koşul veya durum işlemi var, JSON görünümünde düzenlenir.</p>}
    </fieldset>
  );
}

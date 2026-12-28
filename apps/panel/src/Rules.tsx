import type { Condition, EndpointConfig, Rule, StateOp } from "@bee/engine";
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
      <label className="inline">Yanıt
        <select value={action.type} onChange={(e) => onChange({
          ...rule,
          action: e.target.value === "proxy" ? { type: "proxy", target: "https://" } : newRule().action,
        })}>
          <option value="mock">Hazır yanıt</option>
          <option value="proxy">Gerçek API'ye ilet</option>
        </select>
      </label>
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
      {SOURCES.map(({ field, title, hint }) => (
        <Conditions key={field} title={title} hint={hint} value={match[field]}
          onChange={(v) => onChange({ ...rule, match: { ...match, [field]: v } })} />
      ))}
      <StateOps value={rule.state} onChange={(state) => onChange({ ...rule, state })} />
      <AddMenu rule={rule} onChange={onChange} />
    </fieldset>
  );
}

const SOURCES = [
  { field: "query", title: "Sorgu parametresi", hint: "sayfa" },
  { field: "headers", title: "Başlık", hint: "x-tenant" },
  { field: "body", title: "JSON gövde alanı", hint: "user.id" },
] as const;

const OPS: Record<Condition["op"], string> = { equals: "eşittir", contains: "içerir", exists: "var", absent: "yok" };
const STATE_OPS: Record<StateOp["op"], string> = { inc: "artır", set: "ata", reset: "sıfırla" };

function AddMenu({ rule, onChange }: { rule: Rule; onChange: (r: Rule) => void }) {
  const add = (what: string) => {
    if (what === "state") return onChange({ ...rule, state: [...rule.state, { key: "sayac", op: "inc", value: 1 }] });
    const field = what as (typeof SOURCES)[number]["field"];
    const empty: Condition = { key: "", op: "equals", value: "" };
    onChange({ ...rule, match: { ...rule.match, [field]: [...rule.match[field], empty] } });
  };
  return (
    <select className="add" aria-label="Koşul veya işlem ekle" value="" onChange={(e) => add(e.target.value)}>
      <option value="" disabled>+ Koşul veya işlem ekle</option>
      {SOURCES.map((s) => <option key={s.field} value={s.field}>{s.title} koşulu</option>)}
      <option value="state">Durum işlemi (sayaç, değer)</option>
    </select>
  );
}

function Conditions({ title, hint, value, onChange }: {
  title: string; hint: string; value: Condition[]; onChange: (v: Condition[]) => void;
}) {
  const set = (i: number, patch: Partial<Condition>) => onChange(value.map((c, j) => (i === j ? { ...c, ...patch } : c)));
  return value.map((c, i) => (
    <div className="row" key={i} role="group" aria-label={`${title} koşulu`}>
      <span className="kind">{title}</span>
      <input className="grow" aria-label="Alan" placeholder={hint} value={c.key} onChange={(e) => set(i, { key: e.target.value })} />
      <select aria-label="Karşılaştırma" value={c.op} onChange={(e) => set(i, { op: e.target.value as Condition["op"] })}>
        {Object.entries(OPS).map(([op, label]) => <option key={op} value={op}>{label}</option>)}
      </select>
      {(c.op === "equals" || c.op === "contains") && (
        <input className="grow" aria-label="Değer" value={c.value} onChange={(e) => set(i, { value: e.target.value })} />
      )}
      <button aria-label="Koşulu kaldır" onClick={() => onChange(value.filter((_, j) => j !== i))}>×</button>
    </div>
  ));
}

function StateOps({ value, onChange }: { value: StateOp[]; onChange: (v: StateOp[]) => void }) {
  const set = (i: number, patch: Partial<StateOp>) => onChange(value.map((s, j) => (i === j ? { ...s, ...patch } : s)));
  return value.map((s, i) => (
    <div className="row" key={i} role="group" aria-label="Durum işlemi">
      <span className="kind">Durum</span>
      <input className="grow" aria-label="Ad" value={s.key} onChange={(e) => set(i, { key: e.target.value })} />
      <select aria-label="İşlem" value={s.op} onChange={(e) => {
        const op = e.target.value as StateOp["op"];
        set(i, { op, value: op === "inc" ? 1 : s.value });
      }}>
        {Object.entries(STATE_OPS).map(([op, label]) => <option key={op} value={op}>{label}</option>)}
      </select>
      {s.op === "inc" && (
        <input type="number" aria-label="Miktar" value={s.value} onChange={(e) => set(i, { value: Number(e.target.value) })} />
      )}
      {s.op === "set" && (
        <input className="grow" aria-label="Değer" value={s.value} onChange={(e) => set(i, { value: e.target.value })} />
      )}
      <button aria-label="İşlemi kaldır" onClick={() => onChange(value.filter((_, j) => j !== i))}>×</button>
    </div>
  ));
}

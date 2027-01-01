import { MAX_RULES, type Condition, type EndpointConfig, type Rule, type StateOp } from "@bee/engine";
import { useState } from "react";
import { t } from "./i18n.ts";
import { ImportForm } from "./ImportForm.tsx";

const METHODS = ["ANY", "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

const newRule = (): Rule => ({
  id: crypto.randomUUID(),
  name: "",
  enabled: true,
  match: { method: "GET", path: "/hello/:name", query: [], headers: [], body: [] },
  state: [],
  action: { type: "mock", status: 200, headers: {}, body: `{ "message": "${t("Hello", "Merhaba")} {{ request.params.name }}" }`, delayMs: 0 },
});

/** What the user is editing. `json` is set while they edit the rules as text. */
export type Draft = { config: EndpointConfig; json: string | null };

const toText = (config: EndpointConfig) => JSON.stringify(config, null, 2);

/** Adds rules to the draft. At the bottom an equal method and path could never match, so those are left out. */
export function addRules(draft: Draft, added: Rule[], where: "top" | "bottom"): { draft: Draft; message: string } {
  const config = draft.json === null ? draft.config : (JSON.parse(draft.json) as EndpointConfig);
  const key = (r: Rule) => `${r.match.method} ${r.match.path}`;
  const known = new Set(config.rules.map(key));
  const fresh = where === "bottom" ? added.filter((r) => !known.has(key(r))) : added;
  const kept = fresh.slice(0, Math.max(0, MAX_RULES - config.rules.length));
  const rules = where === "top" ? [...kept, ...config.rules] : [...config.rules, ...kept];
  const next = { ...config, rules };
  const same = added.length - fresh.length, over = fresh.length - kept.length;
  const message = [
    t(`Rules added to the draft: ${kept.length}. Check and publish.`, `${kept.length} kural taslağa eklendi. Kontrol edip yayınla.`),
    same > 0 && t(`Operations skipped because a rule with the same method and path exists: ${same}.`, `${same} işlem atlandı, aynı metot ve yol için kural zaten var.`),
    over > 0 && t(`Rules that did not fit: ${over}. An endpoint holds up to ${MAX_RULES} rules.`, `${over} kural sığmadı, bir endpoint en fazla ${MAX_RULES} kural alır.`),
  ].filter(Boolean).join("\n");
  return { draft: { config: next, json: draft.json === null ? null : toText(next) }, message };
}

export function Rules({ draft, onDraft, onSave }: {
  draft: Draft; onDraft: (d: Draft) => void; onSave: (c: EndpointConfig) => Promise<EndpointConfig>;
}) {
  const { config, json } = draft;
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [importing, setImporting] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const setConfig = (next: EndpointConfig) => onDraft({ config: next, json: null });
  const setRules = (rules: Rule[]) => setConfig({ ...config, rules });
  const update = (rule: Rule) => setRules(config.rules.map((r) => (r.id === rule.id ? rule : r)));
  const move = (i: number, by: number) => {
    const rules = [...config.rules];
    const [rule] = rules.splice(i, 1);
    rules.splice(i + by, 0, rule!);
    setRules(rules);
  };
  const guard = async (work: () => void | Promise<void>) => {
    setMessage(null);
    try {
      await work();
    } catch (e) {
      setMessage({ text: (e as Error).message, bad: true });
    }
  };
  const save = () => guard(async () => {
    const saved = await onSave(json === null ? config : JSON.parse(json));
    onDraft({ config: saved, json: json === null ? null : toText(saved) });
    setImporting(false);
    setMessage({ text: t("Published", "Yayınlandı"), bad: false });
  });
  const toggleJson = () => guard(() => onDraft(json === null ? { config, json: toText(config) } : { config: JSON.parse(json), json: null }));
  const addOne = () => {
    const rule = newRule();
    setRules([...config.rules, rule]);
    setOpen(rule.id);
  };
  const add = (rules: Rule[]) => {
    const result = addRules(draft, rules, "bottom");
    onDraft(result.draft);
    return result.message;
  };

  return (
    <>
      <div className="bar">
        <h2>{t("Rules", "Kurallar")} <span className="muted">{config.rules.length}</span></h2>
        {json === null && <button onClick={addOne}>{t("Add rule", "Kural ekle")}</button>}
        <button aria-pressed={importing} onClick={() => setImporting(!importing)}>{t("Import OpenAPI", "OpenAPI aktar")}</button>
        <button onClick={toggleJson}>{json === null ? t("Edit as JSON", "JSON olarak düzenle") : t("Back to form", "Forma dön")}</button>
        <button className="primary" onClick={save}>{t("Publish", "Yayınla")}</button>
      </div>
      {importing && <ImportForm onAdd={add} onClose={() => setImporting(false)} />}
      {message && <p className={message.bad ? "error" : "ok"} role="status">{message.text}</p>}
      {json !== null ? (
        <textarea className="code" rows={24} value={json} onChange={(e) => onDraft({ config, json: e.target.value })} spellCheck={false} />
      ) : (
        <>
          {config.rules.map((rule, i) => (
            <RuleCard
              key={rule.id} rule={rule} onChange={update}
              open={open === rule.id} onToggle={() => setOpen(open === rule.id ? null : rule.id)}
              onUp={i > 0 ? () => move(i, -1) : undefined}
              onDown={i < config.rules.length - 1 ? () => move(i, 1) : undefined}
              onDelete={() => setRules(config.rules.filter((r) => r.id !== rule.id))}
            />
          ))}
        </>
      )}
    </>
  );
}

function RuleCard({ rule, open, onToggle, onChange, onUp, onDown, onDelete }: {
  rule: Rule; open: boolean; onToggle: () => void; onChange: (r: Rule) => void; onUp?: () => void; onDown?: () => void; onDelete: () => void;
}) {
  const { match, action } = rule;
  return (
    <fieldset className="rule">
      <div className="row">
        <input type="checkbox" aria-label={t("Rule enabled", "Kural açık")} checked={rule.enabled} onChange={(e) => onChange({ ...rule, enabled: e.target.checked })} />
        <select aria-label={t("Method", "Metot")} value={match.method} onChange={(e) => onChange({ ...rule, match: { ...match, method: e.target.value as Rule["match"]["method"] } })}>
          {METHODS.map((m) => <option key={m}>{m}</option>)}
        </select>
        <input className="grow" aria-label={t("Path", "Yol")} value={match.path} onChange={(e) => onChange({ ...rule, match: { ...match, path: e.target.value } })} />
        <span className="muted">{action.type === "mock" ? action.status : t("forwarded", "iletilir")}</span>
        <button aria-expanded={open} onClick={onToggle}>{open ? t("Close", "Kapat") : t("Edit", "Düzenle")}</button>
        <button aria-label={t("Move up", "Yukarı taşı")} disabled={!onUp} onClick={onUp}>↑</button>
        <button aria-label={t("Move down", "Aşağı taşı")} disabled={!onDown} onClick={onDown}>↓</button>
        <button onClick={onDelete}>{t("Delete", "Sil")}</button>
      </div>
      {rule.name && !open && <span className="muted">{rule.name}</span>}
      {open && <RuleForm rule={rule} onChange={onChange} />}
    </fieldset>
  );
}

function RuleForm({ rule, onChange }: { rule: Rule; onChange: (r: Rule) => void }) {
  const { match, action } = rule;
  return (
    <>
      <label>{t("Description", "Açıklama")}
        <input value={rule.name} maxLength={200} onChange={(e) => onChange({ ...rule, name: e.target.value })} />
      </label>
      <label className="inline">{t("Response", "Yanıt")}
        <select value={action.type} onChange={(e) => onChange({
          ...rule,
          action: e.target.value === "proxy" ? { type: "proxy", target: "https://", delayMs: 0 } : newRule().action,
        })}>
          <option value="mock">{t("Mock response", "Hazır yanıt")}</option>
          <option value="proxy">{t("Forward to the real API", "Gerçek API'ye ilet")}</option>
        </select>
      </label>
      {action.type === "mock" ? (
        <>
          <div className="row">
            <label>{t("Status code", "Durum kodu")}
              <input type="number" min={200} max={599} value={action.status} onChange={(e) => onChange({ ...rule, action: { ...action, status: Number(e.target.value) } })} />
            </label>
            <label>{t("Delay (ms)", "Gecikme (ms)")}
              <input type="number" min={0} max={30000} value={action.delayMs} onChange={(e) => onChange({ ...rule, action: { ...action, delayMs: Number(e.target.value) } })} />
            </label>
          </div>
          <textarea className="code" aria-label={t("Response body", "Yanıt gövdesi")} rows={5} value={action.body} spellCheck={false}
            onChange={(e) => onChange({ ...rule, action: { ...action, body: e.target.value } })} />
        </>
      ) : (
        <div className="row">
          <label className="grow">{t("Target", "Hedef")}
            <input value={action.target} onChange={(e) => onChange({ ...rule, action: { ...action, target: e.target.value } })} />
          </label>
          <label>{t("Added delay (ms)", "Eklenen gecikme (ms)")}
            <input type="number" min={0} max={30000} value={action.delayMs ?? 0} onChange={(e) => onChange({ ...rule, action: { ...action, delayMs: Number(e.target.value) } })} />
          </label>
        </div>
      )}
      {SOURCES.map(({ field, title, hint }) => (
        <Conditions key={field} title={title} hint={hint} value={match[field]}
          onChange={(v) => onChange({ ...rule, match: { ...match, [field]: v } })} />
      ))}
      <StateOps value={rule.state} onChange={(state) => onChange({ ...rule, state })} />
      <AddMenu rule={rule} onChange={onChange} />
    </>
  );
}

const SOURCES = [
  { field: "query", title: t("Query parameter", "Sorgu parametresi"), hint: t("page", "sayfa") },
  { field: "headers", title: t("Header", "Başlık"), hint: "x-tenant" },
  { field: "body", title: t("JSON body field", "JSON gövde alanı"), hint: "user.id" },
] as const;

const OPS: Record<Condition["op"], string> = { equals: t("equals", "eşittir"), contains: t("contains", "içerir"), exists: t("exists", "var"), absent: t("is absent", "yok") };
const STATE_OPS: Record<StateOp["op"], string> = { inc: t("increase", "artır"), set: t("set", "ata"), reset: t("reset", "sıfırla") };

function AddMenu({ rule, onChange }: { rule: Rule; onChange: (r: Rule) => void }) {
  const add = (what: string) => {
    if (what === "state") return onChange({ ...rule, state: [...rule.state, { key: t("counter", "sayac"), op: "inc", value: 1 }] });
    const field = what as (typeof SOURCES)[number]["field"];
    const empty: Condition = { key: "", op: "equals", value: "" };
    onChange({ ...rule, match: { ...rule.match, [field]: [...rule.match[field], empty] } });
  };
  return (
    <select className="add" aria-label={t("Add a condition or action", "Koşul veya işlem ekle")} value="" onChange={(e) => add(e.target.value)}>
      <option value="" disabled>{t("+ Add a condition or action", "+ Koşul veya işlem ekle")}</option>
      {SOURCES.map((s) => <option key={s.field} value={s.field}>{s.title} {t("condition", "koşulu")}</option>)}
      <option value="state">{t("State action (counter, value)", "Durum işlemi (sayaç, değer)")}</option>
    </select>
  );
}

function Conditions({ title, hint, value, onChange }: {
  title: string; hint: string; value: Condition[]; onChange: (v: Condition[]) => void;
}) {
  const set = (i: number, patch: Partial<Condition>) => onChange(value.map((c, j) => (i === j ? { ...c, ...patch } : c)));
  return value.map((c, i) => (
    <div className="row" key={i} role="group" aria-label={`${title} ${t("condition", "koşulu")}`}>
      <span className="kind">{title}</span>
      <input className="grow" aria-label={t("Field", "Alan")} placeholder={hint} value={c.key} onChange={(e) => set(i, { key: e.target.value })} />
      <select aria-label={t("Comparison", "Karşılaştırma")} value={c.op} onChange={(e) => set(i, { op: e.target.value as Condition["op"] })}>
        {Object.entries(OPS).map(([op, label]) => <option key={op} value={op}>{label}</option>)}
      </select>
      {(c.op === "equals" || c.op === "contains") && (
        <input className="grow" aria-label={t("Value", "Değer")} value={c.value} onChange={(e) => set(i, { value: e.target.value })} />
      )}
      <button aria-label={t("Remove condition", "Koşulu kaldır")} onClick={() => onChange(value.filter((_, j) => j !== i))}>×</button>
    </div>
  ));
}

function StateOps({ value, onChange }: { value: StateOp[]; onChange: (v: StateOp[]) => void }) {
  const set = (i: number, patch: Partial<StateOp>) => onChange(value.map((s, j) => (i === j ? { ...s, ...patch } : s)));
  return value.map((s, i) => (
    <div className="row" key={i} role="group" aria-label={t("State action", "Durum işlemi")}>
      <span className="kind">{t("State", "Durum")}</span>
      <input className="grow" aria-label={t("Name", "Ad")} value={s.key} onChange={(e) => set(i, { key: e.target.value })} />
      <select aria-label={t("Action", "İşlem")} value={s.op} onChange={(e) => {
        const op = e.target.value as StateOp["op"];
        set(i, { op, value: op === "inc" ? 1 : s.value });
      }}>
        {Object.entries(STATE_OPS).map(([op, label]) => <option key={op} value={op}>{label}</option>)}
      </select>
      {s.op === "inc" && (
        <input type="number" aria-label={t("Amount", "Miktar")} value={s.value} onChange={(e) => set(i, { value: Number(e.target.value) })} />
      )}
      {s.op === "set" && (
        <input className="grow" aria-label={t("Value", "Değer")} value={s.value} onChange={(e) => set(i, { value: e.target.value })} />
      )}
      <button aria-label={t("Remove action", "İşlemi kaldır")} onClick={() => onChange(value.filter((_, j) => j !== i))}>×</button>
    </div>
  ));
}

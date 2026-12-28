import { useState, type FormEvent } from "react";
import { createEndpoint, loadConfig, type Session } from "./api.ts";
import { Dashboard } from "./Dashboard.tsx";

const STORE = "beehive.session";

function stored(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "null");
  } catch {
    return null;
  }
}

export function App() {
  const [session, setSession] = useState(stored);
  const enter = (s: Session | null) => {
    if (s) localStorage.setItem(STORE, JSON.stringify(s));
    else localStorage.removeItem(STORE);
    setSession(s);
  };
  return session
    ? <Dashboard key={session.name} session={session} onLeave={() => enter(null)} />
    : <Welcome onEnter={enter} />;
}

function Welcome({ onEnter }: { onEnter: (s: Session) => void }) {
  const [mode, setMode] = useState<"create" | "open">("create");
  const [name, setName] = useState("");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [created, setCreated] = useState<Session | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      if (mode === "create") setCreated(await createEndpoint(name, secret));
      else {
        const session = { name, key: secret };
        await loadConfig(session);
        onEnter(session);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (created) {
    return (
      <main className="welcome">
        <h1>{created.name} hazır</h1>
        <p>Bu anahtar yalnızca şimdi gösterilir. Endpoint'i başka bir tarayıcıda açmak için sakla.</p>
        <code className="key">{created.key}</code>
        <button className="primary" onClick={() => onEnter(created)}>Panele geç</button>
      </main>
    );
  }
  return (
    <main className="welcome">
      <h1>Beehive</h1>
      <p>Sahte API adresi oluştur, gelen istekleri canlı izle.</p>
      <div className="tabs">
        <button aria-pressed={mode === "create"} onClick={() => setMode("create")}>Yeni endpoint</button>
        <button aria-pressed={mode === "open"} onClick={() => setMode("open")}>Var olanı aç</button>
      </div>
      <form onSubmit={submit}>
        <label>Ad
          <input required value={name} onChange={(e) => setName(e.target.value.toLowerCase())} placeholder="odeme-test" />
        </label>
        <label>{mode === "create" ? "Oluşturma anahtarı" : "Endpoint anahtarı"}
          <input required type="password" value={secret} onChange={(e) => setSecret(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary">{mode === "create" ? "Oluştur" : "Aç"}</button>
      </form>
    </main>
  );
}

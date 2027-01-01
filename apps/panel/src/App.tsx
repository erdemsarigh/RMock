import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  createEndpoint, listEndpoints, loadMe, sendCode, signIn, signOut, startSocial, type Endpoint, type Me, type Provider,
} from "./api.ts";
import { Dashboard } from "./Dashboard.tsx";
import { language, switchLanguage, t } from "./i18n.ts";

/** The open endpoint lives in the address (#/ad), so reload and back work. */
const fromHash = () => /^#\/([a-z0-9-]+)$/.exec(location.hash)?.[1] ?? null;

export function App() {
  const [me, setMe] = useState<Me | null | undefined>();
  const [error, setError] = useState("");
  const [open, setOpen] = useState(fromHash);

  const refresh = () => loadMe().then(setMe, (e) => setError(e.message));
  useEffect(() => {
    refresh();
    const onHash = () => setOpen(fromHash());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  if (error) return <Card title="RMock"><p className="error" role="alert">{error}</p></Card>;
  if (me === undefined) return null;
  if (me === null) return <SignIn onDone={refresh} />;
  const leave = () => signOut().then(() => { location.hash = ""; setMe(null); }, (e) => setError(e.message));
  if (open) return <Dashboard key={open} name={open} onLeave={() => { location.hash = ""; }} />;
  return <Home email={me.email} onLeave={leave} />;
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <main className="welcome"><h1>{title}</h1>{children}</main>;
}

/** Runs a submit handler, holding the button while it works and showing what went wrong. */
function useSubmit(action: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, submit, problem: error && <p className="error" role="alert">{error}</p> };
}

const SOCIAL: [Provider, string][] = [["google", t("Continue with Google", "Google ile devam et")], ["github", t("Continue with GitHub", "GitHub ile devam et")]];

/** Set by the server when a Google or GitHub sign-in did not work out. */
const SOCIAL_PROBLEMS: Record<string, string> = {
  hata: t("Sign-in did not finish. Try again or use an email code.", "Giriş tamamlanamadı. Yeniden dene veya e-posta koduyla gir."),
  dogrulanmamis: t("This account's email address is not verified. Verify it or use an email code.", "Bu hesabın e-posta adresi doğrulanmamış. Adresi doğrula veya e-posta koduyla gir."),
};

function Social() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(() => SOCIAL_PROBLEMS[new URLSearchParams(location.search).get("giris") ?? ""] ?? "");
  useEffect(() => {
    if (location.search) history.replaceState(null, "", location.pathname + location.hash);
    // The browser's back button can bring this page back as it was left.
    const onShow = () => setBusy(false);
    addEventListener("pageshow", onShow);
    return () => removeEventListener("pageshow", onShow);
  }, []);
  const go = async (provider: Provider) => {
    setBusy(true);
    setError("");
    try {
      location.assign((await startSocial(provider)).url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      {SOCIAL.map(([provider, label]) => <button key={provider} disabled={busy} onClick={() => go(provider)}>{label}</button>)}
      <p className="muted or">{t("or with an email code", "veya e-posta koduyla")}</p>
    </>
  );
}

function SignIn({ onDone }: { onDone: () => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, submit, problem } = useSubmit(async () => {
    if (sent) {
      await signIn(email, code);
      await onDone();
    } else {
      await sendCode(email);
      setSent(true);
    }
  });
  return (
    <Card title="RMock">
      <p>{sent
        ? t(<>We sent a code to <b>{email}</b>. If it has not arrived, check your spam folder.</>, <><b>{email}</b> adresine bir kod gönderdik. Gelmediyse istenmeyen klasörüne bak.</>)
        : t("Create a mock API address and watch incoming requests live.", "Sahte API adresi oluştur, gelen istekleri canlı izle.")}</p>
      {!sent && <Social />}
      <form onSubmit={submit}>
        {sent ? (
          <label>{t("Code", "Kod")}
            <input key="code" required autoFocus inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
        ) : (
          <label>{t("Email", "E-posta")}
            <input key="email" required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
        )}
        {problem}
        <button className="primary" disabled={busy}>{sent ? t("Sign in", "Giriş yap") : t("Send code", "Kod gönder")}</button>
        {sent && <button type="button" onClick={() => { setSent(false); setCode(""); }}>{t("Use another email", "Başka e-posta kullan")}</button>}
      </form>
      <LanguageButton />
    </Card>
  );
}

function LanguageButton() {
  return <button type="button" lang={t("tr", "en")} onClick={switchLanguage}>{t("Türkçe", "English")}</button>;
}

function Home({ email, onLeave }: { email: string; onLeave: () => void }) {
  const [endpoints, setEndpoints] = useState<Endpoint[] | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const { busy, submit, problem } = useSubmit(async () => {
    await createEndpoint(name);
    location.hash = `#/${name}`;
  });
  useEffect(() => {
    listEndpoints().then((r) => setEndpoints(r.endpoints), (e) => setError(e.message));
  }, []);
  return (
    <main className="home">
      <header>
        <h1>RMock</h1>
        <span className="muted">{email}</span>
        <LanguageButton />
        <button onClick={onLeave}>{t("Sign out", "Çıkış")}</button>
      </header>
      <form onSubmit={submit}>
        <label>{t("New endpoint name", "Yeni endpoint adı")}
          <input required minLength={3} maxLength={32} placeholder={t("payment-test", "odeme-test")} value={name} onChange={(e) => setName(e.target.value.toLowerCase())} />
        </label>
        <button className="primary" disabled={busy}>{t("Create", "Oluştur")}</button>
      </form>
      {problem}
      {error && <p className="error" role="alert">{error}</p>}
      {endpoints?.length === 0 && <p className="empty">{t("You have no endpoints yet. Name one above to start.", "Henüz endpoint'in yok. Yukarıdan bir ad vererek başla.")}</p>}
      <ul className="list">
        {endpoints?.map((e) => (
          <li key={e.name}>
            <button onClick={() => { location.hash = `#/${e.name}`; }}>
              <b>{e.name}</b>
              <span className="muted">{new Date(e.created_at).toLocaleDateString(language)}</span>
            </button>
          </li>
        ))}
      </ul>
    </main>
  );
}

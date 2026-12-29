/** The demo on the landing page. It runs the product's rule engine in the browser, loaded on first use. */
import type { RequestInfo, Rule } from "@bee/engine";

type Preset = { method: string; path: string; status: number; delay: number; body: string; call: string };

const PRESETS: Record<string, Preset> = {
  path: {
    method: "GET", path: "/orders/:id", status: 200, delay: 0, call: "/orders/42",
    body: `{\n  "id": {{ request.params.id }},\n  "customer": "{{ 'name' | fake }}",\n  "city": "{{ 'city' | fake }}",\n  "total": {{ 'int' | fake: 100, 900 }}\n}`,
  },
  state: {
    method: "GET", path: "/payments/:id", status: 200, delay: 0, call: "/payments/7",
    body: `{\n  "id": {{ request.params.id }},\n  "attempt": {{ state.hits }},\n  "status": "{% if state.hits < 3 %}pending{% else %}completed{% endif %}"\n}`,
  },
  error: {
    method: "POST", path: "/stock/update", status: 503, delay: 1500, call: "/stock/update",
    body: `{\n  "error": "The service is not responding",\n  "requestId": "{{ 'uuid' | fake }}"\n}`,
  },
};

const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
const rule = $<HTMLFormElement>("#rule");
const request = $<HTMLFormElement>("#request");
const send = $<HTMLButtonElement>("#request button");
const status = $<HTMLElement>("#status");
const response = $<HTMLElement>("#response");
const log = $<HTMLOListElement>("#log");
const presets = document.querySelectorAll<HTMLButtonElement>("[data-preset]");

let hits = 0;
/** Goes up when another example is chosen, so a delayed answer to the old one is dropped. */
let round = 0;

function el(tag: string, text: string, className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function field(form: HTMLFormElement, name: string) {
  return form.elements.namedItem(name) as HTMLInputElement;
}

function choose(name: string) {
  const p = PRESETS[name]!;
  round++;
  hits = 0;
  for (const b of presets) b.setAttribute("aria-pressed", String(b.dataset.preset === name));
  field(rule, "method").value = p.method;
  field(rule, "path").value = p.path;
  field(rule, "status").value = String(p.status);
  field(rule, "delay").value = String(p.delay);
  field(rule, "body").value = p.body;
  field(request, "method").value = p.method;
  field(request, "path").value = p.call;
  status.textContent = "The response will appear here.";
  response.hidden = true;
  send.disabled = false;
}

const clamp = (text: string, min: number, max: number) => Math.min(max, Math.max(min, Math.trunc(Number(text)) || min));

async function answer(): Promise<{ code: number; body: string }> {
  const { matchRules, renderTemplate } = await import("@bee/engine");
  const method = field(request, "method").value;
  const url = new URL(field(request, "path").value.replace(/^\/*/, "/"), "https://mock.invalid");
  const req: RequestInfo = { method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: {}, body: "" };
  const code = clamp(field(rule, "status").value, 200, 599);
  const delayMs = clamp(field(rule, "delay").value, 0, 5000);
  const candidate: Rule = {
    id: "demo", name: "", enabled: true, state: [],
    match: { method: field(rule, "method").value as Rule["match"]["method"], path: field(rule, "path").value, query: [], headers: [], body: [] },
    action: { type: "mock", status: code, headers: {}, body: field(rule, "body").value, delayMs },
  };
  const match = matchRules([candidate], req);
  if (!match) return { code: 404, body: '{ "error": "no rule matched this request" }' };
  hits++;
  try {
    const body = await renderTemplate(field(rule, "body").value, req, match.params, { hits });
    await new Promise((done) => setTimeout(done, delayMs));
    return { code, body };
  } catch (e) {
    return { code: 500, body: JSON.stringify({ error: "template failed", message: (e as Error).message }, null, 2) };
  }
}

request.addEventListener("submit", async (event) => {
  event.preventDefault();
  const mine = round;
  const line = `${field(request, "method").value} ${field(request, "path").value}`;
  send.disabled = true;
  status.textContent = "Waiting for the response";
  const started = performance.now();
  try {
    const { code, body } = await answer();
    if (mine !== round) return;
    const tone = code >= 400 ? "bad" : "";
    status.replaceChildren(el("b", String(code), tone), ` ${Math.round(performance.now() - started)} ms`);
    response.textContent = body;
    response.hidden = false;
    log.querySelector(".none")?.remove();
    const item = document.createElement("li");
    item.append(el("b", String(code), tone), el("span", line, "grow"), el("time", new Date().toLocaleTimeString("en-GB")));
    log.prepend(item);
    while (log.children.length > 4) log.lastElementChild!.remove();
  } catch {
    if (mine === round) status.textContent = "The example could not load. Check your connection and send again.";
  } finally {
    if (mine === round) send.disabled = false;
  }
});

rule.addEventListener("submit", (e) => e.preventDefault());
for (const b of presets) b.addEventListener("click", () => choose(b.dataset.preset!));
choose("path");

/** Shows the repository's star count. Without an answer from GitHub, the plain link stays. */
async function showStars() {
  const res = await fetch("https://api.github.com/repos/erdemsarigh/RMock");
  if (!res.ok) return;
  const { stargazers_count: count } = (await res.json()) as { stargazers_count: number };
  const badge = $<HTMLElement>("[data-stars]");
  badge.textContent = new Intl.NumberFormat("en", { notation: "compact" }).format(count);
  badge.hidden = false;
  badge.closest("a")!.setAttribute("aria-label", `RMock on GitHub, ${count} ${count === 1 ? "star" : "stars"}`);
}
showStars().catch(() => {});

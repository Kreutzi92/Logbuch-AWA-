// Schichtwerk: liest ein Foto vom Dienstplan aus.
// Aufruf aus der App (angemeldet, Zwei-Faktor oder Face ID), Body:
//   { image: <base64 ohne Präfix>, media_type: "image/jpeg", name: "Kreutzkamp Björn",
//     codes: [{ code: "B", meaning: "Bagger" }, ...], today: "2026-12-04" }
// Antwort: { found, person, period, days: [{ date, code, color, free, note }], notes }
// Es wird nur die Zeile der angefragten Person zurückgegeben. Nichts wird gespeichert
// außer einem Zähler pro Tag (Kostenbremse).
// Secrets: ANTHROPIC_API_KEY (im Supabase-Dashboard setzen, nie ins Repo).
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
// Dienst-Schlüssel: alte Projekte haben SUPABASE_SERVICE_ROLE_KEY, neue SUPABASE_SECRET_KEYS (JSON)
function secretKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try { const m = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"); return m.default ?? Object.values(m)[0] as string; } catch { return ""; }
}
const SRK = secretKey();
function pubKey(): string {
  const legacy = Deno.env.get("SUPABASE_ANON_KEY");
  if (legacy) return legacy;
  try { const m = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}"); return m.default ?? Object.values(m)[0] as string; } catch { return ""; }
}
const LIMIT = Number(Deno.env.get("ROSTER_DAILY_LIMIT") ?? "15");
const admin = createClient(URL_, SRK, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["found", "person", "period", "days", "notes"],
  properties: {
    found: { type: "boolean", description: "Ob die gesuchte Person im Plan steht" },
    person: { type: "string", description: "Name genau so, wie er im Plan steht" },
    period: { type: "string", description: "Zeitraum des Plans, z. B. 'KW 50 2026' oder 'Dezember 2026'" },
    days: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["date", "code", "color", "free", "note"],
        properties: {
          date: { type: "string", description: "Datum als YYYY-MM-DD" },
          code: { type: "string", description: "Eintrag in der Zelle, genau wie geschrieben, leer wenn nichts drinsteht" },
          color: { type: "string", enum: ["keine", "grün", "blau", "hellblau", "rot", "gelb", "orange", "grau", "andere"], description: "Hintergrundfarbe der Zelle; das kräftige Türkis/Cyan ist \"hellblau\", das gedeckte Graublau ist \"blau\"" },
          free: { type: "boolean", description: "true nur, wenn die Zelle grün hinterlegt ist" },
          note: { type: "string", description: "Unsicherheit oder Besonderheit, sonst leer" },
        },
      },
    },
    notes: { type: "string", description: "Kurzer Hinweis, falls etwas unleserlich oder unklar war, sonst leer" },
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  // Anmeldung prüfen: gültiges Token mit Zwei-Faktor
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "");
  const { data: u, error: ue } = await admin.auth.getUser(jwt);
  if (ue || !u?.user) return json({ error: "Nicht angemeldet" }, 401);
  // Zwei-Faktor oder bestätigter Passkey (Face ID) – dieselbe Regel wie in der Datenbank
  const asUser = createClient(URL_, pubKey(), {
    auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
  const { data: ok } = await asUser.rpc("session_ok");
  if (ok !== true) return json({ error: "Zwei-Faktor fehlt" }, 403);

  let body: { image?: string; media_type?: string; name?: string; codes?: { code: string; meaning: string }[]; today?: string };
  try { body = await req.json(); } catch { return json({ error: "Ungültige Anfrage" }, 400); }
  const img = String(body.image ?? ""), mt = String(body.media_type ?? "image/jpeg");
  const name = String(body.name ?? "").trim().slice(0, 80);
  if (!img || img.length > 7_000_000) return json({ error: "Bild fehlt oder ist zu groß" }, 400);
  if (!["image/jpeg", "image/png", "image/webp"].includes(mt)) return json({ error: "Bildformat" }, 400);
  if (!name) return json({ error: "Name fehlt" }, 400);

  if (!Deno.env.get("ANTHROPIC_API_KEY")) {
    return json({ error: "Die Foto-Auswertung ist noch nicht freigeschaltet: Im Supabase-Projekt fehlt der Claude-API-Schlüssel (ANTHROPIC_API_KEY)." }, 503);
  }
  const client = new Anthropic(); // liest ANTHROPIC_API_KEY

  // Kostenbremse: höchstens LIMIT Fotos pro Person und Tag
  const day = new Date().toISOString().slice(0, 10);
  const { data: cnt } = await admin.from("roster_usage").select("n").eq("user_id", u.user.id).eq("day", day).maybeSingle();
  if ((cnt?.n ?? 0) >= LIMIT) return json({ error: `Heute schon ${LIMIT} Fotos ausgewertet – morgen wieder.` }, 429);
  await admin.from("roster_usage").upsert({ user_id: u.user.id, day, n: (cnt?.n ?? 0) + 1 });

  const codes = (body.codes ?? []).slice(0, 40).map((c) => `- ${String(c.code).slice(0, 10)}: ${String(c.meaning).slice(0, 60)}`).join("\n");
  const today = /^\d{4}-\d{2}-\d{2}$/.test(body.today ?? "") ? body.today : day;

  const prompt = `Das Foto zeigt einen Dienstplan (Tabelle: Zeilen = Mitarbeiter, Spalten = Tage).
Gesuchte Person: "${name}" (im Plan steht meist Nachname und Initial, z. B. "Kreutzkamp B.").
Heute ist ${today}. Wenn im Plan kein Jahr steht, nimm das Jahr, das zu heute am besten passt.

Aufgabe:
1. Lies aus der Kopfzeile, welches Datum jede Spalte hat.
2. Finde die Zeile der gesuchten Person.
3. Gib für jede Spalte dieser Zeile das Datum, den Eintrag (genau wie geschrieben) und die Hintergrundfarbe der Zelle zurück.
   Grün hinterlegt = frei (free = true). Die Sonntagsspalte ist bei allen orange – gib sie trotzdem mit an.
   Die Kopfzeile mit KW und Datum kann doppelt vorkommen; nimm die Daten einfach einmal.

Bekannte Kürzel:
${codes || "- B: Bagger"}

Wichtig: Gib ausschließlich Daten zur gesuchten Person zurück, keine Namen oder Einträge anderer Mitarbeiter.
Wenn du die Person nicht findest, setze found = false und days = [].
Wenn ein Eintrag schwer lesbar ist, gib deine beste Lesart an und schreib das in note.`;

  try {
    const res = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mt as "image/jpeg", data: img } },
          { type: "text", text: prompt },
        ],
      }],
    // deno-lint-ignore no-explicit-any
    } as any);
    if (res.stop_reason === "refusal") return json({ error: "Das Foto konnte nicht ausgewertet werden." }, 422);
    if (res.stop_reason === "max_tokens") return json({ error: "Antwort zu lang – bitte nur eine Woche oder einen Monat fotografieren." }, 422);
    const text = res.content.filter((b: { type: string }) => b.type === "text").map((b: { text?: string }) => b.text ?? "").join("");
    const out = JSON.parse(text);
    return json(out);
  } catch (e) {
    console.error("dienstplan:", e instanceof Error ? e.message : e);
    if (e instanceof Anthropic.RateLimitError) return json({ error: "Gerade zu viele Anfragen – bitte gleich nochmal." }, 429);
    if (e instanceof Anthropic.AuthenticationError) return json({ error: "Der Claude-API-Schlüssel ist ungültig – bitte im Supabase-Projekt prüfen." }, 503);
    if (e instanceof Anthropic.PermissionDeniedError) return json({ error: "Der Claude-API-Schlüssel darf dieses Modell nicht nutzen (Guthaben/Freigabe prüfen)." }, 503);
    if (e instanceof Anthropic.APIError) return json({ error: "Auswertung fehlgeschlagen (" + e.status + ")." }, 502);
    if (e instanceof SyntaxError) return json({ error: "Antwort war unvollständig – bitte nochmal versuchen." }, 502);
    return json({ error: "Auswertung fehlgeschlagen." }, 500);
  }
});

const API = "https://graph.facebook.com/v27.0";

/** Responde na DM. Uma resposta perdida não pode derrubar a leitura do post. */
export async function responder(env, texto) {
  const r = await fetch(`${API}/${env.IG_ACCOUNT_ID}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.IG_TOKEN}` },
    body: JSON.stringify({ recipient: { id: env.IG_OWNER_ID }, message: { text: texto } }),
  });
  if (!r.ok) {
    const erro = await r.json().catch(() => ({}));
    console.error("DM não enviada", r.status, erro?.error?.code, String(erro?.error?.message ?? "").slice(0, 200));
  }
  return r.ok;
}

// Recebe os posts compartilhados na DM do bot e os entrega ao Claude por um conector privado.
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { conector } from "./conector.mjs";
import { assinaturaValida, lerAnexos, linkDePost, mensagensDoDono, semAssinaturas } from "./mensagens.mjs";
import { responder } from "./meta.mjs";
export { LerPost } from "./ler-post.mjs";

const VOLTA_PARA = ["claude.ai", "claude.com"];
const JANELA_DA_NOTA = 15 * 60_000;
const ALFABETO = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const html = (corpo, status = 200) => new Response(
  `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Leitor de Posts</title>` +
  `<style>body{font:17px/1.5 system-ui;max-width:26rem;margin:12vh auto;padding:0 1.25rem;color:#1c1c1c;background:#fff}code{display:block;font-size:2rem;letter-spacing:.15em;margin:1rem 0;user-select:all}@media(prefers-color-scheme:dark){body{color:#eee;background:#161616}}</style>${corpo}</html>`,
  { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" } });

function codigoNovo() {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return "LP-" + Array.from(b, (x) => ALFABETO[x % ALFABETO.length]).join("");
}

async function receberAviso(request, env, ctx) {
  const corpo = await request.arrayBuffer();
  if (corpo.byteLength > 1_000_000) return new Response(null, { status: 413 });
  if (!(await assinaturaValida(corpo, request.headers.get("X-Hub-Signature-256"), env.META_APP_SECRET))) return new Response(null, { status: 403 });
  let evento;
  try { evento = JSON.parse(new TextDecoder().decode(corpo)); } catch { return new Response(null, { status: 400 }); }
  for (const m of mensagensDoDono(evento, env.IG_OWNER_ID)) await receber(m, env, ctx);
  return new Response("ok");
}

async function receber(m, env, ctx) {
  const codigo = /^LP-[A-Z0-9]{8}$/.exec(m.texto.toUpperCase())?.[0];
  if (codigo) {
    const estado = await env.OAUTH_KV.get(`codigo:${codigo}`);
    if (estado) {
      await env.DB.prepare("INSERT OR REPLACE INTO liberados (estado, quando) VALUES (?, ?)").bind(estado, Date.now()).run();
      await env.OAUTH_KV.delete(`codigo:${codigo}`);
    }
    ctx.waitUntil(responder(env, estado ? "Conector do Claude liberado. Volte para a tela dele." : "Esse código já venceu. Abra a conexão de novo no Claude."));
    return;
  }

  const { midias, link: linkDoAnexo, legenda } = lerAnexos(m.anexos);
  const link = linkDoAnexo ?? linkDePost(m.texto) ?? "";
  if (midias.length || link) {
    const nota = m.texto.replace(/https:\/\/\S+/g, "").trim();
    const bruto = semAssinaturas(m.anexos);
    const r = await env.DB.prepare("INSERT OR IGNORE INTO posts (mid, recebido, link, legenda, nota, bruto) VALUES (?,?,?,?,?,?) RETURNING id")
      .bind(m.mid, m.quando, link, legenda, nota, bruto).first();
    // Sem linha nova, é uma entrega repetida da Meta.
    if (r) await env.LER_POST.create({ id: `post-${r.id}`, params: { id: r.id, midias, link, bruto } });
    return;
  }
  if (m.anexos.length) {
    console.warn("anexo sem mídia legível", semAssinaturas(m.anexos));
    ctx.waitUntil(responder(env, "Não consegui abrir isso. Compartilhe um reel, foto ou carrossel de um perfil público."));
    return;
  }
  if (!m.texto) return;
  const r = await env.DB.prepare(
    "UPDATE posts SET nota=trim(nota||' '||?1) WHERE id=(SELECT id FROM posts WHERE recebido>?2 ORDER BY recebido DESC LIMIT 1)")
    .bind(m.texto.slice(0, 1000), m.quando - JANELA_DA_NOTA).run();
  ctx.waitUntil(responder(env, r.meta.changes ? "Anotei junto do último post." : "Compartilhe um post comigo e depois peça ao Claude para olhar."));
}

const site = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/instagram") {
      if (request.method === "POST") return receberAviso(request, env, ctx);
      const ok = env.META_VERIFY_TOKEN && url.searchParams.get("hub.verify_token") === env.META_VERIFY_TOKEN;
      return ok ? new Response(url.searchParams.get("hub.challenge") ?? "") : new Response(null, { status: 404 });
    }

    // Login do conector: só entra quem manda o código pela conta do dono no Instagram.
    if (url.pathname === "/authorize") {
      const pedido = await env.OAUTH_PROVIDER.parseAuthRequest(request);
      const volta = new URL(pedido.redirectUri);
      if (volta.protocol !== "https:" || !VOLTA_PARA.includes(volta.hostname)) return html("<h1>Cliente não autorizado</h1>", 403);
      const estado = crypto.randomUUID(), codigo = codigoNovo();
      await env.OAUTH_KV.put(`estado:${estado}`, JSON.stringify(pedido), { expirationTtl: 900 });
      await env.OAUTH_KV.put(`codigo:${codigo}`, estado, { expirationTtl: 900 });
      return html(`<h1>Conectar ao Claude</h1><p>Do seu Instagram, mande este código na DM de <b>@renanrmsantos14</b>:</p><code>${codigo}</code>` +
        `<p id="s">Esperando sua mensagem. O código vale por 15 minutos.</p><p>Só mande se foi você que abriu esta tela.</p>` +
        `<script>const v=async()=>{try{const r=await fetch("/liberado?estado=${estado}",{method:"POST"});if(r.status===200){location.href=(await r.json()).ir;return}if(r.status===410){document.getElementById("s").textContent="O código venceu. Feche e conecte de novo.";return}}catch{}setTimeout(v,3000)};v()</script>`);
    }
    if (url.pathname === "/liberado" && request.method === "POST") {
      const estado = url.searchParams.get("estado") ?? "";
      const pedido = await env.OAUTH_KV.get(`estado:${estado}`, "json");
      if (!pedido) return new Response(null, { status: 410 });
      const ok = await env.DB.prepare("DELETE FROM liberados WHERE estado=? AND quando>? RETURNING estado").bind(estado, Date.now() - 900_000).first();
      if (!ok) return new Response(null, { status: 202 });
      await env.OAUTH_KV.delete(`estado:${estado}`);
      const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
        request: pedido, userId: "dono", metadata: {}, scope: pedido.scope, props: { dono: true } });
      return Response.json({ ir: redirectTo });
    }
    return url.pathname === "/" ? new Response("Leitor de Posts") : new Response(null, { status: 404 });
  },
};

let provedor;
export default {
  fetch(request, env, ctx) {
    provedor ??= new OAuthProvider({
      apiRoute: "/mcp", apiHandler: conector, defaultHandler: site,
      authorizeEndpoint: "/authorize", tokenEndpoint: "/token", clientRegistrationEndpoint: "/register",
      resourceMetadata: { resource: `${new URL(request.url).origin}/mcp` },
    });
    return provedor.fetch(request, env, ctx);
  },
};

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import * as m from "../src/mensagens.mjs";

const DONO = "42";
const aviso = (message, sender = DONO) => ({ object: "instagram", entry: [{ messaging: [{ sender: { id: sender }, timestamp: 1, message }] }] });
const cdn = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1&signature=segredo";

test("só aceita corpo assinado com o segredo do app", async () => {
  const corpo = new TextEncoder().encode("{}");
  const certo = "sha256=" + createHmac("sha256", "s").update("{}").digest("hex");
  assert.equal(await m.assinaturaValida(corpo, certo, "s"), true);
  assert.equal(await m.assinaturaValida(corpo, certo, "outro"), false);
  assert.equal(await m.assinaturaValida(corpo, null, "s"), false);
  assert.equal(await m.assinaturaValida(corpo, certo, ""), false);
});

test("ignora estranhos, ecos do bot e mensagens apagadas", () => {
  assert.equal(m.mensagensDoDono(aviso({ mid: "a", text: "oi" }), DONO).length, 1);
  assert.equal(m.mensagensDoDono(aviso({ mid: "a", text: "oi" }, "7"), DONO).length, 0);
  assert.equal(m.mensagensDoDono(aviso({ mid: "a", is_echo: true }), DONO).length, 0);
  assert.equal(m.mensagensDoDono(aviso({ mid: "a", is_deleted: true }), DONO).length, 0);
  assert.equal(m.mensagensDoDono(aviso({ mid: "a" }), "").length, 0);
  assert.equal(m.mensagensDoDono(null, DONO).length, 0);
});

test("tira mídia e legenda do reel compartilhado, só de endereços da Meta", () => {
  const r = m.lerAnexos([{ type: "ig_reel", payload: { reel_video_id: "1", title: "legenda https://mal.com/x.mp4", url: cdn } }]);
  assert.deepEqual(r, { midias: [cdn], link: null, legenda: "legenda https://mal.com/x.mp4" });
  assert.deepEqual(m.lerAnexos([{ payload: { url: "https://lookaside.fbsbx.com.mal.com/a" } }]).midias, []);
  assert.deepEqual(m.lerAnexos([{ payload: { url: "http://lookaside.fbsbx.com/a" } }]).midias, []);
});

test("não guarda as assinaturas dos links", () => {
  assert.ok(!m.semAssinaturas([{ payload: { url: cdn } }]).includes("segredo"));
});

test("reconhece links de post", () => {
  assert.equal(m.linkDePost("olha https://www.instagram.com/reels/DhfHmvtCqUq/?igsh=x"), "https://www.instagram.com/reel/DhfHmvtCqUq/");
  assert.equal(m.linkDePost("https://instagram.com/fulano/p/Dhe43PBGBG1/"), "https://www.instagram.com/p/Dhe43PBGBG1/");
  assert.equal(m.linkDePost("https://instagram.com.mal.com/p/Dhe43PBGBG1/"), null);
});

test("lê a duração do MP4", () => {
  const b = Buffer.alloc(60);
  b.write("mvhd", 8, "latin1");
  b.writeUInt32BE(1000, 24);
  b.writeUInt32BE(47500, 28);
  assert.equal(m.duracaoDoMp4(b), 47.5);
  assert.equal(m.duracaoDoMp4(Buffer.alloc(60)), null);
});

test("espalha os quadros dentro do vídeo", () => {
  assert.equal(m.instantes(5).length, 4);
  assert.equal(m.instantes(600).length, 24);
  assert.ok(m.instantes(47).every((t) => t > 0 && t < 47));
});

test("acha mídia, legenda e autor na página do post", () => {
  const video = "https://scontent.cdninstagram.com/v.mp4?a=1&b=2", foto = "https://scontent.cdninstagram.com/f.jpg";
  const pagina = (post) => `<script>var a = 1</script><script type="application/json">${JSON.stringify({ require: [[{ xig_polaris_media: { if_not_gated_logged_out: post, comments_connection: { edges: [["errado", "beltrano", 3], ["", "x", 0], ["corrigi", "fulano", 0]].map(([text, username, n]) => ({ node: { text, user: { username }, comment_like_count: n } })) } } }]] })}</script><script>fim</script>`;
  const comum = { caption: { text: "day 151" }, user: { username: "fulano" }, taken_at: 2, like_count: 7, comment_count: 2 };
  assert.deepEqual(m.lerPaginaDoPost(pagina({ ...comum, video_versions: [{ url: video }], image_versions2: { candidates: [{ url: foto }] } })),
    { midias: [video], legenda: "day 151", autor: "fulano", pagina: { publicado: 2000, curtidas: 7, totalDeComentarios: 2, comentarios: [{ texto: "errado", curtidas: 3, doAutor: false }, { texto: "corrigi", curtidas: 0, doAutor: true }] } });
  assert.deepEqual(m.lerPaginaDoPost(pagina({ ...comum, carousel_media: [{ image_versions2: { candidates: [{ url: foto }] } }, { video_versions: [{ url: video }] }] })).midias, [foto, video]);
  assert.deepEqual(m.lerPaginaDoPost(pagina(null)).midias, []);
  assert.deepEqual(m.lerPaginaDoPost("<html>login</html>").midias, []);
});

test("marca o tempo da fala e a encontra pelo momento", () => {
  const fala = m.falaComTempos({ text: "a b", segments: [{ start: 1.2, text: " a " }, { start: 9, text: "b" }] }, 60);
  assert.equal(fala, "[1:01] a\n[1:09] b");
  assert.equal(m.falaComTempos({ text: "solto" }, 0), "[0:00] solto");
  assert.equal(m.falaComTempos({ text: "" }, 0), "");
  assert.equal(m.falaNoMomento(fala, 65), "a");
  assert.equal(m.falaNoMomento(fala, 200), "b");
  assert.equal(m.falaNoMomento(fala, 3), "");
});

test("cada leva cobre o vídeo inteiro, sem repetir nem pular imagem", () => {
  assert.deepEqual(m.emLevas(24, 6).slice(0, 6), [0, 4, 8, 12, 16, 20]);
  for (const n of [1, 4, 7, 20, 24]) {
    const o = m.emLevas(n, 6);
    assert.deepEqual([...o].sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i));
  }
  assert.deepEqual(m.emLevas(0, 6), []);
});

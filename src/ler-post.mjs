// Lê um post em etapas que se repetem sozinhas se falharem: quadros, fala e resposta na DM.
import { WorkflowEntrypoint } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { duracaoDoMp4, ehMidia, instantes, lerPaginaDoPost } from "./mensagens.mjs";
import { responder } from "./meta.mjs";

const MAX_BYTES = 100_000_000, MAX_SEGUNDOS = 600, TRECHO = 60;
const GUARDAR_QUADROS = 180 * 24 * 3600;
const TENTAR = { retries: { limit: 2, delay: "5 seconds", backoff: "exponential" }, timeout: "3 minutes" };

// O Instagram às vezes recusa pedidos vindos da nuvem (429 ou tela de login): espera cada vez mais, por até 15 minutos.
const INSISTIR = { retries: { limit: 6, delay: "15 seconds", backoff: "exponential" }, timeout: "1 minute" };

async function abrir(link) {
  if (!ehMidia(link)) throw new NonRetryableError("endereço fora da Meta");
  const r = await fetch(link);
  // O redirecionamento também precisa terminar na Meta.
  if (r.url && !ehMidia(r.url)) throw new NonRetryableError("a Meta redirecionou para outro site");
  if (!r.ok) throw new Error(`a Meta respondeu ${r.status}`);
  if (Number(r.headers.get("content-length") ?? 0) > MAX_BYTES) throw new NonRetryableError("arquivo grande demais (limite de 100 MB)");
  return r;
}

async function conhecer(link) {
  const r = await abrir(link);
  const tipo = (r.headers.get("content-type") ?? "").split(";")[0];
  if (tipo.startsWith("image/")) {
    await r.body.cancel();
    return { link, video: false };
  }
  if (!tipo.startsWith("video/") && tipo !== "application/octet-stream") {
    await r.body.cancel();
    throw new NonRetryableError(`a Meta mandou ${tipo || "um arquivo sem tipo"} em vez de foto ou vídeo`);
  }
  // O cabeçalho com a duração costuma vir no começo.
  const leitor = r.body.getReader(), partes = [];
  let lidos = 0, duracao = null;
  while (lidos < 1_000_000 && duracao === null) {
    const { done, value } = await leitor.read();
    if (done) break;
    partes.push(value);
    lidos += value.length;
    duracao = duracaoDoMp4(Buffer.concat(partes));
  }
  await leitor.cancel();
  return { link, video: true, duracao };
}

export class LerPost extends WorkflowEntrypoint {
  async run(evento, passo) {
    const { id, midias, link } = evento.payload;
    try {
      const fontes = midias.length ? { midias } : await passo.do("procurar no Instagram", INSISTIR, () => this.procurar(id, link));

      const itens = [];
      for (const [i, m] of fontes.midias.slice(0, 20).entries())
        itens.push(await passo.do(`conhecer ${i}`, TENTAR, () => conhecer(m)));

      const video = itens.find((x) => x.video);
      const duracao = video ? video.duracao ?? TRECHO : null;
      if (duracao > MAX_SEGUNDOS) throw new Error("vídeo longo demais (limite de 10 minutos)");

      // Um item: vários quadros do vídeo. Carrossel: um quadro por item.
      const pedidos = itens.length === 1 && video
        ? instantes(duracao).map((t) => ({ ...video, t }))
        : itens.map((x) => ({ ...x, t: 0 }));
      const feitos = [];
      for (let i = 0; i < pedidos.length; i += 4)
        feitos.push(...await Promise.all(pedidos.slice(i, i + 4).map((p, j) =>
          passo.do(`quadro ${i + j}`, TENTAR, () => this.quadro(id, i + j, p)).catch(() => null))));
      const quadros = feitos.filter((n) => n !== null);
      if (!quadros.length) throw new Error("não consegui tirar nenhuma imagem do post");

      let transcricao = "", som = "Post sem vídeo.";
      if (video) {
        const falas = [];
        let falhas = 0;
        for (let t = 0; t < duracao; t += TRECHO) {
          const fala = await passo.do(`fala ${t}s`, TENTAR, () => this.fala(video.link, t, Math.min(TRECHO, Math.ceil(duracao - t)))).catch(() => null);
          if (fala === null) falhas++;
          else if (fala) falas.push(fala);
        }
        transcricao = falas.join("\n");
        som = falhas ? "Parte ou todo o áudio não pôde ser transcrito (o vídeo pode não ter som)." : transcricao ? "Fala transcrita." : "Nenhuma fala clara no áudio.";
      }

      await passo.do("guardar", TENTAR, async () => {
        const tipo = itens.length > 1 ? "carrossel" : video ? "video" : "foto";
        await this.env.DB.prepare("UPDATE posts SET estado='pronto', erro='', tipo=?, duracao=?, quadros=?, transcricao=?, som=?, bruto=? WHERE id=?")
          .bind(tipo, duracao, pedidos.length, transcricao, som, evento.payload.bruto ?? "", id).run();
      });
      await passo.do("avisar", () => responder(this.env, `Guardei (nº ${id}). Agora é só pedir ao Claude: "olha o post que te mandei".`));
    } catch (e) {
      const motivo = String(e?.message ?? e).slice(0, 300);
      await passo.do("guardar falha", TENTAR, async () => {
        await this.env.DB.prepare("UPDATE posts SET estado='falhou', erro=? WHERE id=?").bind(motivo, id).run();
      });
      await passo.do("avisar falha", () => responder(this.env, midias.length
        ? "Recebi, mas não consegui ler esse post. Tente compartilhar de novo."
        : "O Instagram não me deixou abrir esse link. Use o botão Compartilhar do post e escolha este perfil."));
    }
  }

  async procurar(id, link) {
    const r = await fetch(`https://www.instagram.com/p/${link.split("/").at(-2)}`, { headers: { "User-Agent": "Mozilla/5.0", Accept: "text/html", "Accept-Language": "en-us,en;q=0.5", "Sec-Fetch-Mode": "navigate" } });
    if (!r.ok) throw new Error(`o Instagram respondeu ${r.status}`);
    const p = lerPaginaDoPost(await r.text());
    if (!p.midias.length) throw new Error("o Instagram não entregou esse post para a nuvem");
    await this.env.DB.prepare("UPDATE posts SET legenda=?, autor=? WHERE id=?").bind(p.legenda, p.autor, id).run();
    return { midias: p.midias };
  }

  async quadro(id, n, { link, video, t }) {
    const r = await abrir(link);
    let imagem, tipo;
    if (video) {
      const saida = this.env.MEDIA.input(r.body).transform({ width: 540, height: 960, fit: "scale-down" }).output({ mode: "frame", time: `${t}s`, format: "jpg" });
      imagem = await new Response(await saida.media()).arrayBuffer();
      tipo = "image/jpeg";
    } else {
      imagem = await r.arrayBuffer();
      tipo = r.headers.get("content-type").split(";")[0];
    }
    if (!imagem.byteLength) throw new Error("imagem vazia");
    await this.env.QUADROS.put(`${id}/${n}`, imagem, { expirationTtl: GUARDAR_QUADROS, metadata: { tipo, t: video ? t : null } });
    return n;
  }

  async fala(link, inicio, duracao) {
    const r = await abrir(link);
    const saida = this.env.MEDIA.input(r.body).output({ mode: "audio", time: `${inicio}s`, duration: `${duracao}s`, format: "m4a" });
    const audio = Buffer.from(await new Response(await saida.media()).arrayBuffer());
    if (!audio.length) return "";
    const texto = await this.env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: audio.toString("base64"), vad_filter: true });
    return String(texto?.text ?? "").trim();
  }
}

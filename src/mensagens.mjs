// Entende o que a Meta entrega. Só funções puras, para testar sem rede.

export const HOSTS_DE_MIDIA = ["lookaside.fbsbx.com"];
const SUFIXOS_DE_MIDIA = [".cdninstagram.com", ".fbcdn.net"];

export async function assinaturaValida(corpo, cabecalho, segredo) {
  const hex = /^sha256=([0-9a-f]{64})$/.exec(cabecalho || "")?.[1];
  if (!hex || !segredo) return false;
  const chave = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const assinatura = Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
  return crypto.subtle.verify("HMAC", chave, assinatura, corpo);
}

/** Mensagens que o dono mandou. O resto (outras pessoas, ecos do próprio bot, apagadas) é descartado. */
export function mensagensDoDono(evento, dono) {
  const achadas = [];
  if (evento?.object !== "instagram" || !dono) return achadas;
  for (const entrada of Array.isArray(evento.entry) ? evento.entry : []) {
    for (const item of Array.isArray(entrada?.messaging) ? entrada.messaging : []) {
      const m = item?.message;
      if (!m?.mid || m.is_echo || m.is_deleted || String(item.sender?.id ?? "") !== dono) continue;
      achadas.push({
        mid: String(m.mid),
        quando: Number(item.timestamp) || Date.now(),
        texto: String(m.text ?? "").trim(),
        anexos: Array.isArray(m.attachments) ? m.attachments : [],
      });
    }
  }
  return achadas;
}

export function ehMidia(link) {
  try {
    const u = new URL(link);
    return u.protocol === "https:" && (HOSTS_DE_MIDIA.includes(u.hostname) || SUFIXOS_DE_MIDIA.some((s) => u.hostname.endsWith(s)));
  } catch {
    return false;
  }
}

/** Endereço limpo de um post, ou null se não for do Instagram. */
export function linkDePost(texto) {
  const m = /https:\/\/(?:www\.)?instagram\.com\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]{5,40})/.exec(texto || "");
  return m ? `https://www.instagram.com/${m[1] === "p" ? "p" : "reel"}/${m[2]}/` : null;
}

export function lerAnexos(anexos) {
  const midias = [];
  let link = null, legenda = "";
  for (const a of anexos) {
    const p = a?.payload ?? {};
    for (const valor of Object.values(p)) {
      if (typeof valor !== "string") continue;
      link ??= linkDePost(valor);
      if (ehMidia(valor) && !midias.includes(valor)) midias.push(valor);
    }
    if (!legenda && typeof p.title === "string") legenda = p.title;
  }
  return { midias, link, legenda };
}

/** Guarda o formato do anexo sem as assinaturas, que dão acesso ao arquivo. */
export function semAssinaturas(anexos) {
  return JSON.stringify(anexos, (_, v) => (typeof v === "string" && v.startsWith("https://") ? v.split("?")[0] : v)).slice(0, 4000);
}

/** Duração em segundos, lida do cabeçalho do MP4. Null se não estiver neste pedaço. */
export function duracaoDoMp4(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const i = b.indexOf("mvhd", 0, "latin1");
  if (i < 0 || i + 36 > b.length) return null;
  const longo = b[i + 4] === 1;
  const escala = b.readUInt32BE(i + (longo ? 24 : 16));
  const total = longo ? Number(b.readBigUInt64BE(i + 28)) : b.readUInt32BE(i + 20);
  const s = escala ? total / escala : 0;
  return s > 0 && s < 86400 ? s : null;
}

/** Instantes dos quadros: um a cada ~3 s, de 4 a 20, sem pegar o começo nem o fim exatos. */
export function instantes(duracao) {
  const n = Math.min(24, Math.max(4, Math.ceil(duracao / 3)));
  return Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) * duracao / n) * 100) / 100);
}

/** Fotos, vídeos, legenda e autor da página pública do post. */
export function lerPaginaDoPost(html) {
  const vazio = { midias: [], legenda: "", autor: "", pagina: null };
  // A página tem quase 1 MB: só o bloco que traz o post é interpretado.
  const marca = html.indexOf('"if_not_gated_logged_out"');
  if (marca < 0) return vazio;
  const inicio = html.indexOf(">", html.lastIndexOf("<script", marca)) + 1;
  try {
    const achado = procurarChave(JSON.parse(html.slice(inicio, html.indexOf("</script>", marca))), "xig_polaris_media");
    const post = achado?.if_not_gated_logged_out;
    if (!post) return vazio;
    const itens = post.carousel_media?.length ? post.carousel_media : [post];
    return {
      midias: itens.map((n) => n.video_versions?.[0]?.url ?? n.image_versions2?.candidates?.[0]?.url).filter(ehMidia),
      legenda: post.caption?.text ?? "",
      autor: post.user?.username ?? "",
      pagina: {
        publicado: post.taken_at ? post.taken_at * 1000 : null,
        curtidas: post.like_and_view_counts_disabled ? null : post.like_count ?? null,
        totalDeComentarios: post.comment_count ?? null,
        // Sem o nome de quem comentou: só importa se foi o próprio autor do post.
        comentarios: (achado.comments_connection?.edges ?? []).map(({ node }) => ({
          texto: String(node?.text ?? "").slice(0, 500), curtidas: node?.comment_like_count ?? 0, doAutor: !!node?.user?.username && node.user.username === post.user?.username,
        })).filter((c) => c.texto),
      },
    };
  } catch {
    return vazio;
  }
}

function procurarChave(valor, chave) {
  if (!valor || typeof valor !== "object") return null;
  if (valor[chave]) return valor[chave];
  for (const v of Object.values(valor)) {
    const achado = procurarChave(v, chave);
    if (achado) return achado;
  }
  return null;
}

export const relogio = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Uma linha por trecho falado, com o momento do vídeo: "[1:05] texto". */
export function falaComTempos(resposta, inicio) {
  const trechos = resposta?.segments?.length ? resposta.segments : [{ start: 0, text: resposta?.text }];
  return trechos.map((s) => ({ t: inicio + (Number(s.start) || 0), texto: String(s.text ?? "").trim() }))
    .filter((s) => s.texto).map((s) => `[${relogio(s.t)}] ${s.texto}`).join("\n");
}

/** O que estava sendo dito no segundo t. */
export function falaNoMomento(transcricao, t) {
  let atual = "";
  for (const [, min, seg, texto] of transcricao.matchAll(/^\[(\d+):(\d\d)\] (.*)$/gm)) {
    if (Number(min) * 60 + Number(seg) > t) break;
    atual = texto;
  }
  return atual;
}

/** Ordem de entrega: cada leva cobre o vídeo inteiro, e as seguintes preenchem os intervalos. */
export function emLevas(total, porVez) {
  const levas = Math.ceil(total / porVez);
  return Array.from({ length: levas }, (_, l) => Array.from({ length: total }, (_, i) => i).filter((i) => i % levas === l)).flat();
}

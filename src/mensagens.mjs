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
  const n = Math.min(20, Math.max(4, Math.ceil(duracao / 3)));
  return Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) * duracao / n) * 100) / 100);
}

/** Fotos, vídeos, legenda e autor da página pública do post. */
export function lerPaginaDoPost(html) {
  const vazio = { midias: [], legenda: "", autor: "" };
  // A página tem quase 1 MB: só o bloco que traz o post é interpretado.
  const marca = html.indexOf('"if_not_gated_logged_out"');
  if (marca < 0) return vazio;
  const inicio = html.indexOf(">", html.lastIndexOf("<script", marca)) + 1;
  try {
    const post = procurarChave(JSON.parse(html.slice(inicio, html.indexOf("</script>", marca))), "if_not_gated_logged_out");
    if (!post) return vazio;
    const itens = post.carousel_media?.length ? post.carousel_media : [post];
    return {
      midias: itens.map((n) => n.video_versions?.[0]?.url ?? n.image_versions2?.candidates?.[0]?.url).filter(ehMidia),
      legenda: post.caption?.text ?? "",
      autor: post.user?.username ?? "",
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

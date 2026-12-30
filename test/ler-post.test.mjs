import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Os módulos da Cloudflare só existem na nuvem.
const fonte = {
  "cloudflare:workers": "export class WorkflowEntrypoint { constructor(ctx, env) { this.env = env; } }",
  "cloudflare:workflows": "export class NonRetryableError extends Error {}",
};
registerHooks({
  resolve: (nome, ctx, proximo) => fonte[nome] ? { url: `data:text/javascript,${encodeURIComponent(fonte[nome])}`, shortCircuit: true } : proximo(nome, ctx),
});
const { LerPost } = await import("../src/ler-post.mjs");

function rodar(tirados, falharEm) {
  const sqls = [], passos = [];
  const DB = { prepare: (sql) => ({ bind: () => ({ run: async () => { sqls.push(sql); } }) }) };
  const passo = { do: async (nome, ...resto) => {
    passos.push(nome);
    if (nome === falharEm) throw new Error("falhou de propósito");
    if (nome.startsWith("avisar")) return;
    return resto.at(-1)();
  } };
  const leitor = new LerPost({}, { DB });
  leitor.trabalhar = async () => ({ trabalhos: [], tirados, falas: [], falhas: 0, temVideo: true, tipo: "video", duracao: 10, quadros: 1 });
  return leitor.run({ payload: { id: 1, midias: [], link: "", plano: {} } }, passo).then(() => ({ sqls, passos }));
}

test("aviso que falha não derruba um post já lido", async () => {
  const { sqls, passos } = await rodar(1, "avisar");
  assert.equal(sqls.length, 1);
  assert.match(sqls[0], /estado='pronto'/);
  assert.deepEqual(passos, ["guardar", "avisar"]);
});

test("leitura que falha marca o post, sem apagar uma leitura boa", async () => {
  const { sqls, passos } = await rodar(0);
  assert.match(sqls[0], /estado='falhou'.*estado<>'pronto'/);
  assert.deepEqual(passos, ["guardar falha", "avisar falha"]);
});

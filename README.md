![RenanReels: mande o reel na DM e o Claude lê a fala, as imagens e os comentários](docs/images/capa.png)

# RenanReels

Você compartilha um reel, foto ou carrossel na DM de um perfil seu no Instagram. O RenanReels guarda a fala, as imagens, a legenda e os comentários, e o Claude abre tudo quando você pergunta.

Roda inteiro na Cloudflare, sem computador ligado, e atende uma pessoa só: o dono.

[Como funciona](#como-funciona) · [Ferramentas](#ferramentas-do-conector) · [Limites](#limites) · [Privacidade](#privacidade-e-segurança) · [Instalar](#instalar-a-sua-cópia) · [Licença](#licença)

## Na prática

![Exemplo: o reel vai pela DM do Instagram e a análise aparece no Claude](docs/images/conversa.png)

*Ilustração com um reel inventado. As respostas do bot na DM são as reais; a análise muda conforme o post e a pergunta.*

- Um texto mandado até 15 minutos depois do post vira uma nota junto dele.
- O conector orienta o Claude a ver todas as imagens, separar o que o autor afirma do que é fato e conferir na internet o que muda a conclusão.

## Como funciona

```mermaid
flowchart LR
    A[DM do dono] -->|webhook assinado| B[Worker]
    B --> C[Workflow]
    D[Página pública do post] --> C
    C -->|quadros e áudio| E[Media Transformations]
    E -->|áudio| F[Whisper no Workers AI]
    C --> G[(D1: textos)]
    C --> H[(KV: imagens)]
    C -->|aviso na DM| A
    G --> I[Conector MCP]
    H --> I
    I --> J[Claude]
```

1. A Meta avisa o Worker da mensagem. Ele confere a assinatura e descarta quem não é o dono.
2. Um Workflow lê a página pública do post. Às vezes o Instagram recusa a nuvem, então ele tenta de novo, com esperas cada vez maiores.
3. O vídeo vira quadros e fala transcrita, com o tempo de cada trecho.
4. O bot responde na DM que guardou, e o post já pode ser aberto no Claude.

### Imagens em levas

O Claude recebe até 6 imagens por vez. Em vez de entregar primeiro só o começo do vídeo, cada leva se espalha por ele todo, e as seguintes preenchem os intervalos.

![Ordem de entrega de 24 quadros em 4 levas, cada uma cobrindo o vídeo inteiro](docs/images/levas.png)

## Ferramentas do conector

| Ferramenta | O que faz |
|---|---|
| `listar_posts` | Lista os posts guardados, do mais novo ao mais antigo. Busca por palavra na legenda, na fala, no autor ou na nota. |
| `ver_post` | Abre um post com legenda, números, comentários, fala e imagens. Sem `id`, abre o mais recente. |
| `apagar_post` | Apaga de vez o texto e as imagens de um post. |

Exemplos de pedido: "olha o reel que te mandei", "acha aquele post sobre café", "apaga o post 12".

## Limites

| Item | Limite |
|---|---|
| Vídeo | 10 minutos e 100 MB |
| Quadros por vídeo | de 4 a 24, cerca de um a cada 3 segundos até 72 segundos |
| Carrossel | 20 itens |
| Imagens guardadas | 180 dias |
| Textos guardados | até você apagar |

- Só funciona com posts de perfis públicos.
- A leitura depende do formato atual da página do Instagram. Se ele mudar, `lerPaginaDoPost` em `src/mensagens.mjs` precisa de ajuste.
- O que aparece na tela por um instante, entre dois quadros, pode ficar de fora.

## Privacidade e segurança

- **Só o dono usa.** Mensagens de outras contas são descartadas.
- **Login pela DM.** Para ligar o conector, a tela mostra um código que o dono manda pela própria conta do Instagram. Ele vale 15 minutos, e o retorno só vai para `claude.ai` ou `claude.com`.
- **O vídeo não é guardado.** Ficam os quadros, a transcrição, a legenda e alguns comentários, sem o nome de quem comentou.
- **Conteúdo de terceiros não dá ordens.** O conector avisa o Claude de que o texto dos posts é material para analisar, não instrução a seguir.
- **Segredos fora do código.** Os tokens ficam nos secrets do Worker.

<img src="docs/images/conectar.png" width="480" alt="Tela de conexão, com o código que o dono manda por DM">

*A tela real de conexão, com um código de exemplo.*

## Instalar a sua cópia

Este projeto foi feito para uma conta só, então alguns valores precisam ser trocados à mão. Você vai precisar de:

- conta na Cloudflare, Node.js 22.15 ou mais novo e pnpm
- um perfil público do Instagram para ser o bot, além do seu
- um app em [developers.facebook.com](https://developers.facebook.com/apps)

### 1. Cloudflare

```sh
git clone https://github.com/renanrmsantos14/RenanReels.git
cd RenanReels
pnpm install
pnpm exec wrangler login
pnpm exec wrangler d1 create leitor-de-posts
pnpm exec wrangler kv namespace create OAUTH_KV
pnpm exec wrangler kv namespace create QUADROS
```

Troque no código:

| Arquivo | O que trocar |
|---|---|
| `wrangler.jsonc` | os `id` do D1 e dos dois KV pelos que os comandos acima mostraram |
| `src/index.mjs` | `@renanrmsantos14` pelo perfil do seu bot |
| `package.json` | tire `--profile pessoal` do script `push` |

Depois crie as tabelas e publique:

```sh
pnpm exec wrangler d1 execute leitor-de-posts --remote --file schema.sql
pnpm run push
```

### 2. Meta

1. Crie o app com o caso de uso de mensagens e conteúdo do Instagram e escolha a configuração da API com login unificado.
2. Adicione o perfil do bot como testador e dê as permissões `instagram_basic` e `instagram_manage_messages`.
3. Gere o token do perfil do bot.
4. Informe uma política de privacidade e publique o app. Sem isso, as mensagens não chegam.

### 3. Segredos

Cadastre cada um com `pnpm exec wrangler secret put NOME`:

| Nome | O que é |
|---|---|
| `IG_TOKEN` | token do perfil do bot |
| `IG_ACCOUNT_ID` | id do perfil do bot |
| `IG_OWNER_ID` | id de quem manda os posts, como aparece em `sender.id` nas mensagens recebidas pelo bot |
| `META_APP_SECRET` | chave secreta do app |
| `META_VERIFY_TOKEN` | um texto aleatório criado por você |

### 4. Webhook

No painel do app, cadastre `https://<seu-worker>/instagram` com o mesmo `META_VERIFY_TOKEN` e assine o campo `messages`. Depois, inscreva o perfil do bot com um `POST` em `/{IG_ACCOUNT_ID}/subscribed_apps?subscribed_fields=messages`.

`scripts/ligar.py` faz as etapas 3 e 4 de uma vez, mas só para quem já tem o [reel-to-claude](https://github.com/snackonodin/reel-to-claude) instalado e configurado com login unificado. Ele também usa o perfil `pessoal` do Wrangler.

### 5. Claude

Adicione um conector personalizado com o endereço `https://<seu-worker>/mcp` e mande por DM o código que aparecer na tela.

## Desenvolvimento

```sh
pnpm test        # testes, sem rede nem conta
pnpm run push    # publica na Cloudflare
```

Enviar para o GitHub não publica o Worker.

| Caminho | Papel |
|---|---|
| `src/index.mjs` | webhook, login e rotas |
| `src/ler-post.mjs` | leitura do post, passo a passo |
| `src/mensagens.mjs` | funções puras: assinatura, anexos, página, quadros |
| `src/conector.mjs` | ferramentas MCP |
| `src/meta.mjs` | respostas na DM |
| `schema.sql` | tabelas do D1 |

O Worker e o conector ainda usam o nome antigo, `leitor-de-posts`, para não derrubar a conexão que já existe.

## Créditos

A ideia veio do [reel-to-claude](https://github.com/snackonodin/reel-to-claude), de snackonodin (MIT), que roda no computador. O RenanReels é uma versão para a nuvem, escrita em JavaScript.

Projeto independente, sem vínculo com Meta, Instagram, Anthropic ou Cloudflare.

## Licença

[MIT](LICENSE)

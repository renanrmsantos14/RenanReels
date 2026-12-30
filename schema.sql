CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mid TEXT NOT NULL UNIQUE,            -- id da mensagem na Meta: a mesma entrega não entra duas vezes
  recebido INTEGER NOT NULL,           -- milissegundos
  tipo TEXT NOT NULL DEFAULT '',       -- video, foto, carrossel
  estado TEXT NOT NULL DEFAULT 'lendo',-- lendo, pronto, falhou
  link TEXT NOT NULL DEFAULT '',
  autor TEXT NOT NULL DEFAULT '',
  legenda TEXT NOT NULL DEFAULT '',
  nota TEXT NOT NULL DEFAULT '',       -- o que o dono escreveu junto
  duracao REAL,
  quadros INTEGER NOT NULL DEFAULT 0,
  transcricao TEXT NOT NULL DEFAULT '',
  som TEXT NOT NULL DEFAULT '',        -- o que aconteceu com o áudio
  pagina TEXT NOT NULL DEFAULT '',     -- JSON: data, curtidas e comentários públicos (sem nomes)
  erro TEXT NOT NULL DEFAULT '',
  bruto TEXT NOT NULL DEFAULT ''       -- anexos como a Meta mandou, sem as assinaturas dos links
);
CREATE INDEX IF NOT EXISTS posts_recebido ON posts (recebido DESC);
CREATE TABLE IF NOT EXISTS liberados (estado TEXT PRIMARY KEY, quando INTEGER NOT NULL); -- logins do conector aprovados pela DM

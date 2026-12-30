"""Copia os códigos do bot local para o Worker e aponta o Instagram para ele. Não mostra nenhum valor.

Uso: python scripts/ligar.py https://<worker>  (com o ambiente do reel-to-claude, que já sabe falar com a Meta)
"""
import json
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from reel_to_claude import config
from reel_to_claude.instagram import Instagram

RAIZ = Path(__file__).resolve().parent.parent
endereco = sys.argv[1].rstrip("/")
# Lê do arquivo, para copiar exatamente o que está guardado neste PC.
linhas = (Path.home() / ".config/reel-to-claude/config.env").read_text("utf-8").splitlines()
c = dict(l.split("=", 1) for l in linhas if "=" in l and not l.startswith("#"))
c = {k.strip(): v.strip().strip("\"'") for k, v in c.items()}

bot = Instagram(c["IG_TOKEN"])
verificacao = secrets.token_urlsafe(32)
valores = {"IG_TOKEN": c["IG_TOKEN"], "META_APP_SECRET": c["META_APP_SECRET"], "META_VERIFY_TOKEN": verificacao,
           "IG_OWNER_ID": c["IG_OWNER_ID"], "IG_ACCOUNT_ID": bot.account}
assert all(valores.values()), "falta código no config.env"

r = subprocess.run(["node", str(RAIZ / "node_modules/wrangler/bin/wrangler.js"), "secret", "bulk", "--profile", "pessoal"],
                   input=json.dumps(valores), text=True, encoding="utf-8", capture_output=True, cwd=RAIZ,
                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
if r.returncode:
    saida = r.stdout + r.stderr
    for v in valores.values():
        saida = saida.replace(v, "[oculto]")
    sys.exit("Cloudflare recusou os códigos:\n" + saida[-800:])
print("códigos copiados para a nuvem")

bot.subscribe()
dados = urllib.parse.urlencode({"object": "instagram", "callback_url": f"{endereco}/instagram", "fields": "messages",
                                "include_values": "true", "verify_token": verificacao,
                                "access_token": f"{c['META_APP_ID']}|{c['META_APP_SECRET']}"}).encode()
erro = ""
for _ in range(8):  # os códigos levam alguns segundos para valer em toda a rede
    time.sleep(5)
    try:
        with urllib.request.urlopen(f"https://graph.facebook.com/v27.0/{c['META_APP_ID']}/subscriptions", data=dados, timeout=40) as resposta:
            if json.loads(resposta.read()).get("success"):
                print("Instagram ligado à nuvem")
                break
    except urllib.error.HTTPError as e:
        erro = json.loads(e.read()).get("error", {}).get("message", "")[:200].replace(c["META_APP_SECRET"], "[oculto]")
    except OSError:
        erro = "problema de rede"
else:
    sys.exit(f"A Meta não aceitou o endereço: {erro}")

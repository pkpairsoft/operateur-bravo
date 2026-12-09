// Relais Discord → GitHub pour Opérateur Bravo (hébergé gratuitement sur Cloudflare Workers).
//  - /rejoindre : lance le workflow « Opérateur Bravo » en démarrage immédiat (sans attendre 3 personnes), dans le vocal où la commande est tapée
//  - /arreter ou bouton « Arrêter l'enregistrement » : demande l'arrêt ; le bot interroge GET /etat toutes les 10 s
// Aucun enregistrement ni contenu de réunion ne passe ici.
// Variables Cloudflare : DISCORD_PUBLIC_KEY, GITHUB_REPO, WORKFLOW (texte) ; GITHUB_TOKEN (secret) ;
// ROLES_AUTORISES (facultatif, ids de rôles séparés par des virgules ; vide = tout le monde) ;
// liaison KV : ETAT (espace « bravo-etat »).

const hex = (s) => Uint8Array.from(s.match(/.{2}/g).map((b) => parseInt(b, 16)));

async function signatureValide(request, body, cle) {
  const sig = request.headers.get("x-signature-ed25519");
  const ts = request.headers.get("x-signature-timestamp");
  if (!sig || !ts) return false;
  const data = new TextEncoder().encode(ts + body);
  for (const algo of [{ name: "Ed25519" }, { name: "NODE-ED25519", namedCurve: "NODE-ED25519" }]) {
    try {
      const key = await crypto.subtle.importKey("raw", hex(cle), algo, false, ["verify"]);
      return await crypto.subtle.verify(algo.name, key, hex(sig), data);
    } catch (e) { /* on essaie l'autre nom d'algorithme */ }
  }
  return false;
}

const reponse = (content) => Response.json({ type: 4, data: { content, flags: 64 } }); // visible uniquement par la personne

function autorise(it, env) {
  const ok = (env.ROLES_AUTORISES || "").split(",").map((x) => x.trim()).filter(Boolean);
  const roles = (it.member && it.member.roles) || [];
  return !ok.length || roles.some((r) => ok.includes(r));
}

export default {
  async fetch(request, env) {
    if (request.method === "GET") {
      if (new URL(request.url).pathname === "/etat") {
        const stop = env.ETAT ? Number((await env.ETAT.get("stop")) || 0) : 0;
        return Response.json({ stop });
      }
      return new Response("Opérateur Bravo : relais Discord", { status: 200 });
    }
    if (request.method !== "POST") return new Response("méthode non autorisée", { status: 405 });

    const body = await request.text();
    if (!(await signatureValide(request, body, env.DISCORD_PUBLIC_KEY))) return new Response("signature invalide", { status: 401 });
    const it = JSON.parse(body);
    if (it.type === 1) return Response.json({ type: 1 }); // PING de Discord

    const rejoindre = it.type === 2 && it.data.name === "rejoindre";
    const arreter = (it.type === 2 && it.data.name === "arreter") || (it.type === 3 && it.data.custom_id === "arreter_bravo");
    if (!rejoindre && !arreter) return reponse("Commande inconnue.");
    if (!autorise(it, env)) return reponse("⛔ Cette commande est réservée au staff.");

    if (arreter) {
      if (!env.ETAT) return reponse("L'arrêt à distance n'est pas configuré. Dis-le à Thomas.");
      await env.ETAT.put("stop", String(Date.now()), { expirationTtl: 86400 });
      return reponse("⏹️ Arrêt demandé : l'enregistrement se termine dans quelques secondes, puis il est envoyé sur le Drive.");
    }

    // Salon vocal = salon où la commande est tapée (chat du vocal) ; sinon le salon par défaut du workflow
    const salon = it.channel && (it.channel.type === 2 || it.channel.type === 13) ? String(it.channel_id) : "";
    const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${env.WORKFLOW}/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "operateur-bravo-relais",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ ref: "main", inputs: { test: "false", immediat: "true", salon } }),
    });
    return r.status === 204
      ? reponse("🔴 Opérateur Bravo est lancé : il rejoint le vocal dans environ 3 minutes, même s'il n'y a qu'une personne. Pour l'arrêter : bouton ou /arreter.")
      : reponse(`Impossible de lancer Opérateur Bravo (erreur GitHub ${r.status}). Dis-le à Thomas.`);
  },
};

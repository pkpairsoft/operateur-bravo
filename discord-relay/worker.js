// Relais Discord → GitHub : la commande /rejoindre lance le workflow « Opérateur Bravo ».
// Hébergé gratuitement sur Cloudflare Workers. Aucun enregistrement ni donnée de réunion ne passe ici.
// Variables à définir dans Cloudflare (Settings → Variables and Secrets) :
//   DISCORD_PUBLIC_KEY  (texte)    clé publique de l'application Discord
//   GITHUB_TOKEN        (secret)   jeton GitHub limité à pkp-reunions-2.0, permission Actions : lecture/écriture
//   GITHUB_REPO         (texte)    pkpairsoft/pkp-reunions-2.0
//   WORKFLOW            (texte)    operateur-bravo.yml
//   ROLES_AUTORISES     (texte, facultatif)  ids de rôles Discord séparés par des virgules ; vide = tout le monde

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

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("Opérateur Bravo : relais Discord", { status: 200 });
    const body = await request.text();
    if (!(await signatureValide(request, body, env.DISCORD_PUBLIC_KEY))) return new Response("signature invalide", { status: 401 });
    const it = JSON.parse(body);
    if (it.type === 1) return Response.json({ type: 1 }); // PING de Discord

    if (it.type === 2 && it.data.name === "rejoindre") {
      const autorises = (env.ROLES_AUTORISES || "").split(",").map((x) => x.trim()).filter(Boolean);
      const roles = (it.member && it.member.roles) || [];
      if (autorises.length && !roles.some((r) => autorises.includes(r))) return reponse("⛔ Cette commande est réservée au staff.");
      const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${env.WORKFLOW}/dispatches`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.GITHUB_TOKEN}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "operateur-bravo-relais",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: JSON.stringify({ ref: "main", inputs: { test: "false" } }),
      });
      return r.status === 204
        ? reponse("🔴 Opérateur Bravo est lancé. Il rejoint le vocal dans environ 3 minutes, dès que 3 personnes y sont.")
        : reponse(`Impossible de lancer Opérateur Bravo (erreur GitHub ${r.status}). Dis-le à Thomas.`);
    }
    return reponse("Commande inconnue.");
  },
};

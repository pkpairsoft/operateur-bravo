// Opérateur Bravo — enregistre la réunion PKP du mardi et la dépose sur le Drive (privé).
//
// Le code est public, les enregistrements ne le sont jamais : l'audio n'est écrit que sur
// la machine GitHub (effacée à la fin) puis envoyé directement dans le dossier Drive.
// Aucun fichier n'est publié sur GitHub et les journaux ne contiennent ni pseudo ni contenu.
//
// Format déposé = celui attendu, pour que pkp-reunions fasse le compte rendu sans changement :
//   <dossier Drive>/reunion-AAAA-MM-JJ/info.txt          ("Start time: …")
//   <dossier Drive>/reunion-AAAA-MM-JJ/1-Pseudo.ogg       (une piste par personne, alignée sur le début)

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { Client, GatewayIntentBits, ChannelType, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import {
  joinVoiceChannel, entersState, VoiceConnectionStatus, EndBehaviorType,
} from "@discordjs/voice";
import prism from "prism-media";

const env = (k, d = "") => (process.env[k] ?? d).trim();
const TEST = env("TEST_MODE") === "true";
const IMMEDIATE = env("IMMEDIATE") === "true"; // commande /rejoindre : on rejoint tout de suite, sans attendre
const RELAY_URL = env("RELAY_URL"); // relais Cloudflare : GET /etat dit si un arrêt a été demandé (/arreter ou bouton)
const VOICE_NAME = env("VOICE_CHANNEL_NAME", "réunion/débrief");
const MIN_PEOPLE = Number(env("MIN_PEOPLE", IMMEDIATE ? "0" : TEST ? "1" : "3"));
const EMPTY_GRACE_MS = 2 * 60_000;            // vocal vide pendant 2 min -> fin
const RATE = 16_000;                           // mono 16 kHz : suffisant pour la voix et Whisper
const BYTES_PER_MS = (RATE * 2) / 1000;
const NAME = "Opérateur Bravo";
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- heure de Paris ----------
function parisMinutes(d = new Date()) {
  const p = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d);
  return Number(p.find(x => x.type === "hour").value) * 60 + Number(p.find(x => x.type === "minute").value);
}
function parisOffsetHours() {
  const s = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Paris", timeZoneName: "shortOffset" })
    .formatToParts(new Date()).find(x => x.type === "timeZoneName").value; // "GMT+1"
  return Number(s.replace("GMT", "") || 0);
}
const started = Date.now();
// Limites : en vrai -> attente jusqu'à 23h00, arrêt forcé à 0h30 (heure de Paris). En test -> 15 / 10 min.
const tooLateToStart = () => TEST ? Date.now() - started > 15 * 60_000 : (() => { const m = parisMinutes(); return m >= 23 * 60 || m < 12 * 60; })();
const hardStopReached = (recStart) => IMMEDIATE ? Date.now() - recStart > 3 * 3600_000 : TEST ? Date.now() - recStart > 10 * 60_000 : (() => { const m = parisMinutes(); return m >= 30 && m < 12 * 60; })();

// ---------- créneau planifié (été / hiver) ----------
const SCHEDULES = { "0 20 * * 2": 1, "0 19 * * 2": 2 };   // mardi 21h00 Paris (hiver / été)
const sched = env("SCHEDULE");
if (sched && !TEST) {
  if (SCHEDULES[sched] !== parisOffsetHours()) { log(`Créneau ${sched} ignoré (Paris UTC+${parisOffsetHours()}).`); process.exit(0); }
}

// ---------- Discord ----------
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const humansIn = ch => ch.members.filter(m => !m.user.bot);

// « 🔐 Réunion / Débriefing » -> "reuniondebriefing" : on ignore emojis, accents, espaces et casse
// NFKD transforme aussi les lettres « stylisées » (𝗥é𝘂𝗻𝗶𝗼𝗻) en lettres normales
const simplify = s => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

async function findVoiceChannel() {
  const id = env("VOICE_CHANNEL_ID");
  if (id) {
    const ch = await client.channels.fetch(id).catch(e => { log("Salon par ID inaccessible :", e.code ?? e.message); return null; });
    if (ch?.isVoiceBased()) return ch;
  }
  const want = simplify(VOICE_NAME);
  for (const g of client.guilds.cache.values()) {
    const chans = await g.channels.fetch();
    const voices = chans.filter(c => c && c.type === ChannelType.GuildVoice);
    const ch = voices.find(c => simplify(c.name) === want) ?? voices.find(c => simplify(c.name).startsWith(want));
    if (ch) return ch;
  }
  return null;
}

async function stopAsked() {
  if (!RELAY_URL) return false;
  try {
    const r = await fetch(`${RELAY_URL}/etat`, { signal: AbortSignal.timeout(8000) });
    return Number((await r.json()).stop || 0) > started;
  } catch { return false; }
}

async function say(ch, text, extra = {}) { try { await ch.send({ content: text, ...extra }); } catch (e) { log("message impossible :", e.code ?? e.message); } }
async function setNick(guild, nick) { try { await guild.members.me.setNickname(nick); } catch { /* droit manquant : pas grave */ } }

// ---------- enregistrement ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rec-"));
const tracks = new Map();   // userId -> { file, fd, written, name, order }

function track(userId, name) {
  if (!tracks.has(userId)) {
    const file = path.join(tmp, `${userId}.pcm`);
    tracks.set(userId, { file, fd: fs.openSync(file, "w"), written: 0, name, order: tracks.size + 1 });
  }
  return tracks.get(userId);
}

// 48 kHz stéréo s16 -> 16 kHz mono s16 (moyenne des canaux et de 3 échantillons)
function downmix(buf) {
  const frames = Math.floor(buf.length / 4);
  const out = Buffer.alloc(Math.floor(frames / 3) * 2);
  for (let i = 0, o = 0; o < out.length; i += 3, o += 2) {
    let s = 0;
    for (let k = 0; k < 3; k++) { const j = (i + k) * 4; s += buf.readInt16LE(j) + buf.readInt16LE(j + 2); }
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s / 6))), o);
  }
  return out;
}

function record(connection, guild, recStart) {
  const receiver = connection.receiver;
  receiver.speaking.on("start", async userId => {
    if (receiver.subscriptions.has(userId)) return;
    const member = guild.members.cache.get(userId) ?? await guild.members.fetch(userId).catch(() => null);
    if (member?.user.bot || receiver.subscriptions.has(userId)) return;
    const t = track(userId, member?.displayName ?? userId);
    const opus = receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 1000 } });
    const pcm = opus.pipe(new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 }));
    pcm.on("data", chunk => {
      const mono = downmix(chunk);
      // aligne la piste sur l'horloge : on comble le silence depuis le dernier morceau
      const expected = Math.floor((Date.now() - recStart) * BYTES_PER_MS / 2) * 2 - mono.length;
      if (expected > t.written) { const gap = Buffer.alloc(expected - t.written); fs.writeSync(t.fd, gap); t.written += gap.length; }
      fs.writeSync(t.fd, mono); t.written += mono.length;
    });
    pcm.on("error", e => log("décodage :", e.message));
  });
}

// ---------- Drive ----------
// Les fichiers passent par un petit script Google (Apps Script) qui tourne sous le compte
// propriétaire du Drive : ils lui appartiennent et restent privés. URL + clé = secret GitHub.
async function put(folder, name, mime, buffer) {
  const res = await fetch(env("DRIVE_UPLOAD_URL"), {
    method: "POST", headers: { "Content-Type": "text/plain" }, redirect: "follow",
    body: JSON.stringify({ folder, name, mime, data: buffer.toString("base64") }),
  });
  const text = await res.text();
  let r; try { r = JSON.parse(text); } catch { throw new Error(`réponse inattendue du relais Drive (HTTP ${res.status})`); }
  if (!r.ok) throw new Error(`relais Drive : ${r.error}`);
}

async function upload(recStart) {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" }).format(new Date(recStart));
  const folder = `reunion-${day}`;
  for (const t of tracks.values()) {
    if (t.sent) continue;
    const safe = t.name.replace(/[\\/:*?"<>|]/g, "").trim() || "inconnu";
    await put(folder, `${t.order}-${safe}.ogg`, "audio/ogg", fs.readFileSync(t.ogg));
    t.sent = true;
  }
  // info.txt en dernier : pkp-reunions ne traite qu'un dossier complet
  await put(folder, "info.txt", "text/plain", Buffer.from(`Start time: ${new Date(recStart).toISOString()}\nRecorded by: ${NAME}\n`));
  log(`Drive : ${tracks.size} piste(s) envoyée(s).`);
}

function encode() {
  for (const t of tracks.values()) {
    fs.closeSync(t.fd);
    t.ogg = t.file.replace(/\.pcm$/, ".ogg");
    execFileSync("ffmpeg", ["-v", "error", "-f", "s16le", "-ar", String(RATE), "-ac", "1", "-i", t.file, "-c:a", "libopus", "-b:a", "16k", t.ogg]);
    fs.rmSync(t.file);
  }
}

// ---------- déroulé ----------
async function main() {
  const ready = new Promise(r => client.once("clientReady", r));
  await client.login(env("DISCORD_BOT_TOKEN"));
  await ready;
  const ch = await findVoiceChannel();
  if (!ch) throw new Error(`Salon vocal « ${VOICE_NAME} » introuvable.`);
  log(`Connecté. En attente de ${MIN_PEOPLE} personne(s) dans le vocal.`);

  while (humansIn(ch).size < MIN_PEOPLE) {
    if (tooLateToStart()) { log("Personne n'est venu : pas d'enregistrement ce soir."); return false; }
    await sleep(20_000);
  }

  const connection = joinVoiceChannel({
    channelId: ch.id, guildId: ch.guild.id, adapterCreator: ch.guild.voiceAdapterCreator, selfDeaf: false, selfMute: true,
  });
  await entersState(connection, VoiceConnectionStatus.Ready, 30_000);
  const recStart = Date.now();
  await setNick(ch.guild, `🔴 ${NAME} [REC]`);
  await say(ch, `🔴 **Enregistrement de la réunion en cours** (${NAME}). Il s'arrêtera tout seul quand le vocal sera vide, ou avec le bouton ci-dessous.`, RELAY_URL ? { components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("arreter_bravo").setLabel("Arrêter l'enregistrement").setEmoji("⏹️").setStyle(ButtonStyle.Danger))] } : {});
  record(connection, ch.guild, recStart);
  log("Enregistrement démarré.");

  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([entersState(connection, VoiceConnectionStatus.Signalling, 5_000), entersState(connection, VoiceConnectionStatus.Connecting, 5_000)]);
    } catch { log("Déconnecté du vocal."); connection.destroy(); }
  });

  let emptySince = null;
  for (;;) {
    await sleep(10_000);
    if (connection.state.status === VoiceConnectionStatus.Destroyed) break;
    if (hardStopReached(recStart)) { log("Heure limite atteinte."); break; }
if (await stopAsked()) { log("Arrêt demandé à distance."); break; }
    const n = humansIn(ch).size;
    if (n === 0) { emptySince ??= Date.now(); if (Date.now() - emptySince > EMPTY_GRACE_MS) { log("Vocal vide."); break; } }
    else emptySince = null;
  }

  for (const s of connection.receiver.subscriptions.values()) s.destroy();
  await sleep(1500);
  if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
  await setNick(ch.guild, null);

  if (tracks.size === 0) { log("Aucune voix captée."); await say(ch, "⏹️ Enregistrement terminé, mais aucune voix n'a été captée."); return true; }
  encode();
  for (let i = 1; ; i++) {
    try { await upload(recStart); break; }
    catch (e) { log(`Envoi Drive échoué (essai ${i}) :`, e.message); if (i === 3) throw e; await sleep(15_000); }
  }
  await say(ch, "⏹️ **Enregistrement terminé** et envoyé sur le Drive de l'asso. Le compte rendu arrive demain matin 📝");
  return true;
}

main()
  .catch(e => { log("Erreur :", e.message); process.exitCode = 1; })
  .finally(() => { fs.rmSync(tmp, { recursive: true, force: true }); client.destroy(); });

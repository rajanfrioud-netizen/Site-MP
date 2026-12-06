// Synchronisation automatique entre appareils par un Gist GitHub privé, chiffré de bout en bout.
//
// - Les données (état + photos des fiches) sont chiffrées sur l'appareil en AES-GCM 256 bits,
//   avec une clé tirée du mot de passe (PBKDF2, 310 000 itérations). GitHub ne voit que du chiffré.
// - Le jeton GitHub et le mot de passe restent sur l'appareil (clé localStorage séparée) :
//   ils ne sont jamais dans les sauvegardes ni dans le Gist.
// - À chaque synchronisation : on récupère la version en ligne, on fusionne élément par élément
//   (la modification la plus récente gagne, les suppressions se propagent), puis on renvoie le résultat.
// - Les fichiers des polycopiés ne sont pas synchronisés (trop lourds) : seule leur liste l'est.
import { state, save, onSave, replaceState, normalize, itemsOf, LISTS, MAPS, imgAll, imgPut, imgDel } from './store.js';
import { toast } from './util.js';

const CONF = 'mp-cockpit-sync';
const DESC = 'Cockpit MP — synchronisation chiffrée (ne pas modifier)';
const API = 'https://api.github.com';
const PART = 700 * 1024; // taille d'un morceau : sous la limite d'1 Mo au-delà de laquelle l'API tronque

let conf = read();
const status = { state: conf ? 'idle' : 'off', at: conf?.lastSync || '', error: '' };
const listeners = new Set();
export const onStatus = (fn) => (listeners.add(fn), () => listeners.delete(fn));
const emit = () => listeners.forEach((fn) => fn(status));
export const syncStatus = () => status;
export const syncConfig = () => (conf ? { device: conf.device, gistId: conf.gistId, lastSync: conf.lastSync } : null);

function read() { try { return JSON.parse(localStorage.getItem(CONF) || 'null'); } catch { return null; } }
function write() { conf ? localStorage.setItem(CONF, JSON.stringify(conf)) : localStorage.removeItem(CONF); }
const deviceName = () => (/iPad|Macintosh.*Mobile/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)) ? 'iPad'
  : /iPhone/.test(navigator.userAgent) ? 'iPhone' : /Android/.test(navigator.userAgent) ? 'téléphone' : 'ordinateur');

// ---------- Chiffrement ----------
const te = new TextEncoder();
const td = new TextDecoder();
const keys = new Map();
async function deriveKey(pass, salt) {
  const id = pass + '|' + salt;
  if (!keys.has(id)) {
    const base = await crypto.subtle.importKey('raw', te.encode(pass), 'PBKDF2', false, ['deriveKey']);
    keys.set(id, await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64dec(salt), iterations: 310000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  }
  return keys.get(id);
}
function b64enc(buf) {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64dec(str) {
  const s = atob(str);
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

async function seal(obj, pass, salt) {
  // Pas de compression : sur certaines versions d'iPadOS, CompressionStream produit une sortie
  // incomplète (illisible ensuite). Les photos, l'essentiel du volume, sont déjà compressées.
  const bytes = te.encode(JSON.stringify(obj));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(pass, salt), bytes);
  return { iv: b64enc(iv), gz: false, data: b64enc(ct) };
}
const brokenData = () => Object.assign(new Error('Données en ligne illisibles (envoi précédent incomplet) : elles vont être remplacées.'), { broken: true });
async function open(meta, data, pass) {
  let bytes;
  try {
    bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64dec(meta.iv) }, await deriveKey(pass, meta.salt), b64dec(data)));
  } catch {
    throw new Error('Mot de passe incorrect : ce n’est pas celui utilisé sur l’autre appareil.');
  }
  // Le mot de passe est bon (le déchiffrement a réussi) : si la suite échoue, c'est la donnée qui est abîmée.
  try {
    if (meta.gz) bytes = await pipe(bytes, new DecompressionStream('gzip'));
    const obj = JSON.parse(td.decode(bytes));
    if (!obj?.state) throw new Error();
    return obj;
  } catch {
    throw brokenData();
  }
}

// ---------- GitHub ----------
async function gh(path, { method = 'GET', body, token = conf?.token } = {}) {
  const r = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (r.status === 401) throw new Error('Jeton GitHub refusé : il a expiré ou a été supprimé. Crée-en un nouveau.');
  if (r.status === 403 || r.status === 404) {
    const msg = (await r.json().catch(() => ({}))).message || '';
    if (/rate limit/i.test(msg)) throw new Error('Trop de requêtes vers GitHub : nouvel essai plus tard.');
    if (r.status === 404 && path.startsWith('/gists/')) { const e = new Error('Les données en ligne ont été supprimées.'); e.gone = true; throw e; }
    throw new Error('Ce jeton n’a pas le droit « gist ». Crée un jeton avec cette case cochée.');
  }
  if (!r.ok) throw new Error(`GitHub a répondu ${r.status}.`);
  if (r.status === 204) return null;
  // Lecture tolérante : sur iPad, une grosse réponse peut arriver coupée. On le signale
  // sans planter, et l'appelant vérifie autrement que l'opération a bien eu lieu.
  const txt = await r.text().catch(() => '');
  try {
    return JSON.parse(txt);
  } catch {
    const e = new Error('Réponse incomplète de GitHub.');
    e.partial = true;
    throw e;
  }
}
/** Le Gist de synchronisation tel qu'il apparaît dans la liste (petite réponse, sans contenu). */
async function listEntry(gistId, token = conf?.token) {
  for (let page = 1; page <= 10; page++) {
    const list = await gh(`/gists?per_page=100&page=${page}`, { token });
    const g = list.find((x) => x.id === gistId);
    if (g) return g;
    if (list.length < 100) return null;
  }
  return null;
}
async function rawText(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Lecture des données en ligne impossible (${r.status}).`);
  return r.text();
}
async function findGist(token) {
  for (let page = 1; page <= 10; page++) {
    const list = await gh(`/gists?per_page=100&page=${page}`, { token });
    const g = list.find((x) => x.description === DESC);
    if (g) return g.id;
    if (list.length < 100) return null;
  }
  return null;
}
async function fetchRemote(gistId, pass) {
  // D'abord la réponse complète ; si elle arrive coupée, lecture fichier par fichier (texte brut).
  let files;
  try {
    files = (await gh(`/gists/${gistId}`)).files;
  } catch (e) {
    if (!e.partial) throw e;
    const g = await listEntry(gistId);
    if (!g) { const err = new Error('Les données en ligne ont été supprimées.'); err.gone = true; throw err; }
    files = g.files;
  }
  const text = async (f) => (f.content && !f.truncated ? f.content : rawText(f.raw_url));
  const metaFile = files['cockpit-meta.json'];
  if (!metaFile) return { meta: null, payload: null, oldParts: Object.keys(files) };
  let meta;
  try { meta = JSON.parse(await text(metaFile)); } catch { return { meta: null, payload: null, oldParts: Object.keys(files) }; }
  let data = '';
  for (let i = 0; i < meta.parts; i++) {
    const f = files[`cockpit-${i}.txt`];
    if (!f) return { meta: null, payload: null, oldParts: Object.keys(files) }; // envoi précédent interrompu
    data += await text(f);
  }
  try {
    return { meta, payload: await open(meta, data, pass), oldParts: Object.keys(files) };
  } catch (e) {
    if (e.broken) return { meta: null, payload: null, oldParts: Object.keys(files), broken: true };
    throw e;
  }
}
async function payloadOf(s) {
  const imgs = await imgAll().catch(() => ({}));
  const images = {};
  for (const m of s.mistakes) for (const side of ['Front', 'Back']) if (imgs[`${m.id}:${side}`]) images[`${m.id}:${side}`] = imgs[`${m.id}:${side}`];
  return { v: 1, state: s, images };
}
async function upload(gistId, payload, pass, salt, oldParts = []) {
  const sealed = await seal(payload, pass, salt);
  const parts = [];
  for (let i = 0; i < sealed.data.length; i += PART) parts.push(sealed.data.slice(i, i + PART));
  const files = { 'cockpit-meta.json': { content: JSON.stringify({ v: 1, app: 'cockpit-mp', salt, iv: sealed.iv, gz: sealed.gz, parts: parts.length, updatedAt: new Date().toISOString(), device: conf?.device || deviceName() }, null, 1) } };
  parts.forEach((p, i) => (files[`cockpit-${i}.txt`] = { content: p }));
  for (const name of oldParts) if (!(name in files)) files[name] = null; // morceaux devenus inutiles
  const names = Object.keys(files).filter((n) => files[n]);
  try {
    const g = gistId ? await gh(`/gists/${gistId}`, { method: 'PATCH', body: { files } }) : await gh('/gists', { method: 'POST', body: { description: DESC, public: false, files } });
    return { id: g.id, version: g.history?.[0]?.version || '', parts: names };
  } catch (e) {
    if (!e.partial) throw e;
    // L'envoi a été reçu mais la réponse est coupée : on retrouve le Gist et sa version.
    const id = gistId || (await findGist(conf.token));
    if (!id) throw new Error('GitHub n’a pas confirmé l’envoi : réessaie dans un instant.');
    return { id, version: await remoteVersion(id), parts: names };
  }
}
/** Dernière version du Gist, sans télécharger son contenu. */
async function remoteVersion(gistId) {
  const c = await gh(`/gists/${gistId}/commits?per_page=1`);
  return c[0]?.version || '';
}
async function digest(str) { return b64enc(await crypto.subtle.digest('SHA-256', te.encode(str))); }

// ---------- Fusion ----------
/** Fusionne deux états élément par élément d'après meta.m (modification) et meta.del (suppression). */
export function mergeStates(local, remote) {
  const lm = local.meta || { m: {}, del: {} };
  const rm = remote.meta || { m: {}, del: {} };
  const L = itemsOf(local);
  const R = itemsOf(remote);
  const out = JSON.parse(JSON.stringify(local));
  const meta = { m: {}, del: {} };
  const fromRemote = new Set();
  const keys = new Set([...L.keys(), ...R.keys(), ...Object.keys(lm.del), ...Object.keys(rm.del)]);
  const chosen = new Map();
  for (const k of keys) {
    // Événements datés : présence ici, présence en ligne, suppression ici, suppression en ligne.
    const ev = [];
    if (L.has(k)) ev.push(['L', lm.m[k] || '']);
    if (R.has(k)) ev.push(['R', rm.m[k] || '']);
    if (lm.del[k]) ev.push(['dL', lm.del[k]]);
    if (rm.del[k]) ev.push(['dR', rm.del[k]]);
    // Le plus récent gagne ; à égalité, une présence l'emporte, et ce qui est ici avant ce qui est en ligne.
    const rank = { L: 0, R: 1, dL: 2, dR: 3 };
    ev.sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : rank[a[0]] - rank[b[0]]));
    const [who, at] = ev[0];
    if (who === 'L' || who === 'R') {
      chosen.set(k, who === 'L' ? L.get(k) : R.get(k));
      if (at) meta.m[k] = at;
      if (who === 'R' && JSON.stringify(R.get(k)) !== JSON.stringify(L.get(k))) fromRemote.add(k);
    } else meta.del[k] = at;
  }
  // Reconstruction : ordre d'ici d'abord, puis les nouveautés venues d'ailleurs.
  for (const c of LISTS) {
    const ids = [...(local[c] || []).map((x) => x.id), ...(remote[c] || []).map((x) => x.id)];
    out[c] = [...new Set(ids)].filter((id) => chosen.has(`${c}:${id}`)).map((id) => chosen.get(`${c}:${id}`));
  }
  for (const c of MAPS) {
    out[c] = {};
    for (const [k, v] of chosen) if (k.startsWith(c + ':')) out[c][k.slice(c.length + 1)] = v;
  }
  for (const k of ['settings', 'goalsWeek']) if (chosen.has(k)) out[k] = chosen.get(k);
  out.meta = meta;
  return { merged: out, fromRemote };
}

// ---------- Synchronisation ----------
let running = null;
let again = false;
let timer = null;

/** Récupère, fusionne, renvoie. Une seule exécution à la fois. */
export function syncNow({ quiet = true } = {}) {
  if (!conf) return Promise.resolve();
  if (running) { again = true; return running; }
  running = (async () => {
    status.state = 'busy'; status.error = ''; emit();
    let step = 'vérification';
    try {
      // 1. Récupérer la version en ligne, seulement si l'autre appareil a envoyé du nouveau.
      let remote = null;
      let changedOnline = false;
      if (conf.gistId) {
        try {
          const v = await remoteVersion(conf.gistId);
          if (v !== conf.version) {
            step = 'téléchargement';
            remote = await fetchRemote(conf.gistId, conf.pass);
            if (!remote.meta) remote = { meta: null, payload: null, oldParts: remote.oldParts, broken: true };
            changedOnline = true;
          }
        } catch (e) {
          if (!e.gone) throw e;
          // Données en ligne effacées ou remplacées depuis l'autre appareil (mot de passe changé) :
          // on n'en recrée pas une copie avec l'ancien mot de passe, on s'arrête.
          const err = new Error('Les données en ligne ont été effacées ou remplacées depuis ton autre appareil. Réactive la synchronisation ici avec le mot de passe actuel.');
          err.stop = true;
          throw err;
        }
      }
      step = 'fusion';
      if (remote?.payload) {
        const inc = normalize(remote.payload.state).state;
        inc.meta = remote.payload.state.meta || { m: {}, del: {} };
        const { merged, fromRemote } = mergeStates(state, inc);
        // Photos des fiches venues de l'autre appareil
        for (const k of fromRemote) {
          if (!k.startsWith('mistakes:')) continue;
          const id = k.slice(9);
          for (const side of ['Front', 'Back']) {
            const img = remote.payload.images?.[`${id}:${side}`];
            img ? await imgPut(`${id}:${side}`, img) : await imgDel(`${id}:${side}`);
          }
        }
        if (fromRemote.size || JSON.stringify(merged.meta) !== JSON.stringify(state.meta)) replaceState(merged);
      }
      // 2. Envoyer, seulement s'il y a du nouveau ici (ou si la version en ligne vient de changer).
      if (remote?.meta?.salt) conf.salt = remote.meta.salt;
      conf.salt ||= b64enc(crypto.getRandomValues(new Uint8Array(16)));
      step = 'préparation de l’envoi';
      const payload = await payloadOf(state);
      const hash = await digest(JSON.stringify(payload.state) + Object.keys(payload.images).sort().join());
      if (!conf.gistId || changedOnline || hash !== conf.hash) {
        step = 'envoi';
        const up = await upload(conf.gistId, payload, conf.pass, conf.salt, remote?.oldParts || conf.parts || []);
        Object.assign(conf, { gistId: up.id, version: up.version, parts: up.parts, hash });
      }
      conf.lastSync = new Date().toISOString();
      write();
      status.state = 'ok'; status.at = conf.lastSync;
      if (!quiet) toast('Synchronisé');
    } catch (e) {
      console.error(e);
      status.state = 'error'; status.error = `${e.message || e} (étape : ${step})`;
      if (e.stop) { conf = null; write(); status.state = 'off'; toast(e.message); }
      if (!quiet) alert('Synchronisation impossible : ' + status.error);
    } finally {
      running = null;
      emit();
      if (again) { again = false; schedule(2000); }
    }
  })();
  return running;
}

function schedule(ms = 15000) {
  if (!conf) return;
  clearTimeout(timer);
  timer = setTimeout(() => syncNow(), ms);
}

/** Active la synchronisation sur cet appareil ; rejoint les données en ligne si elles existent déjà. */
export async function enableSync(token, pass, { reset = false } = {}) {
  token = token.trim();
  if (!token) throw new Error('Colle ton jeton GitHub.');
  if ((pass || '').length < 8) throw new Error('Choisis un mot de passe d’au moins 8 caractères.');
  let gistId;
  try { gistId = await findGist(token); } catch (e) { throw new Error(`${e.message} (étape : recherche des données en ligne)`); }
  if (reset && gistId) {
    // Mot de passe oublié : on efface la copie en ligne, les données de l'appareil restent.
    try { await gh(`/gists/${gistId}`, { method: 'DELETE', token }); } catch (e) { if (!e.gone) throw new Error(`${e.message} (étape : effacement des données en ligne)`); }
    gistId = null;
  }
  if (gistId) {
    // Vérifie le mot de passe avant d'enregistrer quoi que ce soit.
    conf = { token, pass, gistId, device: deviceName() };
    try { await fetchRemote(gistId, pass); } catch (e) { conf = null; write(); throw new Error(`${e.message} (étape : lecture des données en ligne)`); }
  } else {
    conf = { token, pass, gistId: null, device: deviceName() };
  }
  write();
  await syncNow();
  if (status.state === 'error') {
    const msg = status.error;
    disableSync();
    throw new Error(msg);
  }
  return { joined: !!gistId };
}

export function disableSync() {
  conf = null;
  write();
  status.state = 'off'; status.error = '';
  emit();
}

/** Supprime les données en ligne (les données des appareils restent). */
export async function deleteRemote() {
  if (conf?.gistId) await gh(`/gists/${conf.gistId}`, { method: 'DELETE' });
  disableSync();
}

// Déclencheurs : à l'ouverture, au retour sur l'app, après chaque modification, et toutes les 5 minutes.
onSave(({ remote }) => { if (!remote) schedule(); });
document.addEventListener('visibilitychange', () => {
  if (!conf) return;
  if (document.visibilityState === 'visible') syncNow();
  else if (timer) { clearTimeout(timer); timer = null; syncNow(); } // envoie les dernières modifications avant de partir
});
setInterval(() => { if (conf && document.visibilityState === 'visible') syncNow(); }, 5 * 60e3);
if (conf) setTimeout(() => syncNow(), 500);

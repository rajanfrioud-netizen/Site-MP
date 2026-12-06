import { state, save, importData, exportData, reset, counts } from '../store.js';
import { h, icon, today, fmtDate, fmtRel, toast, APP_VERSION } from '../util.js';
import { sendToWidget, copyScript, SCRIPT_URL } from '../widget.js';
import { syncConfig, syncStatus, onStatus, enableSync, disableSync, deleteRemote, syncNow } from '../sync.js';

export async function downloadBackup(withFiles = false) {
  if (withFiles) toast('Préparation de la sauvegarde avec les polycopiés…');
  const data = await exportData({ withFiles });
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  h('a', { href: URL.createObjectURL(blob), download: `Cockpit_MP_${today()}${withFiles ? '_avec_polys' : ''}.json` }).click();
  state.lastBackup = today();
  save({ touch: false });
  toast('Sauvegarde téléchargée');
}

/** Lit un fichier de sauvegarde et remplace les données. */
export async function importFile(f, after) {
  if (!f) return;
  toast('Lecture de la sauvegarde…');
  let raw;
  try {
    const text = (await f.text()).replace(/^\uFEFF/, '');
    raw = JSON.parse(text);
  } catch {
    alert(`« ${f.name} » n’est pas un fichier JSON lisible. Choisis le fichier exporté par le cockpit (par exemple MPSI_Cockpit_2026-11-12.json).`);
    return;
  }
  try {
    const c = counts();
    if ((c.ds || c.kholles || c.mistakes || c.tasks) && !confirm('Remplacer toutes les données actuelles par celles du fichier ?')) return;
    const r = await importData(raw);
    toast(`Importé : ${r.ds} DS, ${r.kholles} khôlles, ${r.mistakes} fiches (${r.images} photos), ${r.tasks} tâches${r.files ? `, ${r.files} polycopiés` : ''}`);
    if (r.imagesLost) alert(`${r.imagesLost} photo(s) n’ont pas pu être enregistrées : ce navigateur bloque le stockage (navigation privée ?). Le reste est importé.`);
    after?.();
  } catch (e) {
    alert('Import impossible : ' + (e.message || e));
  }
}

// Le sélecteur de fichier doit rester dans la page : Safari ignore un champ détaché
// et ne déclenche jamais « change ».
let picker;
export function importPicker(after) {
  picker?.remove();
  picker = h('input', { type: 'file', 'aria-hidden': 'true', tabindex: '-1', style: { position: 'fixed', left: '-1000px', top: '0', opacity: '0' } });
  picker.addEventListener('change', () => {
    const f = picker.files && picker.files[0];
    picker.value = '';
    importFile(f, after);
  });
  document.body.append(picker);
  picker.click();
}

/** Accepte aussi un fichier glissé-déposé sur la page. */
export function enableDrop(after) {
  if (enableDrop.done) return;
  enableDrop.done = true;
  window.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    const f = e.dataTransfer?.files?.[0];
    if (!f || location.hash.startsWith('#/polys')) return;
    e.preventDefault();
    importFile(f, after);
  });
}

export function applyTheme() {
  const t = state.settings.theme;
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

export function reglages(root, _sub, rerender) {
  const s = state.settings;
  const field = (label, key, type = 'text', hint) => h('label.field', h('span', label),
    h('input', { type, value: s[key] ?? '', onchange: (e) => { s[key] = type === 'number' ? Math.max(1, +e.target.value || 1) : e.target.value; save({ touch: false, silent: true }); } }),
    hint && h('small', hint));
  const c = counts();

  root.append(h('header.page-head', h('h1', 'Réglages')),
    h('section.card', h('h2', 'Profil'), h('div.form',
      field('Prénom', 'name'), field('Classe', 'classe'), field('Lycée', 'lycee'),
      field('Concours visé', 'concoursName'), field('Premier jour des écrits', 'concoursDate', 'date', 'Vérifie la date sur le site du concours'),
      field('Début de la préparation', 'anneeDebut', 'date'),
      field('Fiches d’erreur par séance', 'reviewLimit', 'number', '20 par jour résorbent un retard sans y passer la soirée'))),

    h('section.card', h('h2', 'Apparence'),
      h('div.seg', [['auto', 'Automatique'], ['light', 'Clair'], ['dark', 'Sombre']].map(([v, l]) =>
        h('button' + (s.theme === v ? '.on' : ''), { onclick: () => { s.theme = v; applyTheme(); save({ touch: false }); } }, l)))),

    syncCard(rerender),

    h('section.card', h('h2', 'Sauvegarde'),
      h('p.muted', `${c.ds} DS · ${c.kholles} khôlles · ${c.mistakes} fiches d’erreur · ${c.tasks} tâches. ${syncConfig() ? 'Tout est stocké sur cet appareil, et copié chiffré dans ton Gist privé pour la synchronisation.' : 'Tout est stocké dans ce navigateur, sur cet appareil uniquement : rien n’est envoyé sur Internet.'}`),
      h('p.muted', state.lastBackup ? `Dernière sauvegarde : ${fmtDate(state.lastBackup, { year: true })}.` : 'Aucune sauvegarde faite depuis ce site.'),
      h('div.row',
        h('button.btn.primary', { onclick: () => downloadBackup() }, icon('download', 16), 'Exporter mes données'),
        h('button.btn', { onclick: () => downloadBackup(true), title: 'Inclut les fichiers de l’onglet Polycopiés : fichier plus lourd' }, icon('download', 16), 'Exporter avec les polycopiés'),
        h('button.btn', { onclick: () => importPicker(rerender) }, icon('upload', 16), 'Importer une sauvegarde')),
      h('p.muted', 'L’import accepte les fichiers de ce site et ceux de l’ancien « MPSI Cockpit ». Pour passer de l’ordinateur à l’iPad : exporte ici, importe là-bas.')),

    h('section.card', h('h2', 'Installer sur l’iPad ou le téléphone'),
      h('p.muted', 'Dans Safari : bouton Partager, puis « Sur l’écran d’accueil ». Le site s’ouvre alors comme une application et fonctionne sans connexion.')),

    h('section.card', h('h2', 'Widgets sur l’iPad'),
      h('p.muted', 'Un site ne peut pas créer de widget lui-même. L’app gratuite Scriptable sert d’intermédiaire : elle affiche le compte à rebours, les fiches à revoir et les prochains DS et khôlles sur l’écran d’accueil et l’écran verrouillé.'),
      h('ol.steps-list',
        h('li', 'Installe ', h('a', { href: 'https://apps.apple.com/app/scriptable/id1405459188', target: '_blank', rel: 'noopener' }, 'Scriptable'), ' depuis l’App Store.'),
        h('li', h('button.btn.small', { onclick: copyScript }, 'Copier le script du widget'), ' puis, dans Scriptable : + en haut à droite, colle, et nomme le script « Cockpit MP ». ', h('a', { href: SCRIPT_URL, target: '_blank' }, 'Voir le code')),
        h('li', h('button.btn.small.primary', { onclick: sendToWidget }, 'Envoyer mes données au widget'), ' puis « Enregistrer dans Fichiers » → iCloud Drive → dossier Scriptable. Remplace l’ancien fichier.'),
        h('li', 'Ajoute le widget : appui long sur l’écran d’accueil (ou sur l’écran verrouillé → Personnaliser) → + → Scriptable → choisis la taille → touche le widget → Script : « Cockpit MP ».')),
      h('p.muted', s.widgetSync ? `Données envoyées ${fmtRel(s.widgetSync)}. Le widget recalcule chaque jour le compte à rebours et les fiches dues ; renvoie les données après avoir ajouté des DS, des khôlles ou des tâches.` : 'Aucune donnée envoyée pour l’instant.')),

    h('section.card', h('h2', 'Activité en direct pour le chrono'),
      h('p.muted', 'Le minuteur de l’app Horloge, lui, s’affiche en Activité en direct sur l’écran verrouillé. Un Raccourci permet au bouton Démarrer du site de le lancer en même temps.'),
      h('ol.steps-list',
        h('li', 'App Raccourcis → + → Ajouter une action → « Démarrer le minuteur ».'),
        h('li', 'Touche la durée, choisis la variable « Entrée du raccourci » et l’unité « minutes ».'),
        h('li', 'Nomme le raccourci exactement : ', h('b', s.shortcutName || 'Chrono MP'), '.'),
        h('li', 'Dans la page Chrono, coche « Lancer aussi le minuteur de l’Horloge ».')),
      field('Nom du raccourci', 'shortcutName', 'text', 'À changer seulement si tu l’as nommé autrement'),
      h('p.muted', 'Le site bascule un instant dans Raccourcis : reviens avec le lien en haut à gauche de l’écran. Le minuteur de l’Horloge est indépendant : mettre le chrono du site en pause ne le met pas en pause.')),

    h('section.card', h('h2', 'Version du site'),
      h('p', h('b', APP_VERSION)),
      h('p.muted', 'Si une nouveauté n’apparaît pas, force la mise à jour : le site se recharge depuis GitHub. Tes données ne sont pas touchées.'),
      h('button.btn', { onclick: forceUpdate }, 'Forcer la mise à jour')),

    h('section.card', h('h2.bad', 'Zone dangereuse'),
      h('button.btn.danger', { onclick: async () => {
        if (!confirm('Effacer toutes les données de cet appareil ? Exporte d’abord une sauvegarde.')) return;
        if (!confirm('Dernière confirmation : tout sera supprimé.')) return;
        await reset();
        location.hash = '#/';
        location.reload();
      } }, icon('trash', 16), 'Tout effacer')));
}

// ---------- Synchronisation iPhone ↔ iPad ----------
let offStatus;
const TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=Cockpit%20MP%20sync';
export function statusText(st = syncStatus()) {
  if (st.state === 'off') return 'Désactivée';
  if (st.state === 'busy') return 'Synchronisation en cours…';
  if (st.state === 'error') return 'Erreur : ' + st.error;
  if (!st.at) return 'Activée';
  const min = Math.round((Date.now() - Date.parse(st.at)) / 6e4);
  return `À jour · ${min < 1 ? 'à l’instant' : min < 60 ? `il y a ${min} min` : `le ${fmtDate(st.at.slice(0, 10))} à ${st.at.slice(11, 16).replace(':', ' h ')} UTC`}`;
}
function syncCard(rerender) {
  offStatus?.();
  const conf = syncConfig();
  const card = h('section.card', h('h2', 'Synchroniser iPhone et iPad'));
  if (!conf) {
    const token = h('input', { type: 'password', autocomplete: 'off', placeholder: 'ghp_…', 'aria-label': 'Jeton GitHub' });
    // autocomplete « off » : sinon Safari propose (et peut remplir) un mot de passe fort du trousseau.
    const pass = h('input', { type: 'password', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: false, placeholder: '8 caractères minimum', 'aria-label': 'Mot de passe de synchronisation' });
    const show = h('button.btn.small', { type: 'button', onclick: () => { const v = pass.type === 'password'; pass.type = v ? 'text' : 'password'; show.textContent = v ? 'Masquer' : 'Afficher'; } }, 'Afficher');
    const reset = h('button.btn.small.danger', { hidden: true, onclick: async () => {
      if (!confirm('Effacer les données en ligne et repartir avec ce nouveau mot de passe ?\n\nLes données de cet appareil ne sont pas touchées. Sur ton autre appareil, il faudra entrer ce nouveau mot de passe.')) return;
      reset.disabled = true;
      try {
        await enableSync(token.value, pass.value, { reset: true });
        toast('Synchronisation activée avec le nouveau mot de passe');
        rerender();
      } catch (e) { alert(e.message || e); reset.disabled = false; }
    } }, 'Mot de passe oublié : effacer les données en ligne et repartir avec celui-ci');
    const btn = h('button.btn.primary', { onclick: async () => {
      btn.disabled = true; btn.textContent = 'Connexion…';
      try {
        const r = await enableSync(token.value, pass.value);
        toast(r.joined ? 'Appareil relié : tes données sont fusionnées' : 'Synchronisation activée');
        rerender();
      } catch (e) {
        alert(e.message || e);
        btn.disabled = false; btn.textContent = 'Activer la synchronisation';
        if (/Mot de passe incorrect/.test(e.message || '')) reset.hidden = false;
      }
    } }, 'Activer la synchronisation');
    card.append(
      h('p.muted', 'Tes données passent par un Gist GitHub secret, chiffrées sur l’appareil avec ton mot de passe avant d’être envoyées : GitHub et toute autre personne ne voient qu’une suite de caractères illisibles. Seuls les appareils qui ont ton jeton ET ton mot de passe peuvent les lire. Ensuite, tout est automatique : à l’ouverture, après chaque modification, toutes les 5 minutes.'),
      h('ol.steps-list',
        h('li', h('a', { href: TOKEN_URL, target: '_blank', rel: 'noopener' }, 'Crée un jeton GitHub'), ' : la case « gist » est déjà cochée, ne coche rien d’autre. Choisis une expiration (« No expiration » ou un an), puis « Generate token » et copie le jeton.'),
        h('li', 'Colle-le ici et choisis un mot de passe de synchronisation (pas celui de GitHub) :',
          h('div.form.sync-form', h('label.field', h('span', 'Jeton GitHub'), token), h('label.field', h('span', 'Mot de passe de synchronisation'), h('span.pass-row', pass, show))), h('div.row', btn, reset)),
        h('li', 'Sur ton autre appareil, ouvre le site, viens ici et entre le même jeton et le même mot de passe : il retrouve et fusionne tes données.')),
      h('p.note', 'Garde le mot de passe quelque part (trousseau iCloud par exemple) : sans lui, les données en ligne sont illisibles. Tes données restent de toute façon sur chaque appareil. Les fichiers des polycopiés ne sont pas synchronisés (trop lourds), seule leur liste l’est.'));
    return card;
  }
  const line = h('p', h('b', statusText()));
  offStatus = onStatus(() => line.replaceChildren(h('b', statusText())));
  card.append(
    line,
    h('p.muted', `Cet appareil : ${conf.device}. La synchronisation se fait à l’ouverture, après chaque modification et toutes les 5 minutes. Les fichiers des polycopiés ne sont pas synchronisés, seule leur liste l’est.`),
    h('div.row',
      h('button.btn.primary', { onclick: () => syncNow({ quiet: false }) }, 'Synchroniser maintenant'),
      h('button.btn', { onclick: () => { if (confirm('Arrêter la synchronisation sur cet appareil ? Ses données restent, et l’autre appareil continue de fonctionner.')) { disableSync(); rerender(); } } }, 'Désactiver sur cet appareil'),
      h('button.btn.danger', { onclick: async () => {
        if (!confirm('Supprimer les données en ligne ? Les données de tes appareils restent, mais la synchronisation s’arrête : il faudra la réactiver sur chacun.')) return;
        try { await deleteRemote(); toast('Données en ligne supprimées'); rerender(); } catch (e) { alert(e.message || e); }
      } }, 'Supprimer les données en ligne')));
  return card;
}

/** Vide le cache du site (pas les données) et recharge la dernière version. */
async function forceUpdate() {
  try {
    for (const r of (await navigator.serviceWorker?.getRegistrations?.()) || []) await r.unregister();
    for (const k of (await caches?.keys?.()) || []) await caches.delete(k);
  } catch { /* rien */ }
  location.replace(location.pathname + '?maj=' + Date.now() + location.hash);
}

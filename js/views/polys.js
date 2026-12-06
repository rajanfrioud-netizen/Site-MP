// Polycopiés : les fichiers de cours rangés par chapitre (stockés sur l'appareil, IndexedDB).
import { state, save, fileGet, filePut, fileDel } from '../store.js';
import { h, icon, today, fmtDate, subj, uid, formModal, modal, toast, empty } from '../util.js';
import { PROGRAMME, COURS_MATHS } from '../data.js';

const SUBJECTS = ['Mathématiques', 'Physique-Chimie', 'Sciences Industrielles', 'Informatique', 'Français-Philosophie', 'Anglais', 'TIPE'];
let current = 'Mathématiques';
let hideEmpty = false;
let q = '';

const fmtSize = (b) => (b == null ? '' : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} Ko` : `${(b / 1024 / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo`);
const kindIcon = (f) => (f.kind === 'link' ? 'link' : 'file');
const ext = (name) => (name.match(/\.([a-z0-9]{1,5})$/i)?.[1] || '').toUpperCase();

/** Chapitres d'une matière, groupés : cours du professeur en maths, programme officiel ailleurs. */
function chaptersOf(subject) {
  const groups = [];
  if (subject === 'Mathématiques') groups.push({ name: 'Cours de maths (ordre du poly du professeur)', chapters: COURS_MATHS });
  else {
    const p = PROGRAMME.find((x) => x.subject === subject);
    for (const b of p?.blocks || []) groups.push({ name: b.name, chapters: b.chapters });
  }
  const mine = state.polyChapters.filter((c) => c.subject === subject);
  groups.push({ name: 'Mes chapitres', custom: true, chapters: mine });
  return groups;
}

async function addFiles(chapterId, files) {
  if (!files?.length) return;
  navigator.storage?.persist?.().catch(() => {}); // évite que le navigateur efface les fichiers
  let n = 0;
  for (const file of files) {
    try {
      const id = uid('pf');
      await filePut(id, { type: file.type || '', data: await file.arrayBuffer() });
      (state.polys[chapterId] ||= []).push({ id, kind: 'file', name: file.name, type: file.type || '', size: file.size, added: today() });
      n++;
    } catch (e) {
      console.error(e);
      alert(`« ${file.name} » n’a pas pu être enregistré : le stockage de l’appareil est peut-être plein.`);
    }
  }
  save();
  if (n) toast(`${n} fichier${n > 1 ? 's' : ''} ajouté${n > 1 ? 's' : ''}`);
}

function addLink(chapterId) {
  formModal('Ajouter un lien', [
    { name: 'name', label: 'Nom', required: true, placeholder: 'Poly sur Cahier de prépa' },
    { name: 'url', label: 'Adresse', type: 'url', required: true, placeholder: 'https://…' },
  ], (v) => {
    (state.polys[chapterId] ||= []).push({ id: uid('pl'), kind: 'link', name: v.name, url: v.url, added: today() });
    save();
  }, { submitLabel: 'Ajouter' });
}

function rename(chapterId, f) {
  formModal('Renommer', [{ name: 'name', label: 'Nom', value: f.name, required: true }], (v) => { f.name = v.name; save(); }, {
    onDelete: () => remove(chapterId, f),
  });
}

function remove(chapterId, f) {
  if (f.kind === 'file') fileDel(f.id).catch(() => {});
  state.polys[chapterId] = (state.polys[chapterId] || []).filter((x) => x !== f);
  if (!state.polys[chapterId].length) delete state.polys[chapterId];
  save();
}

/** Ouvre un fichier : aperçu dans la page, nouvel onglet, ou partage (iPad : « Ouvrir dans GoodNotes », Fichiers…). */
async function open(f) {
  if (f.kind === 'link') return window.open(f.url, '_blank', 'noopener');
  const v = await fileGet(f.id).catch(() => null);
  if (!v) return alert('Ce fichier n’est pas sur cet appareil. Il a été ajouté ailleurs : importe une sauvegarde « avec les polycopiés ».');
  const blob = new Blob([v.data], { type: v.type || f.type || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const file = new File([blob], f.name, { type: blob.type });
  const isImg = blob.type.startsWith('image/');
  const isPdf = blob.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  const m = modal(f.name, h('div.viewer',
    isImg ? h('img.full', { src: url, alt: f.name }) : isPdf ? h('iframe.pdf', { src: url, title: f.name }) : h('p.muted', 'Pas d’aperçu pour ce type de fichier.'),
    h('div.row',
      h('a.btn.primary', { href: url, target: '_blank', rel: 'noopener' }, 'Ouvrir dans un onglet'),
      navigator.canShare?.({ files: [file] }) ? h('button.btn', { onclick: () => navigator.share({ files: [file] }).catch(() => {}) }, icon('upload', 16), 'Partager / ouvrir avec…') : null,
      h('a.btn', { href: url, download: f.name }, icon('download', 16), 'Télécharger'))), { wide: true });
  m.dlg.addEventListener('close', () => setTimeout(() => URL.revokeObjectURL(url), 1000));
}

function addChapter(subject) {
  formModal('Ajouter un chapitre', [{ name: 'title', label: 'Intitulé', required: true, placeholder: 'Feuille de méthodes, TD 7…' }], (v) => {
    state.polyChapters.push({ id: uid('pc'), subject, title: v.title });
    save();
  }, { submitLabel: 'Ajouter' });
}

export function polys(root, _sub, rerender) {
  const all = Object.values(state.polys).flat();
  const files = all.filter((f) => f.kind === 'file');
  const total = files.reduce((a, f) => a + (f.size || 0), 0);
  const usage = h('span.muted');
  navigator.storage?.estimate?.().then((e) => { if (e?.quota) usage.textContent = ` · ${fmtSize(e.usage)} utilisés sur ${fmtSize(e.quota)} disponibles`; }).catch(() => {});

  root.append(h('header.page-head', h('h1', 'Polycopiés'),
    h('button.btn', { onclick: () => addChapter(current) }, icon('plus', 16), 'Chapitre')),
  h('p.muted', `${files.length} fichier${files.length > 1 ? 's' : ''} (${fmtSize(total) || '0 Ko'}) et ${all.length - files.length} lien${all.length - files.length > 1 ? 's' : ''}`, usage),
  h('p.note', 'Les fichiers restent sur cet appareil et s’ouvrent sans connexion. Ils ne sont ni dans la sauvegarde habituelle ni dans la synchronisation (seule leur liste l’est) : utilise « Exporter avec les polycopiés » (Réglages) pour les copier sur un autre appareil. Sur ordinateur, tu peux glisser un fichier sur un chapitre.'));

  const chip = (label, on, fn) => h('button.chip' + (on ? '.on' : ''), { onclick: () => { fn(); rerender(); } }, label);
  const search = h('input', { type: 'search', placeholder: 'Chercher un fichier…', value: q, 'aria-label': 'Chercher un fichier' });
  search.addEventListener('change', () => { q = search.value.trim().toLowerCase(); rerender(); });
  root.append(h('div.filters',
    SUBJECTS.map((s) => {
      const n = chaptersOf(s).flatMap((g) => g.chapters).reduce((a, c) => a + (state.polys[c.id]?.length || 0), 0);
      return chip(`${subj(s).short}${n ? ` (${n})` : ''}`, current === s, () => (current = s));
    }),
    chip('Masquer les chapitres vides', hideEmpty, () => (hideEmpty = !hideEmpty)),
    search));

  // Recherche : résultats dans toutes les matières
  if (q) {
    const hits = [];
    for (const s of SUBJECTS) for (const g of chaptersOf(s)) for (const c of g.chapters) {
      for (const f of state.polys[c.id] || []) if (f.name.toLowerCase().includes(q) || c.title.toLowerCase().includes(q)) hits.push({ c, f, s });
    }
    root.append(h('section.card', h('h2', `${hits.length} résultat${hits.length > 1 ? 's' : ''} pour « ${q} »`),
      hits.length ? hits.map(({ c, f, s }) => fileRow(c.id, f, `${subj(s).short} · ${c.title}`)) : h('p.muted', 'Aucun fichier ne correspond.')));
    return;
  }

  for (const g of chaptersOf(current)) {
    const chs = g.chapters.filter((c) => !hideEmpty || state.polys[c.id]?.length);
    if (!chs.length && !g.custom) continue;
    const card = h('section.card.polys', h('header.card-head', h('h2', g.name),
      g.custom ? h('button.btn.small', { onclick: () => addChapter(current) }, icon('plus', 14), 'Chapitre') : null));
    if (!chs.length) card.append(h('p.muted', 'Ajoute ici un chapitre absent de la liste : feuille de méthodes, TP, fiche personnelle…'));
    for (const c of chs) card.append(chapterRow(c, g.custom));
    root.append(card);
  }
  if (hideEmpty && !chaptersOf(current).some((g) => g.chapters.some((c) => state.polys[c.id]?.length))) {
    root.append(empty('Aucun polycopié dans cette matière pour l’instant.'));
  }
}

function chapterRow(c, custom) {
  const list = state.polys[c.id] || [];
  const input = h('input', { type: 'file', multiple: true, hidden: true, onchange: (e) => { addFiles(c.id, [...e.target.files]); e.target.value = ''; } });
  const row = h('div.poly-chapter',
    h('div.poly-head',
      h('div.poly-title', h('b', c.title), list.length ? h('small.muted', `${list.length} document${list.length > 1 ? 's' : ''}`) : null),
      h('label.btn.small', icon('plus', 14), 'Fichier', input),
      h('button.btn.small', { onclick: () => addLink(c.id), title: 'Ajouter un lien (Cahier de prépa, Drive…)' }, icon('link', 14), 'Lien'),
      custom ? h('button.icon-btn', { 'aria-label': 'Supprimer le chapitre', onclick: () => {
        if (list.length && !confirm('Supprimer ce chapitre et ses documents ?')) return;
        list.forEach((f) => f.kind === 'file' && fileDel(f.id).catch(() => {}));
        delete state.polys[c.id];
        state.polyChapters = state.polyChapters.filter((x) => x.id !== c.id);
        save();
      } }, icon('trash', 15)) : null),
    list.map((f) => fileRow(c.id, f)));
  // Glisser-déposer sur le chapitre (ordinateur)
  row.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); e.stopPropagation(); row.classList.add('drop'); } });
  row.addEventListener('dragleave', () => row.classList.remove('drop'));
  row.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); row.classList.remove('drop'); addFiles(c.id, [...(e.dataTransfer?.files || [])]); });
  return row;
}

function fileRow(chapterId, f, context) {
  return h('div.poly-file',
    h('button.poly-open', { onclick: () => open(f) },
      h('span.poly-ic', icon(kindIcon(f), 18)),
      h('span.poly-name', h('b', f.name), h('small.muted', [context, f.kind === 'link' ? new URL(f.url, location.href).host : [ext(f.name), fmtSize(f.size)].filter(Boolean).join(' · '), f.added && `ajouté ${fmtDate(f.added)}`].filter(Boolean).join(' · ')))),
    h('button.icon-btn', { 'aria-label': 'Renommer ou supprimer', onclick: () => rename(chapterId, f) }, icon('edit', 15)));
}

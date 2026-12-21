// Synchronise une page calendrier-resultats de lequipe.fr vers la table
// calendrier_officiel de Supabase.
//
// Sécurité : DRY_RUN=true par défaut — logue ce qui serait fait sans rien
// écrire. Il faut positionner explicitement DRY_RUN=false pour écrire
// réellement en base (nécessite SUPABASE_SERVICE_ROLE_KEY).
//
// calendrier_officiel n'a pas de colonne de score (c'est juste le calendrier
// des rencontres, pas les résultats) : equipe_domicile, equipe_exterieur,
// date_match, division, saison.
import * as cheerio from 'cheerio';
import { createClient } from '@supabase/supabase-js';

const targetUrl = process.env.TARGET_URL;
const dryRun = process.env.DRY_RUN !== 'false';
const supabaseUrl = process.env.SUPABASE_URL || 'https://migarohddystlyhuoxfg.supabase.co';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!targetUrl) {
  console.error('TARGET_URL manquant.');
  process.exit(1);
}
if (!dryRun && !supabaseKey) {
  console.error('SUPABASE_SERVICE_ROLE_KEY manquant (requis hors DRY_RUN).');
  process.exit(1);
}

console.log(`Mode : ${dryRun ? 'DRY RUN (aucune écriture)' : 'ÉCRITURE RÉELLE'}`);

// Les journées éloignées de la date du jour affichent le mois abrégé
// ("samedi 19 sept.") plutôt qu'en toutes lettres ("16 mai") — sans ces
// clés abrégées, calculerDateMatch échoue silencieusement (mois
// introuvable) et la journée entière est ignorée, constaté en pratique
// sur le rattrapage calendrier (23 journées sur 34 échouaient ainsi).
const MOIS_FR = {
  janvier: 1, janv: 1,
  février: 2, fevr: 2, févr: 2,
  mars: 3,
  avril: 4, avr: 4,
  mai: 5,
  juin: 6,
  juillet: 7, juil: 7,
  août: 8, aout: 8,
  septembre: 9, sept: 9,
  octobre: 10, oct: 10,
  novembre: 11, nov: 11,
  décembre: 12, decembre: 12, dec: 12, déc: 12,
};

function calculerDateMatch(dateTexte, saison) {
  // dateTexte ex: "samedi 16 mai." — saison ex: "2025-2026"
  if (!dateTexte || !saison) return null;
  const m = dateTexte.match(/(\d{1,2})\s+([a-zéû]+)/i);
  if (!m) return null;
  const jour = parseInt(m[1], 10);
  const mois = MOIS_FR[m[2].toLowerCase()];
  if (!mois) return null;
  const [anneeDebut, anneeFin] = saison.split('-').map(Number);
  // Saison d'août à juin/juillet : juillet-décembre -> 1re année, sinon 2e.
  const annee = mois >= 7 ? anneeDebut : anneeFin;
  return `${annee}-${String(mois).padStart(2, '0')}-${String(jour).padStart(2, '0')}`;
}

function mapDivision(competitionLabel) {
  if (!competitionLabel) return null;
  const s = competitionLabel.toLowerCase();
  if (s.includes('national 1')) return 'N1';
  if (s.includes('national 2')) return 'N2';
  // lequipe.fr a sa propre page "Ligue 3" (/Football/ligue-3/...), à jour
  // pour la saison en cours — l'ancienne page bare "National" (/Football/
  // national/...) qu'on utilisait comme repli n'est elle plus mise à jour.
  if (s.includes('ligue 3')) return 'Ligue 3';
  if (s.includes('national')) return 'Ligue 3';
  return null;
}

function extraireGroupe(competitionLabel) {
  // "National 2 groupe a" -> "A" — calendrier_officiel a une colonne
  // "groupe" obligatoire (découvert via une erreur d'insertion réelle,
  // absente des lectures faites ailleurs dans l'app). Ligue 3 n'a qu'un
  // seul groupe national (pas de "groupe X" dans son libellé) : on retombe
  // sur "Unique" par défaut plutôt que d'échouer — doit rester identique à
  // la valeur déjà utilisée par le calendrier Ligue 3 chargé en base
  // (sinon même match inséré deux fois avec un groupe différent, invisible
  // pour nettoyer-doublons-calendrier.js qui groupe par date+division+
  // groupe+saison — constaté en pratique le 07/08 sur SM Caen-Valenciennes).
  if (!competitionLabel) return null;
  const m = competitionLabel.match(/groupe\s+([a-z0-9]+)/i);
  if (m) return m[1].toUpperCase();
  return competitionLabel.toLowerCase().includes('ligue 3') ? 'Unique' : null;
}

// Rapprochement flou des noms de club — une égalité stricte manque les
// lignes déjà présentes sous un autre format (ex: table alimentée à
// l'origine avec des noms officiels longs "US CHANTILLY", alors que
// lequipe.fr affiche des noms courts "Chantilly") : constaté en pratique,
// ça provoquait une réinsertion en double à chaque exécution du cron.
//
// Copie fidèle de la logique canonique (footlight-modifier-profil.html et
// al.) — la version précédente de ce fichier utilisait un rapprochement
// bien plus simple (mots génériques + sous-ensemble strict, sans les
// remplacements st/ste/briochin/bayonnais/vfc/sbfc... ni les synonymes
// complets QRM/ASTDV/Alençon...), ce qui la rendait bien plus permissive à
// rater un match déjà présent sous un nom différent ("Stade Briochin" vs
// "Saint-Brieuc", "Aviron Bayonnais FC" vs "Bayonne", etc.) : constaté en
// pratique, ça faisait réinsérer une ligne "orpheline" à chaque exécution
// du cron dès que lequipe.fr affichait un nom court non couvert par cette
// version simplifiée, créant les mêmes ambiguïtés que
// nettoyer-ambiguites-n1.js corrige après coup pour National 1.
function normalizeName(s) {
  return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
}
function normalizeClub(s) {
  return normalizeName(s).replace(/[.'/-]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\s\d{1,2}$/, '');
}
// Mots génériques globaux — élargie suite à 32 lignes calendrier_officiel N2
// dupliquées (id 3100-3465) créées par ce script en écriture réelle
// quotidienne (cron sync-lequipe-scheduled.yml) : pour ~12 clubs distincts,
// le nom officiel porte un qualificatif (acronyme, région, département) que
// lequipe.fr omet entièrement dans son nom court, ce qui fait échouer le
// sous-ensemble de mots même après retrait des mots génériques existants
// (ex: "Losc Lille 2" vs "Lille B" — "losc" ne se retrouve nulle part côté
// lequipe.fr). Comme "olympique"/"athletic"/"stade" etc. déjà traités en
// générique bien qu'ils fassent partie du nom officiel, ces qualificatifs
// suivent la même logique — le risque de collision entre deux clubs
// distincts par la seule présence d'un de ces mots est nul en pratique
// (chaque club reste distingué par son nom de ville, seul mot réellement
// significatif conservé après filtrage).
const CLUB_MOTS_GENERIQUES = new Set([
  'fc', 'ofc', 'afc', 'asc', 'ac', 'sc', 'csc', 'cs', 'us', 'uso', 'as', 'sa', 'sas',
  'sr', 'srfa', 'ol', 'om', 'rc',
  'fco', 'osc', 'sco', 'ent', 'entente', 'athletic', 'olympique', 'football', 'club',
  'sporting', 'racing', 'stade',
  'sur', 'sous', 'en', 'la', 'le', 'les', 'de', 'du', 'des',
  // Qualificatifs club-spécifiques omis par lequipe.fr (voir commentaire ci-dessus).
  'af', 'aj', 'd', 'may', 'losc', 'lorraine', 'montb', 'alsace', 'hsc', 'berri',
]);
// Reste d'apostrophe ("D'Annecy" -> "d annecy" -> mot isolé "d") et codes
// départementaux accolés au nom de ville ("Versailles 78", "Orléans 45") :
// aucun des deux n'aide jamais à distinguer deux clubs différents dans ce
// jeu de données (le département est une métadonnée, pas une identité), et
// le retrait existant ne traite que LE DERNIER groupe de 1-2 chiffres (le
// suffixe d'équipe réserve "1"/"2"), pas un code écrit avant lui.
const CLUB_MOTS_REMPLACEMENT = {
  st: 'saint', ste: 'sainte', gd: 'grand', philibert: 'philbert',
  virois: 'vire', bayonnais: 'bayonne', briochin: 'brieuc', vfc: 'vendee', sbfc: 'beaucairois',
  alenconnaise: 'alencon', raph: 'raphael',
};
const CLUB_SYNONYMES_COMPLETS = {
  qrm: { mots: ['quevilly', 'rouen', 'metropole'], elargi: false },
  astdv: { mots: ['touques', 'deauville', 'trouville', 'villers'], elargi: true },
  alencon: { mots: ['alenconnaise', '61'], elargi: true },
  'anne sainte vertou': { mots: ['ussa'], elargi: true },
  'sables vf': { mots: ['sable', 'vendee'], elargi: false },
  'sable vendee': { mots: ['sable', 'vendee'], elargi: false },
  'sables vendee': { mots: ['sable', 'vendee'], elargi: false },
  'bourgoin j': { mots: ['jallieu'], elargi: true },
  'romorantin so': { mots: ['sologne'], elargi: true },
  // Locminé/Angoulême/Tarbes/Chateaubriant/Grand Ouest Lyonnais : calendrier_officiel
  // utilise des abréviations non reconnues par CLUB_MOTS_REMPLACEMENT pour ces
  // clubs précis (constaté en pratique : joueurs bloqués à 1-3 matchs alors que
  // le calendrier complet existe sous ce nom abrégé).
  'co locmine saint': { mots: ['colomban', 'locmine', 'saint'], elargi: false },
  'angouleme chte': { mots: ['angouleme', 'charente'], elargi: false },
  'pf tarbes': { mots: ['pyrenees', 'tarbes'], elargi: false },
  'chateaubriant volt': { mots: ['voltigeurs', 'chateaubriant'], elargi: false },
  'associat grand ouest': { mots: ['grand', 'ouest', 'association', 'lyonnaise'], elargi: false },
  // "GFC Ajaccio" (lequipe.fr) / "Gazelec Fc Ajaccio 1" (officiel) — GFC
  // est l'abréviation usuelle de "Gazélec Football Club", jamais reconnue
  // par CLUB_MOTS_REMPLACEMENT (fusion de deux mots en un seul sigle).
  'ajaccio gfc': { mots: ['ajaccio', 'gazelec'], elargi: false },
  // "GFA RV" (officiel, N1 groupe C) / "Rumilly Vallières" (lequipe.fr) —
  // GFA RV est le sigle du "Groupement de Football Amateur Rumilly
  // Vallières", aucun mot en commun avec le nom en toutes lettres. Sans ce
  // synonyme, chaque journée impliquant ce club crée un doublon calendrier
  // (constaté : calendrier_officiel_id=3503 en double de id=2814).
  'gfa rv': { mots: ['rumilly', 'vallieres'], elargi: false },
  // "Et.S. Fosseenne 1" (officiel, N2 groupe G) / "Fos-sur-Mer" (lequipe.fr)
  // — "Fosséenne" est le démonyme de Fos-sur-Mer ; une fois la ponctuation
  // du sigle "Et.S." éclatée en mots isolés ("et", "s"), plus aucun mot en
  // commun avec le nom court. Sans ce synonyme, chaque journée impliquant
  // ce club crée un doublon calendrier (constaté : calendrier_officiel_id
  // 3489 et 3512, doublons de 1587 et 1603).
  'et fosseenne s': { mots: ['fos', 'mer'], elargi: false },
  // "Sbfc 1" (officiel, N2 groupe G, sigle FFF de "Stade Beaucairois 30",
  // via le remplacement sbfc->beaucairois utilisé aussi pour rapprocher la
  // fiche joueur) / "Beaucaire" (lequipe.fr) — "beaucairois" n'est pas un
  // simple préfixe de "beaucaire" (9e lettre différente : o/e), motsProches
  // échoue. Sans ce synonyme, chaque journée impliquant ce club crée un
  // doublon calendrier (constaté : calendrier_officiel_id=3516, doublon de
  // 1611).
  beaucairois: { mots: ['beaucaire'], elargi: false },
  // "RACING CLUB FRANCE" (officiel, N1 groupe A) / "Racing CF" (lequipe.fr)
  // — "racing" et "club" sont tous deux des mots génériques filtrés par
  // clubWords, donc le nom officiel se réduit à "france" quand l'abréviation
  // lequipe.fr se réduit à "cf" : plus aucun mot en commun. Sans ce
  // synonyme, chaque journée impliquant ce club crée un doublon calendrier
  // (constaté : calendrier_officiel_id 3343/3425/3496/3529/3544, doublons
  // de 15/21/27/38/42).
  cf: { mots: ['france'], elargi: false },
};
const CLUB_PAIRES_DISTINCTES = new Set([
  ['apm metz', 'metz'].sort().join('|'),
  ['asptt dijon', 'dijon'].sort().join('|'),
]);
function clubWords(s) {
  const mots = normalizeClub(s).split(' ').filter(Boolean);
  const remplaces = mots.map((w) => CLUB_MOTS_REMPLACEMENT[w] || w);
  // Code départemental accolé au nom de ville ("Versailles 78", "Orléans
  // 45", "Hyères 83") : seul le DERNIER groupe de 1-2 chiffres est retiré
  // plus haut (suffixe d'équipe réserve "1"/"2") ; un code écrit avant
  // reste un mot à part entière, absent du nom court lequipe.fr, et fait
  // échouer le rapprochement (constaté sur 3 des 32 doublons calendrier
  // N2 créés par ce script). Généralise l'ancien cas particulier
  // "hyeres" -> retire "83" à tout nombre de 1-3 chiffres isolé, jamais
  // significatif pour distinguer deux clubs entre eux dans ce jeu de
  // données.
  const sansCodesDepartement = remplaces.filter((w) => !/^\d{1,3}$/.test(w));
  const sansGeneriques = sansCodesDepartement.filter((w) => !CLUB_MOTS_GENERIQUES.has(w));
  return sansGeneriques.length ? sansGeneriques : remplaces;
}
function clubIdentitySignature(s) {
  const cle = clubWords(s).slice().sort().join(' ');
  const synonyme = CLUB_SYNONYMES_COMPLETS[cle];
  return synonyme ? synonyme.mots.slice().sort().join(' ') : cle;
}
function clubWordsElargi(s) {
  const mots = clubWords(s);
  const cle = mots.slice().sort().join(' ');
  const synonyme = CLUB_SYNONYMES_COMPLETS[cle];
  return (synonyme && synonyme.elargi) ? [...mots, ...synonyme.mots] : mots;
}
// Tolérance sur des abréviations non couvertes par CLUB_MOTS_REMPLACEMENT
// (ex: "Chat." pour "Château", "Lyonnais" pour "Lyon", "Mont." pour
// "Montpellier", "Roche" pour "Rocheville") : un mot court (4+ lettres,
// pour éviter les faux positifs sur des sigles courts type "sm"/"fc") qui
// est le préfixe strict de l'autre est considéré comme le même mot.
function motsProches(a, b) {
  if (a === b) return true;
  const [court, long] = a.length <= b.length ? [a, b] : [b, a];
  return court.length >= 4 && long.startsWith(court);
}
function clubsCorrespondent(a, b) {
  const sigA = clubIdentitySignature(a), sigB = clubIdentitySignature(b);
  if (sigA && sigB && sigA === sigB) return true;
  if (sigA && sigB && CLUB_PAIRES_DISTINCTES.has([sigA, sigB].sort().join('|'))) return false;
  const wa = clubWordsElargi(a), wb = clubWordsElargi(b);
  if (!wa.length || !wb.length) return false;
  const [small, big] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  for (const w of small) if (!big.some((w2) => motsProches(w, w2))) return false;
  return true;
}

const res = await fetch(targetUrl, {
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept-Language': 'fr-FR,fr;q=0.9',
  },
});
if (!res.ok) {
  console.error(`Échec : statut ${res.status}`);
  process.exit(1);
}
const html = await res.text();
const $ = cheerio.load(html);

const competitionLabel = $('script[type="application/ld+json"]')
  .map((i, el) => { try { return JSON.parse($(el).html()); } catch (e) { return null; } })
  .get()
  .find((j) => j && j['@type'] === 'BreadcrumbList')
  ?.itemListElement?.at(-1)?.item?.name || null;

const dateCaption = $('.caption.caption--small')
  .filter((i, el) => /lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche/i.test($(el).text()))
  .first().text().trim() || null;

const journeeLabel = $('.SelectNav__label').first().text().trim() || null;
const journeeMatch = journeeLabel ? journeeLabel.match(/(\d+)/) : null;
const journee = journeeMatch ? parseInt(journeeMatch[1], 10) : null;

const pageTitle = $('title').text().trim();
const saisonMatch = pageTitle.match(/(\d{4})-(\d{4})/);
const saison = saisonMatch ? `${saisonMatch[1]}-${saisonMatch[2]}` : null;

const division = mapDivision(competitionLabel);
const groupe = extraireGroupe(competitionLabel);
const dateMatch = calculerDateMatch(dateCaption, saison);

console.log(`Compétition : ${competitionLabel} → division : ${division}, groupe : ${groupe}`);
console.log(`Journée : "${journeeLabel}" → ${journee}`);
console.log(`Date : "${dateCaption}" (saison ${saison}) → ${dateMatch}`);

if (!division || !groupe || !journee || !dateMatch || !saison) {
  console.error('Impossible de déterminer division/groupe/journée/date/saison — abandon.');
  process.exit(1);
}

const matchs = [];
$('.TeamScore').each((i, el) => {
  const $match = $(el);
  const home = $match.find('.TeamScore__team--home').first().text().trim() || null;
  const away = $match.find('.TeamScore__team')
    .filter((j, teamEl) => !$(teamEl).hasClass('TeamScore__team--home'))
    .first().text().trim() || null;
  if (home && away) {
    matchs.push({ equipe_domicile: home, equipe_exterieur: away, date_match: dateMatch, division, groupe, journee, saison });
  }
});

console.log(`${matchs.length} match(s) à traiter.`);

if (dryRun) {
  console.log(JSON.stringify(matchs, null, 2));
  console.log('\nDRY RUN : rien n\'a été écrit. Relancer avec DRY_RUN=false pour écrire réellement.');
  process.exit(0);
}

const supabase = createClient(supabaseUrl, supabaseKey);
let inserted = 0, skipped = 0, errors = 0;

// Une seule lecture pour toute la journée (au lieu d'une requête par match) :
// permet le rapprochement flou par club, moins fragile qu'une égalité
// stricte sur des noms qui peuvent varier d'une source à l'autre.
//
// Filtrer sur journee (et non date_match) : la légende de date de la page
// lequipe.fr n'est lue qu'UNE fois (le premier `.caption--small` trouvé) et
// appliquée à tous les matchs de la journée, alors qu'une journée s'étale
// souvent sur plusieurs jours (vendredi/samedi/dimanche) — la plupart des
// matchs se retrouvaient donc estampillés avec une date légèrement fausse.
// Comme calendrier_officiel_id existant peut aussi avoir une date théorique
// différente de la date réellement jouée (report, changement d'horaire),
// filtrer sur date_match faisait manquer la ligne déjà existante et créait
// un doublon à CHAQUE run pour la quasi-totalité des matchs des journées
// récentes, dans toutes les divisions (constaté via diagnostic-matchs-
// jamais-synchronises-toutes-divisions.js : 152 matchs sur 425 sans aucune
// stat synchronisée, presque tous en doublon calendrier). Le numéro de
// journée identifie de façon fiable le bon match aller/retour, indépendamment
// de la date exacte.
const { data: existants, error: existantsErr } = await supabase
  .from('calendrier_officiel')
  .select('id, equipe_domicile, equipe_exterieur')
  .eq('division', division)
  .eq('groupe', groupe)
  .eq('saison', saison)
  .eq('journee', journee);
if (existantsErr) {
  console.error(`Erreur lecture des matchs existants : ${existantsErr.message}`);
  process.exit(1);
}

for (const m of matchs) {
  const dejaPresent = (existants || []).some((e) =>
    clubsCorrespondent(e.equipe_domicile, m.equipe_domicile) && clubsCorrespondent(e.equipe_exterieur, m.equipe_exterieur)
  );

  if (dejaPresent) {
    console.log(`Déjà présent : ${m.equipe_domicile} vs ${m.equipe_exterieur} (${m.date_match})`);
    skipped++;
    continue;
  }

  const { error: insertError } = await supabase.from('calendrier_officiel').insert([m]);
  if (insertError) {
    console.error(`Erreur insertion pour ${m.equipe_domicile} vs ${m.equipe_exterieur} : ${insertError.message}`);
    errors++;
    continue;
  }
  console.log(`Inséré : ${m.equipe_domicile} vs ${m.equipe_exterieur} (${m.date_match})`);
  inserted++;
}

console.log(`\nRésumé : ${inserted} inséré(s), ${skipped} déjà présent(s), ${errors} erreur(s).`);

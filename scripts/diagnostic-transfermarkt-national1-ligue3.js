// Diagnostic lecture seule : cherche les codes "wettbewerb" Transfermarkt
// pour National 1 (groupes A/B/C) et Ligue 3 (poule unique), par analogie
// avec National 2 (wettbewerb=FR5<lettre>, confirmé en production dans
// sync-transfermarkt-match-stats-n2.js). Teste plusieurs codes plausibles
// et retient ceux dont le titre de page confirme la bonne compétition.
import { chromium } from 'playwright';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL || 'https://migarohddystlyhuoxfg.supabase.co';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (supabaseKey) {
  const supabase = createClient(supabaseUrl, supabaseKey);
  console.log('=== Clubs réels (calendrier_officiel) pour cross-check ===');
  for (const [division, groupe] of [['N1', 'A'], ['Ligue 3', 'Unique']]) {
    const { data, error } = await supabase.from('calendrier_officiel').select('equipe_domicile, equipe_exterieur').eq('division', division).eq('groupe', groupe).eq('saison', '2026-2027').limit(3);
    if (error) { console.log(`  Erreur ${division}/${groupe} : ${error.message}`); continue; }
    console.log(`  ${division} groupe ${groupe} : ${(data || []).map((r) => `${r.equipe_domicile} vs ${r.equipe_exterieur}`).join(' | ')}`);
  }
  console.log();
}

const browser = await chromium.launch();
const page = await browser.newPage({ locale: 'fr-FR', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36' });

async function essaie(nom, url) {
  console.log(`\n=== ${nom} ===`);
  console.log(`URL : ${url}`);
  try {
    const reponse = await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    const titre = await page.title();
    console.log(`Statut : ${reponse ? reponse.status() : '?'} — Titre : "${titre}"`);
    const nbMatchs = await page.evaluate(() => document.querySelectorAll('a[href*="/spielbericht/index/spielbericht/"]').length);
    console.log(`Liens de match trouvés sur la page : ${nbMatchs}`);
  } catch (e) {
    console.log(`Erreur : ${e.message.split('\n')[0]}`);
  }
}

// National 1 : candidats plausibles par analogie avec N2 (FR5<lettre>).
for (const code of ['FR3A', 'FR3B', 'FR3C', 'FR4A', 'FR4B', 'FR4C']) {
  await essaie(`National 1 ? (wettbewerb=${code})`, `https://www.transfermarkt.fr/national-1/spieltag/wettbewerb/${code}/saison_id/2026/spieltag/1`);
}

// Ligue 3 (poule unique sur lequipe.fr) : essaie aussi une recherche large.
await essaie('Recherche "National 1"', 'https://www.transfermarkt.fr/schnellsuche/ergebnisse/schnellsuche?query=national%201');
await essaie('Recherche "Ligue 3"', 'https://www.transfermarkt.fr/schnellsuche/ergebnisse/schnellsuche?query=ligue%203');

await browser.close();
console.log('\nTerminé.');

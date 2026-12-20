import { chromium } from 'playwright';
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
    console.log(`Liens de match : ${nbMatchs}`);
  } catch (e) {
    console.log(`Erreur : ${e.message.split('\n')[0]}`);
  }
}

// Page de recherche réelle Transfermarkt (format correct).
await essaie('Recherche réelle "Villefranche Beaujolais"', 'https://www.transfermarkt.fr/schnellsuche/ergebnisse/schnellsuche?query=Villefranche+Beaujolais');

// Liste des compétitions France sur Transfermarkt (pour voir tous les noms/codes disponibles).
await page.goto('https://www.transfermarkt.fr/wettbewerbe/national/wettbewerbe/FR', { waitUntil: 'networkidle', timeout: 30000 });
const titreListe = await page.title();
console.log(`\n=== Liste compétitions France ===\nTitre : "${titreListe}"`);
const competitions = await page.evaluate(() => [...document.querySelectorAll('a[href*="/wettbewerb/"]')].map(a => ({ texte: a.textContent.trim(), href: a.getAttribute('href') })).filter(c => c.texte));
for (const c of competitions) console.log(`  "${c.texte}" -> ${c.href}`);

await browser.close();
console.log('\nTerminé.');

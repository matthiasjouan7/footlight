import { chromium } from 'playwright';
const browser = await chromium.launch();
const page = await browser.newPage({ locale: 'fr-FR', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36' });

const url = 'https://www.transfermarkt.fr/ligue-3/spieltag/wettbewerb/FR3/saison_id/2026/spieltag/1';
console.log(`URL : ${url}`);
const reponse = await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
console.log(`Statut : ${reponse.status()} — Titre : "${await page.title()}"`);
const liens = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href*="/spielbericht/index/spielbericht/"]')].map(a => a.getAttribute('href')))]);
console.log(`${liens.length} lien(s) de match trouvé(s).`);
if (liens.length) {
  await page.goto(`https://www.transfermarkt.fr${liens[0]}`, { waitUntil: 'networkidle', timeout: 30000 });
  console.log(`\nPremier match -> Titre : "${await page.title()}"`);
  const nbCompo = await page.evaluate(() => document.querySelectorAll('table').length);
  console.log(`Nombre de <table> sur la page (compositions potentielles) : ${nbCompo}`);
  const texte = await page.evaluate(() => document.body.innerText.includes('Il n\'y a pas encore de rapport de match officiel'));
  console.log(`Rapport de match absent : ${texte}`);
}
await browser.close();

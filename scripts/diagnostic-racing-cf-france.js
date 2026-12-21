// Diagnostic lecture seule : vérifie si "RACING CLUB FRANCE" (officiel) et
// "Racing CF" (lequipe.fr, abrégé) désignent bien le même club, suite à un
// doublon suspect repéré par diagnostic-doublons-club-toutes-divisions.js
// (N1 groupe A, plusieurs journées : nombre de lignes > norme attendue).
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL || 'https://migarohddystlyhuoxfg.supabase.co';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseKey) { console.error('SUPABASE_SERVICE_ROLE_KEY manquant.'); process.exit(1); }
const supabase = createClient(supabaseUrl, supabaseKey);

const SAISON = '2026-2027';

const { data, error } = await supabase
  .from('calendrier_officiel')
  .select('id, division, groupe, journee, date_match, equipe_domicile, equipe_exterieur')
  .eq('saison', SAISON)
  .or('equipe_domicile.ilike.%racing%,equipe_exterieur.ilike.%racing%');
if (error) { console.error('Erreur :', error.message); process.exit(1); }

console.log(`${data.length} ligne(s) contenant "racing" (domicile ou extérieur) :\n`);
for (const r of data.sort((a, b) => (a.journee || 0) - (b.journee || 0))) {
  console.log(`id=${r.id} ${r.division} ${r.groupe} J${r.journee} ${r.date_match} — "${r.equipe_domicile}" vs "${r.equipe_exterieur}"`);
}

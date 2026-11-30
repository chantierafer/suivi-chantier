// Fonction Supabase « envoi-planning » (23/11/2026) : envoie à chaque ouvrier dont le planning a changé un e-mail
// « Ton planning AFER a changé » avec son programme et un bouton « Voir mon planning » (son espace ouvrier).
// Appelée par la gestion AFER (bouton « Envoyer les plannings » du planning) ; la fonction vérifie que l'appelant est AFER.
// L'adresse et le lien sont relus ici dans la base (fiche personne, colonne « E-mail » ; lien_ouvrier actif) : l'appli ne
// peut pas faire écrire à une autre adresse. Rien n'est enregistré ici : l'appli note l'envoi pour ceux qui ont réussi.
// Envoi, au choix (secrets de la fonction) :
//   - Microsoft 365 (par défaut) : mêmes secrets que copie-sharepoint (MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET),
//     l'appli Azure doit avoir la permission d'application Mail.Send (consentement administrateur).
//     Expéditeur : secret MAIL_EXPEDITEUR (la boîte AFER qui envoie, obligatoire).
//   - Resend : secret RESEND_API_KEY (et MAIL_EXPEDITEUR = adresse d'un domaine vérifié chez Resend).
// Lien du site : secret SITE_URL, sinon https://chantierafer.github.io/suivi-chantier/
import { createClient } from 'npm:@supabase/supabase-js@2.117.2'

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }
const reponse = (corps: unknown, status = 200) => new Response(JSON.stringify(corps), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
const LOGIN = Deno.env.get('MS_LOGIN_URL') || 'https://login.microsoftonline.com'
const GRAPH = Deno.env.get('MS_GRAPH_URL') || 'https://graph.microsoft.com/v1.0'
const RESEND = Deno.env.get('RESEND_URL') || 'https://api.resend.com'
const EXPEDITEUR = Deno.env.get('MAIL_EXPEDITEUR') || ''
const SITE = (Deno.env.get('SITE_URL') || 'https://chantierafer.github.io/suivi-chantier/').replace(/\/?$/, '/')
const MAX = 40 // personnes par envoi
const MAIL_OK = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i
const SANS_SESSION = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }

function cle(...noms: string[]) {
  for (const n of noms) {
    const v = Deno.env.get(n); if (!v) continue
    if (v.trim().startsWith('{')) { try { const k = JSON.parse(v); if (k.default) return String(k.default) } catch { /* format inattendu */ } } else return v
  }
  return ''
}
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

type Ligne = { t?: string; etat?: string; taches?: string[] }
export function contenuMail(nom: string, lignes: Ligne[], lien: string, premier: boolean) {
  const L = lignes.slice(0, 60)
  const couleur: Record<string, string> = { 'nouveau': '#2FBFBF', 'tâches modifiées': '#E8962E', 'retiré': '#D9473F' }
  const li = L.map((l) => {
    const e = String(l.etat || ''), barre = e === 'retiré'
    const badge = e ? ` <span style="background:${couleur[e] || '#66707A'};color:#fff;border-radius:4px;padding:0 6px;font-size:12px">${esc(e)}</span>` : ''
    const t = (l.taches || []).slice(0, 12).map((x) => `<li style="margin:0">${esc(x)}</li>`).join('')
    return `<li style="margin:0 0 8px">${barre ? '<s>' : ''}${esc(l.t)}${barre ? '</s>' : ''}${badge}${t ? `<ul style="margin:4px 0 0;padding-left:18px;color:#444">${t}</ul>` : ''}</li>`
  }).join('')
  const intro = premier ? 'Voici ton planning AFER à venir :' : 'Ton planning AFER a été mis à jour :'
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#2E3238;max-width:560px">
<p>Bonjour ${esc(nom)},</p><p>${intro}</p>
${li ? `<ul style="padding-left:18px">${li}</ul>` : '<p>Plus rien de prévu pour toi pour le moment.</p>'}
<p style="margin:22px 0"><a href="${esc(lien)}" style="background:#2FBFBF;color:#ffffff;text-decoration:none;font-weight:bold;border-radius:6px;padding:11px 20px;display:inline-block">Voir mon planning</a></p>
<p style="color:#66707A;font-size:13px">Ton planning est toujours à jour sur ce lien, garde-le. Ne réponds pas à ce message pour une question urgente : appelle le bureau.</p>
<p style="color:#66707A;font-size:13px">AFER</p></div>`
  const texte = `Bonjour ${nom},\n\n${intro}\n${L.map((l) => `- ${l.t}${l.etat ? ' (' + l.etat + ')' : ''}${(l.taches || []).map((x) => '\n    · ' + x).join('')}`).join('\n') || 'Plus rien de prévu pour toi pour le moment.'}\n\nVoir mon planning : ${lien}\n\nAFER`
  return { objet: premier ? 'Ton planning AFER' : 'Ton planning AFER a changé', html, texte }
}

let jeton = '', expire = 0
async function graphJeton() {
  if (jeton && Date.now() < expire) return jeton
  const t = Deno.env.get('MS_TENANT_ID'), id = Deno.env.get('MS_CLIENT_ID'), sec = Deno.env.get('MS_CLIENT_SECRET')
  if (!t || !id || !sec) throw new Error('secrets MS_TENANT_ID, MS_CLIENT_ID ou MS_CLIENT_SECRET absents')
  const r = await fetch(`${LOGIN}/${t}/oauth2/v2.0/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: sec, scope: 'https://graph.microsoft.com/.default' }) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.access_token) throw new Error('connexion Microsoft refusée : ' + String(j.error_description || j.error || r.status).slice(0, 160))
  jeton = j.access_token; expire = Date.now() + (Number(j.expires_in || 3600) - 120) * 1000
  return jeton
}
async function envoyer(a: string, m: { objet: string; html: string; texte: string }) {
  if (!EXPEDITEUR) throw new Error('secret MAIL_EXPEDITEUR absent (boîte qui envoie)')
  const resend = Deno.env.get('RESEND_API_KEY')
  if (resend) {
    const r = await fetch(`${RESEND}/emails`, { method: 'POST', headers: { Authorization: 'Bearer ' + resend, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: `AFER <${EXPEDITEUR}>`, to: [a], subject: m.objet, html: m.html, text: m.texte }) })
    if (!r.ok) throw new Error(`Resend ${r.status} : ${(await r.text()).slice(0, 160)}`)
    return
  }
  const corps = JSON.stringify({ message: { subject: m.objet, body: { contentType: 'HTML', content: m.html }, toRecipients: [{ emailAddress: { address: a } }] }, saveToSentItems: true })
  for (let i = 0; ; i++) {
    const r = await fetch(`${GRAPH}/users/${encodeURIComponent(EXPEDITEUR)}/sendMail`, { method: 'POST', headers: { Authorization: 'Bearer ' + await graphJeton(), 'Content-Type': 'application/json' }, body: corps })
    if (r.ok) return
    if ((r.status === 429 || r.status >= 500) && i < 2) { await new Promise((s) => setTimeout(s, Number(r.headers.get('retry-after') || 2) * 1000)); continue }
    const t = await r.text()
    if (r.status === 403) throw new Error('Microsoft refuse l\'envoi : permission Mail.Send à accorder à l\'appli Azure')
    throw new Error(`Microsoft ${r.status} : ${t.slice(0, 160)}`)
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return reponse({ erreur: 'POST attendu' }, 405)
  const auth = req.headers.get('Authorization') || '', jwt = auth.replace(/^Bearer\s+/i, '')
  const url = Deno.env.get('SUPABASE_URL') || ''
  if (!jwt || jwt === auth) return reponse({ erreur: 'Connexion requise' }, 401)
  const moi = createClient(url, cle('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY'), { ...SANS_SESSION, global: { headers: { Authorization: auth } } })
  const { data: u, error: eu } = await moi.auth.getUser(jwt)
  if (eu || !u?.user) return reponse({ erreur: 'Connexion requise' }, 401)
  const { data: afer } = await moi.rpc('est_afer')
  if (afer !== true) return reponse({ erreur: 'Réservé à AFER' }, 403)

  let corps: { envois?: { r?: string; premier?: boolean; lignes?: Ligne[] }[] } = {}
  try { corps = await req.json() } catch { return reponse({ erreur: 'Demande illisible' }, 400) }
  const envois = (corps.envois || []).slice(0, MAX)
  if (!envois.length) return reponse({ erreur: 'Personne à prévenir' }, 400)

  // l'appelant est AFER : ses droits suffisent pour relire fiches et liens (table gestion réservée à AFER)
  const ids = envois.map((e) => String(e.r || ''))
  const { data: rows, error } = await moi.from('gestion').select('type,id,data').in('type', ['personne', 'lien_ouvrier']).in('id', [...ids, ...ids.map((r) => r.replace(/^p:/, ''))])
  if (error) return reponse({ erreur: 'Lecture de la base impossible' }, 500)
  const ligne = (t: string, id: string) => (rows || []).find((x) => x.type === t && x.id === id)?.data || null

  const resultats = []
  for (const e of envois) {
    const r = String(e.r || ''), P = ligne('personne', r.replace(/^p:/, '')), L = ligne('lien_ouvrier', r)
    const a = String(P?.['E-mail'] || '').trim(), nom = String(P?.["Nom affiché dans l'appli"] || P?.['Prénom'] || P?.['Nom'] || '')
    if (!P) { resultats.push({ r, ok: false, erreur: 'personne inconnue' }); continue }
    if (!MAIL_OK.test(a)) { resultats.push({ r, ok: false, erreur: a ? 'e-mail invalide' : 'pas d\'e-mail' }); continue }
    if (!L || L.actif !== true || !L.jeton) { resultats.push({ r, ok: false, erreur: 'lien ouvrier désactivé' }); continue }
    try {
      await envoyer(a, contenuMail(nom, Array.isArray(e.lignes) ? e.lignes : [], SITE + 'ouvrier.html?o=' + L.jeton, !!e.premier))
      resultats.push({ r, ok: true })
    } catch (x) {
      console.error('envoi-planning :', (x as Error)?.message)
      resultats.push({ r, ok: false, erreur: String((x as Error)?.message || x).slice(0, 160) })
    }
  }
  return reponse({ resultats })
})

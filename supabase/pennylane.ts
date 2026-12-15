// Fonction Supabase « pennylane » (10/12/2026) : envoie les factures et avoirs émis par la gestion AFER
// (fenêtre Devis et factures) à Pennylane, plateforme agréée de facturation électronique, par l'API v2.
// Appelée par la gestion AFER ; la fonction vérifie que l'appelant est AFER (rpc est_afer).
// Le document est relu dans la base (table gestion, type « doc ») : numéro, lignes, client et PDF figé. L'appli n'envoie que son id.
//
// Déroulé d'un envoi (action « envoyer ») :
//   1. client Pennylane : retrouvé par sa référence externe « afer-<clé client> » (sinon créé : société, ou particulier)
//   2. PDF figé de la facture (stockage « fichiers ») déposé : POST /file_attachments
//   3. import : POST /customer_invoices/import, avec convert_to_e_invoice pour un client société (Pennylane fabrique la Factur-X)
//   4. transmission à la plateforme : POST /customer_invoices/{id}/send_to_pa (client société seulement ; un particulier
//      n'est pas concerné par la facture électronique). Si Pennylane prépare encore le PDF (409), l'état reste « à transmettre »
//      et l'action « etat » retente.
// Le résultat est rangé dans la table gestion, type « pennylane » : id = id du document ({plId, statut, ...}),
// id = « cli:<clé> » pour le client ({plId}). Un document déjà importé n'est jamais réimporté (Pennylane ne dédoublonne pas).
//
// Secrets de la fonction :
//   PENNYLANE_TOKEN   jeton API de l'entreprise (Pennylane > Paramètres > Connectivité > Développeurs, « Lecture et écriture »,
//                     offre Essentiel ou plus). JAMAIS dans le dépôt.
//   PENNYLANE_URL     facultatif, https://app.pennylane.com/api/external/v2 par défaut (tests : faux Pennylane)
//   PENNYLANE_LIGNE_TTC  facultatif, « 1 » par défaut : montant de ligne currency_amount TTC ; « 0 » = HT (à confirmer en bac à sable)
// Verify JWT : peut rester activé ou coupé, la fonction vérifie elle-même l'utilisateur.
import { createClient } from 'npm:@supabase/supabase-js@2.117.2'

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }
const reponse = (corps: unknown, status = 200) => new Response(JSON.stringify(corps), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
const PL = (Deno.env.get('PENNYLANE_URL') || 'https://app.pennylane.com/api/external/v2').replace(/\/$/, '')
const LIGNE_TTC = (Deno.env.get('PENNYLANE_LIGNE_TTC') ?? '1') !== '0'
const SANS_SESSION = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
const MAX_ETAT = 50

function cle(...noms: string[]) {
  for (const n of noms) {
    const v = Deno.env.get(n); if (!v) continue
    if (v.trim().startsWith('{')) { try { const k = JSON.parse(v); if (k.default) return String(k.default) } catch { /* format inattendu */ } } else return v
  }
  return ''
}

// ---------- calcul des montants (même règle que totDoc de gestion.html) ----------
// 15/12/2026 : modèle des documents de la fenêtre « Devis et factures » refaite façon Tolteck (v = 2) : plusieurs remises,
// factures déjà émises déduites (facture finale), lignes « note » et « saut de page », lignes d'acompte ou d'avoir par taux.
// Les taux de TVA de l'appli sont des fractions (0,2 pour 20 %) : la première version les lisait comme des pourcentages
// et refusait donc toute facture avec TVA (« taux non pris en charge »).
type Ligne = { kind?: string; designation?: string; detail?: string; qty?: unknown; pu?: unknown; tx?: unknown; unit?: string; unite?: string; rt?: boolean; bb?: boolean }
type Doc = { v?: number; kind?: string; genre?: string; numero?: string; date?: string; echeance?: string; parent?: string; cli?: string; contexte?: string; objet?: string; pdf?: string
  client?: { type?: string; nom?: string; adresse1?: string; adresse2?: string; cp?: string; ville?: string; pays?: string; siren?: string; siret?: string; tva?: string; email?: string; tel?: string }
  lines?: Ligne[]; remise?: { mode?: string; v?: unknown }; remises?: { mode?: string; v?: unknown }[]; deductions?: { byTax?: [unknown, unknown][] }[] }
const num = (v: unknown) => { const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return isFinite(n) ? n : 0 }
const cts = (v: unknown) => Math.round(num(v) * 100)
const eur = (c: number) => (c / 100).toFixed(2)
const estArticle = (l: Ligne) => !!l && (!l.kind || l.kind === 'article') // ni titre de catégorie, ni note, ni saut de page
// taux de TVA en millièmes : 0,2 → 200. Un taux écrit en pourcentage (20) est lu comme 20 %.
const kr = (tx: unknown) => { const n = num(tx); return Math.round((n > 1 ? n / 100 : n) * 1000) }
// total d'une ligne en centimes, comme lineCts de gestion.html : v2 (et lignes reprises de Tolteck) = arrondi sur quantité × prix ;
// avant = prix arrondi au centime puis × quantité
const htLigne = (l: Ligne, v2: boolean) => { const q = num(l.qty), p = num(l.pu); return v2 || l.rt ? Math.round(q * p * 100) : Math.round(q * cts(l.pu)) }

// taux de TVA (en millièmes) → code Pennylane ; 0 % = autoliquidation (sous-traitance BTP) ou exonération
export function codeTva(k: number, _autoliq = false) {
  const c: Record<number, string> = { 200: 'FR_200', 100: 'FR_100', 55: 'FR_55', 85: 'FR_85', 21: 'FR_21', 0: 'exempt' }
  if (k === 0) return 'exempt' // autoliquidation : la mention « Autoliquidation de TVA » est sur le PDF ; code VATEX à confirmer en bac à sable
  if (!(k in c)) throw new Error(`taux de TVA ${String(k / 10).replace('.', ',')} % non pris en charge`)
  return c[k]
}

// lignes Pennylane : une par prestation ; s'il y a des remises ou des factures déjà émises déduites, une ligne par taux
// (le montant restant). La TVA est calculée par taux comme sur le PDF, puis répartie sur les lignes pour que les totaux tombent juste.
export function construireLignes(d: Doc) {
  const v2 = d.v === 2
  // avoir : montants négatifs dans l'appli (quantité ou prix négatif), ils passent tels quels
  const arts = (d.lines || []).filter(estArticle)
  const by = new Map<number, number>(); let ht = 0
  for (const l of arts) { const t = htLigne(l, v2), k = kr(l.tx); by.set(k, (by.get(k) || 0) + t); ht += t }
  // remises : chacune calculée sur le sous-total HT, répartie entre les taux au prorata (le dernier taux prend le reste)
  const remises = Array.isArray(d.remises) ? d.remises : d.remise && num(d.remise.v) > 0 ? [d.remise] : []
  const moins = new Map<number, number>(); let rem = 0, keys = [...by.keys()].sort((a, b) => a - b)
  for (const R of remises) {
    const v = num(R?.v); if (!(v > 0) || !(ht > 0)) continue
    const m = Math.min(ht - rem, R.mode === 'eur' ? Math.round(v * 100) : Math.round(ht * v / 100)); if (!(m > 0)) continue
    let left = m
    keys.forEach((k, i) => { const rr = i === keys.length - 1 ? left : Math.round(m * by.get(k)! / ht); left -= rr; moins.set(k, (moins.get(k) || 0) + rr) })
    rem += m
  }
  // factures déjà émises (acomptes, factures intermédiaires) : déduites du HT taux par taux
  let ded = 0
  for (const D of d.deductions || []) for (const [r, c] of D?.byTax || []) { const k = kr(r), m = Math.round(num(c)); if (!by.has(k)) by.set(k, 0); moins.set(k, (moins.get(k) || 0) + m); ded += m }
  keys = [...by.keys()].sort((a, b) => a - b)
  const taux = keys.map((k) => { const base = by.get(k)! - (moins.get(k) || 0); return { k, base, tva: Math.round(base * k / 1000) } })
  const autoliq = d.contexte === 'st'
  type L = { label: string; quantity: number; unit: string; raw_currency_unit_price: string; ht: number; tva: number; vat_rate: string }
  const out: L[] = []
  if (rem > 0 || ded !== 0) {
    const quoi = rem > 0 && ded !== 0 ? 'remise et factures déjà émises déduites' : rem > 0 ? 'remise déduite' : 'factures déjà émises déduites'
    const utiles = taux.filter((t) => t.base !== 0 || t.tva !== 0)
    for (const t of utiles.length ? utiles : taux.slice(0, 1)) out.push({ label: `${d.objet || 'Travaux'} (TVA ${String(t.k / 10).replace('.', ',')} %, ${quoi})`.slice(0, 250), quantity: 1, unit: 'forfait', raw_currency_unit_price: eur(t.base), ht: t.base, tva: t.tva, vat_rate: codeTva(t.k, autoliq) })
  } else {
    for (const t of taux) {
      const ls = arts.filter((l) => kr(l.tx) === t.k); let reste = t.tva
      ls.forEach((l, i) => {
        const h = htLigne(l, v2), v = i === ls.length - 1 ? reste : Math.round(h * t.k / 1000); reste -= v
        const label = [l.designation, l.detail].map((s) => String(s || '').trim()).filter(Boolean).join(' · ').replace(/\s+/g, ' ') || 'Prestation'
        // toujours un prix unitaire positif : le signe (avoir) est porté par la quantité
        const q0 = Math.abs(num(l.qty)) || 1, q = h < 0 ? -q0 : q0
        out.push({ label: label.slice(0, 250), quantity: q, unit: String(l.unit ?? l.unite ?? '').trim().slice(0, 20) || (l.bb ? 'forfait' : 'u'), raw_currency_unit_price: (h / 100 / q).toFixed(6).replace(/\.?0+$/, ''), ht: h, tva: v, vat_rate: codeTva(t.k, autoliq) })
      })
    }
  }
  const tva = taux.reduce((s, x) => s + x.tva, 0), htNet = ht - rem - ded
  const lignes = out.map((l) => ({
    label: l.label, quantity: l.quantity, unit: l.unit, vat_rate: l.vat_rate,
    raw_currency_unit_price: l.raw_currency_unit_price,
    currency_amount: eur((LIGNE_TTC ? l.ht + l.tva : l.ht)), currency_tax: eur(l.tva),
  }))
  return { lignes, ht: htNet, tva: tva, ttc: (htNet + tva), autoliq }
}

// ---------- appels Pennylane ----------
class ErreurPL extends Error { constructor(public status: number, message: string) { super(message) } }
async function pl(chemin: string, init: RequestInit = {}) {
  const jeton = Deno.env.get('PENNYLANE_TOKEN')
  if (!jeton) throw new ErreurPL(503, 'Pennylane non branché : secret PENNYLANE_TOKEN absent')
  for (let i = 0; ; i++) {
    const r = await fetch(PL + chemin, { ...init, headers: { Authorization: 'Bearer ' + jeton, Accept: 'application/json', ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) } })
    if (r.status === 429 && i < 3) { await new Promise((s) => setTimeout(s, Math.min(10, Number(r.headers.get('retry-after') || 2)) * 1000)); continue }
    const t = await r.text(); let j: any = null; try { j = t ? JSON.parse(t) : null } catch { /* texte */ }
    if (!r.ok) {
      const msg = j?.message || j?.error || (Array.isArray(j?.errors) ? j.errors.map((e: any) => e.message || e).join(' ; ') : '') || t
      if (r.status === 401) throw new ErreurPL(401, 'Pennylane refuse le jeton (expiré ou faux) : en générer un nouveau')
      if (r.status === 403) throw new ErreurPL(403, 'Pennylane refuse : droit manquant sur le jeton (choisir « Lecture et écriture ») ou offre sans API')
      throw new ErreurPL(r.status, `Pennylane ${r.status} : ${String(msg).slice(0, 300)}`)
    }
    return j
  }
}

const refClient = (d: Doc) => 'afer-' + String(d.cli || d.client?.siren || d.client?.nom || 'sans').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)
const estSociete = (d: Doc) => (d.client?.type || 'pro') !== 'particulier'
const siren = (d: Doc) => { const s = String(d.client?.siren || d.client?.siret || '').replace(/\D/g, ''); return s.length >= 9 ? s.slice(0, 9) : '' }

async function clientPennylane(moi: any, d: Doc) {
  const ref = refClient(d), idCli = 'cli:' + ref
  const { data: deja } = await moi.from('gestion').select('data').eq('type', 'pennylane').eq('id', idCli).maybeSingle()
  if (deja?.data?.plId) return Number(deja.data.plId)
  const f = encodeURIComponent(JSON.stringify([{ field: 'external_reference', operator: 'eq', value: ref }]))
  const liste = await pl('/customers?filter=' + f)
  let id = (liste?.items || liste?.customers || [])[0]?.id
  if (!id) {
    const c = d.client || {}
    const adresse = { address: [c.adresse1, c.adresse2].map((s) => String(s || '').trim()).filter(Boolean).join('\n') || '-', postal_code: String(c.cp || ''), city: String(c.ville || ''), country: 'FR' }
    const commun: Record<string, unknown> = { billing_address: adresse, external_reference: ref, payment_conditions: '30_days' }
    if (c.email) commun.emails = [String(c.email)]
    if (c.tel) commun.phone = String(c.tel)
    if (estSociete(d)) {
      const s = siren(d)
      const cree = await pl('/company_customers', { method: 'POST', body: JSON.stringify({ ...commun, name: String(c.nom || 'Client'), ...(s ? { reg_no: s } : {}), ...(c.tva ? { vat_number: String(c.tva).replace(/\s/g, '') } : {}) }) })
      id = cree?.id
    } else {
      const [prenom, ...reste] = String(c.nom || 'Client').trim().split(/\s+/)
      const cree = await pl('/individual_customers', { method: 'POST', body: JSON.stringify({ ...commun, first_name: reste.length ? prenom : '', last_name: reste.length ? reste.join(' ') : prenom }) })
      id = cree?.id
    }
  }
  if (!id) throw new ErreurPL(502, 'Pennylane n\'a pas renvoyé de client')
  await moi.from('gestion').upsert({ type: 'pennylane', id: idCli, data: { plId: id, nom: d.client?.nom || '', le: new Date().toISOString() } })
  return Number(id)
}

async function transmettre(plId: number) {
  try { await pl(`/customer_invoices/${plId}/send_to_pa`, { method: 'POST' }); return { statut: 'transmise' } }
  catch (e) {
    const x = e as ErreurPL
    if (x.status === 409) return { statut: 'a_transmettre', note: 'Pennylane prépare encore la facture électronique : nouvel essai à la prochaine mise à jour' }
    if (x.status === 422 && /already|déjà/i.test(x.message)) return { statut: 'transmise' }
    return { statut: 'erreur_pa', erreur: x.message }
  }
}

async function envoyer(moi: any, id: string, transmettrePA: boolean) {
  const { data: rows, error } = await moi.from('gestion').select('type,id,data').in('type', ['doc', 'pennylane']).eq('id', id)
  if (error) throw new ErreurPL(500, 'Lecture de la base impossible')
  const d: Doc | undefined = rows?.find((r: any) => r.type === 'doc')?.data
  const deja = rows?.find((r: any) => r.type === 'pennylane')?.data
  if (!d) throw new ErreurPL(404, 'Document introuvable')
  if (d.kind !== 'facture' && d.kind !== 'avoir') throw new ErreurPL(400, 'Seules les factures et les avoirs vont dans Pennylane')
  if (!d.numero) throw new ErreurPL(400, 'Document pas encore émis')
  if (!d.pdf) throw new ErreurPL(400, 'PDF figé absent : « Enregistrer le PDF » d\'abord')
  if (deja?.plId) {
    // déjà importé : on ne réimporte jamais, on retente seulement la transmission si elle manquait
    if (transmettrePA && deja.societe && deja.statut !== 'transmise' && deja.statut !== 'recue') {
      const t = await transmettre(deja.plId); const n = { ...deja, ...t, le: new Date().toISOString() }
      await moi.from('gestion').upsert({ type: 'pennylane', id, data: n }); return n
    }
    return deja
  }
  const societe = estSociete(d)
  const calc = construireLignes(d)
  // avoir : rattaché à la facture d'origine si elle est déjà dans Pennylane
  let credited: number | undefined
  if (d.kind === 'avoir' && d.parent) {
    const { data: p } = await moi.from('gestion').select('data').eq('type', 'pennylane').eq('id', d.parent).maybeSingle()
    if (p?.data?.plId) credited = Number(p.data.plId)
  }
  const plCli = await clientPennylane(moi, d)
  const { data: blob, error: ef } = await moi.storage.from('fichiers').download(d.pdf)
  if (ef || !blob) throw new ErreurPL(500, 'PDF figé illisible dans la base')
  const fd = new FormData(); fd.append('file', new File([blob], `${d.numero}.pdf`, { type: 'application/pdf' })); fd.append('filename', `${d.numero}.pdf`)
  const pj = await pl('/file_attachments', { method: 'POST', body: fd })
  if (!pj?.id) throw new ErreurPL(502, 'Pennylane n\'a pas accepté le PDF')
  const date = String(d.date || '').slice(0, 10), echeance = String(d.echeance || d.date || '').slice(0, 10)
  const corps: Record<string, unknown> = {
    file_attachment_id: pj.id, customer_id: plCli, date, deadline: echeance < date ? date : echeance,
    invoice_number: d.numero, external_reference: 'afer-' + d.numero,
    currency_amount_before_tax: eur(calc.ht), currency_tax: eur(calc.tva), currency_amount: eur(calc.ttc),
    invoice_lines: calc.lignes, sale_type: 'services',
    ...(societe ? { convert_to_e_invoice: true } : {}),
    ...(credited ? { credited_invoice_id: credited } : {}),
  }
  const imp = await pl('/customer_invoices/import', { method: 'POST', body: JSON.stringify(corps) })
  if (!imp?.id) throw new ErreurPL(502, 'Pennylane n\'a pas renvoyé la facture importée')
  let res: Record<string, unknown> = { plId: imp.id, numero: d.numero, societe, statut: societe ? 'a_transmettre' : 'importee', importeLe: new Date().toISOString(), montant: eur(calc.ttc), autoliq: calc.autoliq, ...(d.kind === 'avoir' && d.parent && !credited ? { note: 'Facture d\'origine pas encore dans Pennylane : avoir importé sans lien' } : {}) }
  // on enregistre l'import AVANT la transmission : un échec plus loin ne doit jamais provoquer un 2e import
  await moi.from('gestion').upsert({ type: 'pennylane', id, data: res })
  if (societe && transmettrePA) { res = { ...res, ...(await transmettre(imp.id)) }; await moi.from('gestion').upsert({ type: 'pennylane', id, data: { ...res, le: new Date().toISOString() } }) }
  return res
}

// relit l'état côté Pennylane (e_invoicing.status) et retente les transmissions en attente
async function etat(moi: any, ids: string[]) {
  const { data: rows } = await moi.from('gestion').select('id,data').eq('type', 'pennylane').in('id', ids.slice(0, MAX_ETAT))
  const out: Record<string, unknown> = {}
  for (const r of rows || []) {
    let s = { ...r.data }
    if (!s.plId) continue
    try {
      if (s.societe && s.statut === 'a_transmettre') s = { ...s, ...(await transmettre(s.plId)) }
      const f = await pl(`/customer_invoices/${s.plId}`)
      const ei = f?.e_invoicing?.status || f?.e_invoicing_status || ''
      if (ei) s.pa = String(ei)
      if (/rejected|refused|rejet/i.test(String(ei))) s.statut = 'rejetee'
      else if (/sent|delivered|received|accepted|transmitted|approved|collected|paid/i.test(String(ei)) && s.statut !== 'importee') s.statut = 'transmise'
      if (f?.paid != null) s.payee = !!f.paid
      s.vuLe = new Date().toISOString()
    } catch (e) { s.erreurEtat = (e as Error).message.slice(0, 200) }
    await moi.from('gestion').upsert({ type: 'pennylane', id: r.id, data: s }); out[r.id] = s
  }
  return out
}

if (import.meta.main) Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return reponse({ erreur: 'POST attendu' }, 405)
  const auth = req.headers.get('Authorization') || '', jwt = auth.replace(/^Bearer\s+/i, '')
  if (!jwt || jwt === auth) return reponse({ erreur: 'Connexion requise' }, 401)
  const moi = createClient(Deno.env.get('SUPABASE_URL') || '', cle('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY'), { ...SANS_SESSION, global: { headers: { Authorization: auth } } })
  const { data: u, error: eu } = await moi.auth.getUser(jwt)
  if (eu || !u?.user) return reponse({ erreur: 'Connexion requise' }, 401)
  const { data: afer } = await moi.rpc('est_afer')
  if (afer !== true) return reponse({ erreur: 'Réservé à AFER' }, 403)
  let corps: { action?: string; id?: string; ids?: string[]; transmettre?: boolean } = {}
  try { corps = await req.json() } catch { return reponse({ erreur: 'Demande illisible' }, 400) }
  try {
    if (corps.action === 'test') { const me = await pl('/me'); return reponse({ ok: true, societe: me?.company?.name || me?.company_name || '', utilisateur: me?.user?.email ? true : undefined }) }
    if (corps.action === 'envoyer') return reponse({ ok: true, resultat: await envoyer(moi, String(corps.id || ''), corps.transmettre !== false) })
    if (corps.action === 'etat') return reponse({ ok: true, etats: await etat(moi, (corps.ids || []).map(String)) })
    return reponse({ erreur: 'Action inconnue' }, 400)
  } catch (e) {
    const x = e as ErreurPL
    console.error('pennylane :', x.message)
    // l'échec est noté sur le document (sauf s'il était déjà importé)
    if (corps.action === 'envoyer' && corps.id) {
      const { data: p } = await moi.from('gestion').select('data').eq('type', 'pennylane').eq('id', corps.id).maybeSingle()
      if (!p?.data?.plId) await moi.from('gestion').upsert({ type: 'pennylane', id: corps.id, data: { statut: 'erreur', erreur: x.message.slice(0, 300), le: new Date().toISOString() } })
    }
    return reponse({ erreur: x.message }, x.status && x.status < 600 ? (x.status >= 500 ? 502 : x.status) : 500)
  }
})

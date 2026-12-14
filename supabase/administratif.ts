// Fonction Supabase « administratif » (09/12/2026, V23 du 11/12/2026) : fenêtres Administratif et Fiches de paie de la
// gestion AFER, documents de l'espace salarié, création des comptes du personnel.
// Les fichiers restent dans SharePoint (data - Documents) dans deux espaces séparés :
//   - « Administratif AFER »  : fenêtre Administratif, droit « admin » ;
//   - « Fiches de paie AFER » : fenêtre Fiches de paie, droit « paie » (sous-dossiers « Salariés actuels » et « Anciens salariés »).
// La fonction les lit et les modifie avec l'appli Microsoft déjà en place pour la copie SharePoint (mêmes secrets
// MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET).
// Sécurité : chaque appel est vérifié ici, avec les droits de la personne connectée lus dans la base
//   - chaque espace : droit('admin') ou droit('paie') >= 1 pour voir, = 2 pour modifier ; un élément d'un espace n'est jamais
//     lu, listé, cherché, déplacé ni copié depuis l'autre (seul « transferer » passe de l'un à l'autre, avec le droit
//     « Modifier » dans les deux) ;
//   - espace salarié : seulement les fichiers de SON dossier et de SES fiches de paie (chemins tirés de la table comptes,
//     jamais envoyés par l'appli) ;
//   - comptes : Djalil seul (table admins).
// Le journal de chaque espace est séparé (admjournal / paiejournal) : rien des fiches de paie n'apparaît dans l'historique
// de la fenêtre Administratif. Une suppression part dans la corbeille SharePoint.
// Déploiement : Verify JWT désactivé (la fonction vérifie elle-même la connexion).
import { createClient } from 'npm:@supabase/supabase-js@2.117.2'

// deno-lint-ignore no-explicit-any
type Any = any
const env = (k: string) => (globalThis as Any).Deno?.env?.get(k) as string | undefined
const DRIVE = () => env('SP_DRIVE_ID') || 'b!BDWYjvp0M0WVzP8uET8TlMvgPxAZXl1PsD1PQ9hb_kLzQHFSNZ0LSJj4RiSepD3f' // data - Documents
const LOGIN = () => env('MS_LOGIN_URL') || 'https://login.microsoftonline.com'
const GRAPH = () => env('MS_GRAPH_URL') || 'https://graph.microsoft.com/v1.0'
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }
const SANS_SESSION = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
const MAIL_OK = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i
const MAX_DIRECT = 3_500_000 // au-delà : envoi en plusieurs morceaux (session d'envoi SharePoint)
// Arborescence de départ (capture du dossier RH d'AFER, 09/12/2026), proposée seulement quand l'espace Administratif est vide.
export const ARBO_DEPART = ['RH/ADAO Elia Alternante', 'RH/Autorisation de travail', 'RH/Convention collective', 'RH/Documents du personnel',
  'RH/Fiche de poste Type', 'RH/Modèles Contrats-Attestation-Promesse d\'embauche', 'RH/Mutuelle', 'RH/Saisies sur salaire', 'RH/Sortie-Licenciement']
export const PAIE_ACTUELS = 'Salariés actuels'
export const PAIE_ANCIENS = 'Anciens salariés'

export class Refus extends Error { status: number; constructor(m: string, status = 400) { super(m); this.status = status } }

// ---------- espaces ----------
export type Zone = { cle: 'admin' | 'paie'; racine: string; droit: string; journal: string; nom: string }
const RACINE_ADMIN = () => env('SP_DOSSIER_ADMIN') || 'Administratif AFER'
const RACINE_PAIE = () => env('SP_DOSSIER_PAIE') || 'Fiches de paie AFER'
export function zone(z: unknown): Zone {
  const a = RACINE_ADMIN(), p = RACINE_PAIE()
  if (a === p || a.startsWith(p + '/') || p.startsWith(a + '/')) throw new Refus('Configuration : les dossiers Administratif et Fiches de paie se chevauchent', 500)
  const k = String(z ?? '') || 'admin'
  if (k === 'admin') return { cle: 'admin', racine: a, droit: 'admin', journal: 'admjournal', nom: 'Administratif' }
  if (k === 'paie') return { cle: 'paie', racine: p, droit: 'paie', journal: 'paiejournal', nom: 'Fiches de paie' }
  throw new Refus('Espace inconnu')
}

// ---------- noms et chemins ----------
export function nomPropre(s: unknown) {
  // les espaces doubles sont gardés : un import doit garder les noms à l'identique
  const t = String(s ?? '').replace(/[\x00-\x1F"*:<>?/\\|]/g, ' ').trim().replace(/[. ]+$/, '')
  if (!t || t === '.' || t === '..' || /^~\$/.test(t)) throw new Refus('Nom invalide')
  if (t.length > 120) throw new Refus('Nom trop long (120 caractères au plus)')
  return t
}
// chemin relatif à la racine de l'espace : segments nettoyés, jamais « .. »
export function cheminPropre(p: unknown) {
  const s = String(p ?? '').split('/').map((x) => x.trim()).filter(Boolean)
  if (s.some((x) => x === '..' || x === '.')) throw new Refus('Chemin invalide')
  return s.map(nomPropre).join('/')
}
const enc = (p: string) => p.split('/').map(encodeURIComponent).join('/')
const plein = (it: Any) => {
  const parent = decodeURIComponent(String(it?.parentReference?.path || '').replace(/^\/drives?\/[^/]+\/root:?/, '').replace(/^\/drive\/root:?/, '')).replace(/^\//, '')
  return (parent ? parent + '/' : '') + String(it?.name || '')
}
// l'élément est-il dans le dossier (ou est-il le dossier) ? parentReference.path = « /drives/<id>/root:/A/B »
export function dansDossier(item: Any, dossier: string) {
  const p = plein(item)
  return p === dossier || p.startsWith(dossier + '/')
}
// chemin de l'élément depuis la racine de l'espace ('' = la racine), null s'il est ailleurs
export function relatif(item: Any, z: Zone) {
  const p = plein(item), r = z.racine
  return p === r ? '' : p.startsWith(r + '/') ? p.slice(r.length + 1) : null
}
// dossier des fiches de paie d'un salarié : même nom que son dossier de documents (dernier segment)
export function nomSalarie(dossier: unknown) {
  const s = cheminPropre(dossier).split('/').filter(Boolean)
  return s.length ? s[s.length - 1] : ''
}
export function motDePasse() {
  const A = 'abcdefghjkmnpqrstuvwxyz', N = '23456789', B = new Uint32Array(12)
  crypto.getRandomValues(B)
  const p = (s: string, i: number) => s[B[i] % s.length]
  return 'Afer-' + [0, 1, 2, 3].map((i) => p(A, i)).join('') + [4, 5, 6, 7].map((i) => p(N, i)).join('') + [8, 9].map((i) => p(A, i).toUpperCase()).join('')
}

// ---------- Microsoft Graph ----------
let jeton = '', expire = 0
async function graphJeton() {
  if (jeton && Date.now() < expire) return jeton
  const t = env('MS_TENANT_ID'), id = env('MS_CLIENT_ID'), sec = env('MS_CLIENT_SECRET')
  if (!t || !id || !sec) throw new Refus('Secrets Microsoft absents de la fonction (MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET)', 500)
  const r = await fetch(`${LOGIN()}/${t}/oauth2/v2.0/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: sec, scope: 'https://graph.microsoft.com/.default' }) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.access_token) throw new Refus('Connexion Microsoft refusée : ' + String(j.error_description || j.error || r.status).slice(0, 160), 502)
  jeton = j.access_token; expire = Date.now() + (Number(j.expires_in || 3600) - 120) * 1000
  return jeton
}
export function _oublierJeton() { jeton = ''; expire = 0 }
async function g(chemin: string, opt: { method?: string; body?: unknown; brut?: BodyInit; type?: string; vide404?: boolean } = {}): Promise<Any> {
  for (let i = 0; ; i++) {
    const h: Record<string, string> = { Authorization: 'Bearer ' + await graphJeton() }
    if (opt.body !== undefined) h['Content-Type'] = 'application/json'
    if (opt.type) h['Content-Type'] = opt.type
    const r = await fetch(GRAPH() + chemin, { method: opt.method || 'GET', headers: h, body: opt.brut ?? (opt.body !== undefined ? JSON.stringify(opt.body) : undefined) })
    if (r.status === 404 && opt.vide404) return null
    if (r.ok) return r.status === 204 ? {} : r.status === 202 ? { enCours: true, suivi: r.headers.get('location') } : await r.json().catch(() => ({}))
    if ((r.status === 429 || r.status >= 500) && i < 2) { await new Promise((s) => setTimeout(s, Number(r.headers.get('retry-after') || 2) * 1000)); continue }
    const t = await r.text()
    if (r.status === 409 || /nameAlreadyExists/.test(t)) throw new Refus('Un élément porte déjà ce nom à cet endroit', 409)
    if (r.status === 404) throw new Refus('Élément introuvable dans SharePoint (déplacé ou supprimé entre-temps ?)', 404)
    if (r.status === 423) throw new Refus('Fichier ouvert ailleurs (verrouillé) : réessaie quand il est fermé', 423)
    throw new Refus(`SharePoint ${r.status} : ${t.slice(0, 160)}`, 502)
  }
}
const CHAMPS = 'id,name,size,lastModifiedDateTime,lastModifiedBy,folder,file,parentReference,webUrl'
const item = (it: Any) => ({ id: it.id, nom: it.name, dossier: !!it.folder, enfants: it.folder?.childCount ?? null, taille: it.size ?? 0,
  modifie: it.lastModifiedDateTime || null, par: it.lastModifiedBy?.user?.displayName || it.lastModifiedBy?.application?.displayName || '', mime: it.file?.mimeType || '' })
async function parChemin(z: Zone, rel: string) { return await g(`/drives/${DRIVE()}/root:/${enc(z.racine + (rel ? '/' + rel : ''))}?$select=${CHAMPS}`, { vide404: true }) }
async function parId(id: string) {
  if (!/^[A-Za-z0-9!_.-]{6,80}$/.test(id)) throw new Refus('Identifiant invalide')
  return await g(`/drives/${DRIVE()}/items/${id}?$select=${CHAMPS}`)
}
// crée le dossier (et ses parents) s'il manque ; renvoie l'élément
export async function assurerDossier(z: Zone, rel: string): Promise<Any> {
  const R = z.racine, cible = R + (rel ? '/' + rel : '')
  const deja = await g(`/drives/${DRIVE()}/root:/${enc(cible)}?$select=${CHAMPS}`, { vide404: true })
  if (deja) { if (!deja.folder) throw new Refus('Un fichier porte déjà ce nom', 409); return deja }
  const i = cible.lastIndexOf('/')
  const parentChemin = i < 0 ? '' : cible.slice(0, i), nom = i < 0 ? cible : cible.slice(i + 1)
  let parent: Any
  if (!parentChemin) parent = await g(`/drives/${DRIVE()}/root?$select=id`)
  else if (parentChemin === R || parentChemin.startsWith(R + '/')) parent = await assurerDossier(z, parentChemin === R ? '' : parentChemin.slice(R.length + 1))
  else parent = await g(`/drives/${DRIVE()}/root:/${enc(parentChemin)}?$select=id`)
  try { return await g(`/drives/${DRIVE()}/items/${parent.id}/children`, { method: 'POST', body: { name: nom, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' } }) } catch (e) {
    if (e instanceof Refus && e.status === 409) return await g(`/drives/${DRIVE()}/root:/${enc(cible)}?$select=${CHAMPS}`)
    throw e
  }
}
// élément de l'espace (jamais sa racine elle-même pour une modification)
async function dansZone(id: string, z: Zone, racineOk = false) {
  const it = await parId(id), rel = relatif(it, z)
  if (rel === null || (!racineOk && rel === '')) throw new Refus(`Élément hors de l'espace ${z.nom}`, 403)
  return it
}
async function enfants(id: string) {
  const out: Any[] = []
  let url: string | null = `/drives/${DRIVE()}/items/${id}/children?$select=${CHAMPS}&$top=999`
  while (url && out.length < 5000) { const r: Any = await g(url); out.push(...(r.value || [])); url = r['@odata.nextLink'] ? String(r['@odata.nextLink']).replace(GRAPH(), '') : null }
  return out
}
let RACINE_WEB = '' // adresse web de la bibliothèque « data - Documents » (pour ouvrir un fichier dans Excel/Word du PC)
// élément de recherche sans parentReference.path : chemin tiré de son adresse web, sinon relu un par un
async function avecChemin(x: Any): Promise<Any> {
  try {
    if (!RACINE_WEB) RACINE_WEB = (await g(`/drives/${DRIVE()}?$select=webUrl`)).webUrl || ''
    const w = String(x.webUrl || '')
    if (RACINE_WEB && w.startsWith(RACINE_WEB + '/') && !w.includes('?')) {
      const p = decodeURIComponent(w.slice(RACINE_WEB.length + 1)).split('/')
      if (p[p.length - 1] === x.name) return { ...x, parentReference: { ...(x.parentReference || {}), path: '/drives/' + DRIVE() + '/root:' + (p.length > 1 ? '/' + p.slice(0, -1).join('/') : '') } }
    }
    return await parId(x.id)
  } catch { return x }
}
async function lienFichier(it: Any) {
  if (it.folder) throw new Refus('C\'est un dossier')
  let r = await g(`/drives/${DRIVE()}/items/${it.id}?$select=id,name,webUrl,webDavUrl,parentReference,@microsoft.graph.downloadUrl`)
  if (!r['@microsoft.graph.downloadUrl']) { try { r = { ...r, ...(await g(`/drives/${DRIVE()}/items/${it.id}`)) } } catch { /* sans lien direct */ } } // $select ne renvoie pas toujours l'adresse
  let apercu = ''
  try { const p = await g(`/drives/${DRIVE()}/items/${it.id}/preview`, { method: 'POST', body: {} }); apercu = p.getUrl || '' } catch { /* pas d'aperçu pour ce type */ }
  // adresse directe du fichier dans SharePoint (…/Documents partages/Administratif AFER/…/x.xlsx) : c'est elle qu'Excel/Word du PC ouvrent et enregistrent
  let bureau = r.webDavUrl || ''
  if (!bureau) {
    try {
      if (!RACINE_WEB) RACINE_WEB = (await g(`/drives/${DRIVE()}?$select=webUrl`)).webUrl || ''
      const parent = String(r.parentReference?.path || '').replace(/^.*?root:/, '')
      if (RACINE_WEB) bureau = RACINE_WEB + (parent + '/' + r.name).split('/').map((x, i) => i ? encodeURIComponent(x) : x).join('/')
    } catch { /* sans adresse directe */ }
  }
  return { nom: it.name, telecharger: r['@microsoft.graph.downloadUrl'] || '', apercu, web: it.webUrl || r.webUrl || '', bureau }
}
const CONFLITS = ['rename', 'replace', 'fail']
const conflit = (c: unknown) => CONFLITS.includes(String(c)) ? String(c) : 'rename'
// tous les dossiers et fichiers sous un dossier (inventaire, vérification d'un import)
async function parcourir(id: string, base: string, out: { dossiers: string[]; fichiers: Any[] }, max = 8000) {
  let file: [string, string][] = [[id, base]]
  while (file.length && out.dossiers.length + out.fichiers.length < max) {
    const lot = file.splice(0, 6)
    const res = await Promise.all(lot.map(async ([i, b]) => ({ b, L: await enfants(i) })))
    for (const { b, L } of res) for (const x of L) {
      if (/^~\$/.test(x.name)) continue
      const c = b ? b + '/' + x.name : x.name
      if (x.folder) { out.dossiers.push(c); file.push([x.id, c]) } else out.fichiers.push({ chemin: c, taille: x.size ?? 0, id: x.id, modifie: x.lastModifiedDateTime || null })
    }
  }
  return file.length === 0
}

// ---------- actions ----------
export type Ctx = { uid: string; email: string; droit: (m: string) => Promise<number>; admin: boolean; base: Any; compte: Any | null; journal: (z: Zone, a: string, d: Any) => Promise<void> }
const exiger = async (ctx: Ctx, z: Zone, n: number) => {
  if (await ctx.droit(z.droit) >= n) return
  if (z.cle === 'paie') throw new Refus(n > 1 ? 'Tu peux voir les fiches de paie mais pas les modifier' : 'Pas d\'accès aux fiches de paie', 403)
  throw new Refus(n > 1 ? 'Tu peux voir la fenêtre Administratif mais pas la modifier' : 'Pas d\'accès à la fenêtre Administratif', 403)
}
const exigerDjalil = (ctx: Ctx) => { if (!ctx.admin) throw new Refus('Réservé à l\'administrateur', 403) }
// dossiers d'un salarié : ses documents (Administratif) et ses fiches de paie (actuels, puis anciens)
function dossiersSalarie(c: Any) {
  const A = zone('admin'), P = zone('paie'), out: { z: Zone; rel: string; rubrique: string }[] = []
  if (!c?.dossier) return out
  const doc = cheminPropre(c.dossier), nom = nomSalarie(c.dossier)
  if (doc) out.push({ z: A, rel: doc, rubrique: '' })
  if (nom) for (const s of [PAIE_ACTUELS, PAIE_ANCIENS]) out.push({ z: P, rel: s + '/' + nom, rubrique: 'Fiches de paie' })
  return out
}
async function preparerSalarie(dossier: string | null) {
  if (!dossier) return
  try { await assurerDossier(zone('admin'), dossier) } catch (e) { console.error('dossier salarié :', (e as Error).message) }
  const nom = nomSalarie(dossier)
  if (nom) { try { await assurerDossier(zone('paie'), PAIE_ACTUELS + '/' + nom) } catch (e) { console.error('fiches de paie du salarié :', (e as Error).message) } }
}

export async function traiter(action: string, a: Any, ctx: Ctx): Promise<Any> {
  const z = zone(a?.zone)
  switch (action) {
    case 'lister': {
      await exiger(ctx, z, 1)
      const rel = cheminPropre(a.chemin)
      let d = await parChemin(z, rel)
      if (!d && rel === '') d = await assurerDossier(z, '')
      if (!d) throw new Refus('Dossier introuvable (déplacé ou supprimé ?)', 404)
      if (!d.folder) throw new Refus('Ce n\'est pas un dossier')
      let L = await enfants(d.id)
      if (z.cle === 'paie' && rel === '') { // les deux dossiers de l'espace Fiches de paie existent toujours
        let manque = false
        for (const s of [PAIE_ACTUELS, PAIE_ANCIENS]) if (!L.some((x) => x.folder && x.name === s)) { await assurerDossier(z, s); manque = true }
        if (manque) L = await enfants(d.id)
      }
      return { zone: z.cle, chemin: rel, id: d.id, web: d.webUrl || '', elements: L.filter((x) => !/^~\$/.test(x.name)).map(item) }
    }
    case 'arbre': { // dossiers seulement, sous le chemin demandé (panneau de gauche)
      await exiger(ctx, z, 1)
      const rel = cheminPropre(a.chemin), d = await parChemin(z, rel)
      if (!d) return { zone: z.cle, chemin: rel, dossiers: [] }
      const L = (await enfants(d.id)).filter((x) => x.folder)
      return { zone: z.cle, chemin: rel, dossiers: L.map((x) => ({ id: x.id, nom: x.name, enfants: x.folder?.childCount ?? 0 })) }
    }
    case 'chercher': {
      await exiger(ctx, z, 1)
      const q = String(a.q || '').replace(/['\\]/g, ' ').trim().slice(0, 80)
      if (q.length < 2) return { elements: [] }
      const d = await parChemin(z, '')
      if (!d) return { elements: [] }
      // recherche limitée au dossier de l'espace ; SharePoint ne renvoie pas toujours le chemin du parent : on le retrouve
      const r = await g(`/drives/${DRIVE()}/items/${d.id}/search(q='${encodeURIComponent(q)}')?$select=${CHAMPS}&$top=200`)
      const V: Any[] = (r.value || []).slice(0, 200), L: Any[] = []
      for (let i = 0; i < V.length; i += 10) L.push(...await Promise.all(V.slice(i, i + 10).map((x) => x.parentReference?.path ? x : avecChemin(x))))
      return { zone: z.cle, elements: L.filter((x: Any) => !/^~\$/.test(x.name)).map((x: Any) => ({ ...item(x), chemin: relatif(x, z) })).filter((x: Any) => x.chemin) }
    }
    case 'index': { // 14/12/2026 : toute la liste de l'espace (dossiers + fichiers, sans contenu) gardée par l'appli pour ouvrir et chercher sans attendre
      await exiger(ctx, z, 1)
      let d = await parChemin(z, '')
      if (!d) d = await assurerDossier(z, '')
      const out: Any[] = [], file: [string, string][] = [[d.id, '']]
      while (file.length && out.length < 20000) {
        const lot = file.splice(0, 10)
        const res = await Promise.all(lot.map(async ([i, b]) => ({ b, L: await enfants(i) })))
        for (const { b, L } of res) for (const x of L) {
          if (/^~\$/.test(x.name)) continue
          out.push({ ...item(x), dans: b, ...(x.folder ? { web: x.webUrl || '' } : {}) })
          if (x.folder) file.push([x.id, b ? b + '/' + x.name : x.name])
        }
      }
      return { zone: z.cle, web: d.webUrl || '', complet: file.length === 0, elements: out }
    }
    case 'inventaire': { // tout ce qu'il y a sous un dossier de l'espace (vérification)
      await exiger(ctx, z, 1)
      const rel = cheminPropre(a.chemin), d = await parChemin(z, rel)
      if (!d?.folder) throw new Refus('Dossier introuvable', 404)
      const out = { dossiers: [] as string[], fichiers: [] as Any[] }
      const complet = await parcourir(d.id, '', out)
      return { zone: z.cle, chemin: rel, complet, ...out }
    }
    case 'creer_dossier': {
      await exiger(ctx, z, 2)
      const rel = cheminPropre(a.chemin), nom = nomPropre(a.nom)
      const d = await parChemin(z, rel); if (!d?.folder) throw new Refus('Dossier introuvable', 404)
      const it = await g(`/drives/${DRIVE()}/items/${d.id}/children`, { method: 'POST', body: { name: nom, folder: {}, '@microsoft.graph.conflictBehavior': 'rename' } })
      await ctx.journal(z, 'Dossier créé', { chemin: rel ? rel + '/' + it.name : it.name })
      return item(it)
    }
    case 'assurer_dossiers': { // crée ce qui manque d'une liste de dossiers (import d'une arborescence, dossiers vides compris)
      await exiger(ctx, z, 2)
      const L: string[] = (Array.isArray(a.chemins) ? a.chemins : []).slice(0, 60).map(cheminPropre).filter(Boolean)
      let n = 0
      for (const p of L) { await assurerDossier(z, p); n++ }
      if (n) await ctx.journal(z, 'Dossiers créés', { n })
      return { ok: true, n }
    }
    case 'arbo_depart': {
      if (z.cle !== 'admin') throw new Refus('Arborescence de départ : espace Administratif seulement')
      await exiger(ctx, z, 2)
      for (const p of ARBO_DEPART) await assurerDossier(z, p)
      await ctx.journal(z, 'Arborescence de départ créée', { dossiers: ARBO_DEPART.length })
      return { ok: true, dossiers: ARBO_DEPART }
    }
    case 'renommer': {
      await exiger(ctx, z, 2)
      const it = await dansZone(String(a.id), z), nom = nomPropre(a.nom)
      const r = await g(`/drives/${DRIVE()}/items/${it.id}`, { method: 'PATCH', body: { name: nom } })
      await ctx.journal(z, 'Renommé', { de: relatif(it, z), en: nom })
      return item(r)
    }
    case 'deplacer':
    case 'copier': {
      await exiger(ctx, z, 2)
      const ids: string[] = (Array.isArray(a.ids) ? a.ids : []).slice(0, 200).map(String)
      if (!ids.length) throw new Refus('Rien à ' + (action === 'copier' ? 'copier' : 'déplacer'))
      const vers = await parChemin(z, cheminPropre(a.vers)); if (!vers?.folder) throw new Refus('Dossier de destination introuvable', 404)
      const destRel = relatif(vers, z) ?? ''
      const res: Any[] = []
      for (const id of ids) {
        try {
          const it = await dansZone(id, z), rel = relatif(it, z) as string
          if (it.folder && (destRel === rel || destRel.startsWith(rel + '/'))) { res.push({ id, ok: false, erreur: 'Un dossier ne peut pas aller dans lui-même' }); continue }
          if (action === 'deplacer') {
            if (it.parentReference?.id === vers.id) { res.push({ id, ok: true, rien: true }); continue }
            await g(`/drives/${DRIVE()}/items/${it.id}?@microsoft.graph.conflictBehavior=rename`, { method: 'PATCH', body: { parentReference: { id: vers.id } } })
          } else {
            const memeDossier = it.parentReference?.id === vers.id
            const nom = memeDossier ? it.name.replace(/(\.[^.]+)?$/, (e: string) => ' - copie' + e) : it.name
            await g(`/drives/${DRIVE()}/items/${it.id}/copy?@microsoft.graph.conflictBehavior=rename`, { method: 'POST', body: { parentReference: { driveId: DRIVE(), id: vers.id }, name: nom } })
          }
          res.push({ id, ok: true })
        } catch (e) { res.push({ id, ok: false, erreur: (e as Error).message }) }
      }
      await ctx.journal(z, action === 'copier' ? 'Copié' : 'Déplacé', { n: res.filter((x) => x.ok).length, vers: destRel || z.nom })
      return { resultats: res }
    }
    case 'transferer': { // d'un espace à l'autre (ex. une fiche de paie rangée par erreur dans Administratif) : « Modifier » dans les deux
      const zv = zone(a.vers_zone)
      if (zv.cle === z.cle) throw new Refus('Même espace : utilise Déplacer')
      await exiger(ctx, z, 2); await exiger(ctx, zv, 2)
      const ids: string[] = (Array.isArray(a.ids) ? a.ids : []).slice(0, 200).map(String)
      if (!ids.length) throw new Refus('Rien à transférer')
      const vers = await assurerDossier(zv, cheminPropre(a.vers)), destRel = relatif(vers, zv) ?? ''
      const res: Any[] = []
      for (const id of ids) {
        try {
          const it = await dansZone(id, z)
          await g(`/drives/${DRIVE()}/items/${it.id}?@microsoft.graph.conflictBehavior=fail`, { method: 'PATCH', body: { parentReference: { id: vers.id } } })
          res.push({ id, ok: true, nom: it.name })
          await ctx.journal(zv, 'Transféré depuis ' + z.nom, { chemin: (destRel ? destRel + '/' : '') + it.name })
        } catch (e) { res.push({ id, ok: false, erreur: (e as Error).message }) }
      }
      const n = res.filter((x) => x.ok).length
      if (n) await ctx.journal(z, 'Transféré vers ' + zv.nom, { n }) // sans les noms : l'historique de l'espace de départ n'en dit pas plus
      return { resultats: res }
    }
    case 'supprimer': {
      await exiger(ctx, z, 2)
      const ids: string[] = (Array.isArray(a.ids) ? a.ids : []).slice(0, 200).map(String)
      const res: Any[] = []
      for (const id of ids) {
        try { const it = await dansZone(id, z); await g(`/drives/${DRIVE()}/items/${it.id}`, { method: 'DELETE' }); res.push({ id, ok: true, nom: it.name }); await ctx.journal(z, 'Mis à la corbeille', { chemin: relatif(it, z) }) } catch (e) { res.push({ id, ok: false, erreur: (e as Error).message }) }
      }
      return { resultats: res }
    }
    case 'deposer': { // petit fichier, contenu en base64
      await exiger(ctx, z, 2)
      const rel = cheminPropre(a.chemin), nom = nomPropre(a.nom)
      const b64 = String(a.contenu || ''); if (b64.length > MAX_DIRECT * 1.4) throw new Refus('Fichier trop gros pour cet envoi')
      const octets = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const d = await assurerDossier(z, rel)
      const it = await g(`/drives/${DRIVE()}/items/${d.id}:/${encodeURIComponent(nom)}:/content?@microsoft.graph.conflictBehavior=${conflit(a.conflit)}`, { method: 'PUT', brut: octets, type: String(a.type || 'application/octet-stream') })
      await ctx.journal(z, 'Fichier déposé', { chemin: (rel ? rel + '/' : '') + it.name })
      return item(it)
    }
    case 'session_envoi': { // gros fichier : l'appli envoie les morceaux directement à SharePoint (adresse temporaire)
      await exiger(ctx, z, 2)
      const rel = cheminPropre(a.chemin), nom = nomPropre(a.nom)
      const d = await assurerDossier(z, rel)
      const s = await g(`/drives/${DRIVE()}/items/${d.id}:/${encodeURIComponent(nom)}:/createUploadSession`, { method: 'POST', body: { item: { '@microsoft.graph.conflictBehavior': conflit(a.conflit) } } })
      await ctx.journal(z, 'Fichier déposé', { chemin: (rel ? rel + '/' : '') + nom, gros: true })
      return { url: s.uploadUrl }
    }
    case 'lien': {
      await exiger(ctx, z, 1)
      return await lienFichier(await dansZone(String(a.id), z))
    }
    // ---------- espace salarié ----------
    case 'mes_documents': {
      const c = ctx.compte
      if (!c?.actif) throw new Refus('Ce compte n\'a pas d\'espace AFER', 403)
      if (!c.dossier) return { dossier: null, elements: [] }
      const out: Any[] = []
      for (const D of dossiersSalarie(c)) {
        const d = await parChemin(D.z, D.rel)
        if (!d?.folder) continue
        const visiter = async (id: string, sous: string, prof: number) => {
          for (const x of await enfants(id)) {
            if (/^~\$/.test(x.name)) continue
            if (x.folder) { if (prof < 3) await visiter(x.id, sous ? sous + '/' + x.name : x.name, prof + 1) } else out.push({ ...item(x), rubrique: [D.rubrique, sous].filter(Boolean).join('/') })
          }
        }
        await visiter(d.id, '', 0)
      }
      out.sort((x, y) => String(y.modifie).localeCompare(String(x.modifie)))
      return { dossier: c.dossier, elements: out.slice(0, 500) }
    }
    case 'mon_lien': {
      const c = ctx.compte
      if (!c?.actif || !c.dossier) throw new Refus('Pas de documents pour ce compte', 403)
      const it = await parId(String(a.id))
      if (it.folder || !dossiersSalarie(c).some((D) => dansDossier(it, D.z.racine + '/' + D.rel))) throw new Refus('Ce fichier n\'est pas dans ton dossier', 403)
      return await lienFichier(it)
    }
    // ---------- comptes (Djalil seul) ----------
    case 'comptes': {
      exigerDjalil(ctx)
      const { data: C, error } = await ctx.base.from('comptes').select('*').order('nom')
      if (error) throw new Refus('Table des comptes absente : colle complement-v22-comptes-administratif.sql', 500)
      const { data: A } = await ctx.base.from('admins').select('user_id')
      const adm = new Set((A || []).map((x: Any) => x.user_id))
      const vus: Any = {}
      for (let p = 1; p < 20; p++) { const { data } = await ctx.base.auth.admin.listUsers({ page: p, perPage: 200 }); const U = data?.users || []; U.forEach((u: Any) => vus[u.id] = u); if (U.length < 200) break }
      const liste = (C || []).map((c: Any) => ({ ...c, admin: adm.has(c.user_id), derniere: vus[c.user_id]?.last_sign_in_at || null }))
      // administrateurs sans fiche de compte (Djalil avant la V22)
      for (const id of adm) if (!liste.some((x: Any) => x.user_id === id) && vus[id as string]) liste.unshift({ user_id: id, email: vus[id as string].email, nom: '', droits: {}, actif: true, admin: true, derniere: vus[id as string].last_sign_in_at, sansFiche: true })
      return { comptes: liste, moi: ctx.uid }
    }
    case 'compte_creer': {
      exigerDjalil(ctx)
      const email = String(a.email || '').trim().toLowerCase()
      if (!MAIL_OK.test(email)) throw new Refus('Adresse mail invalide')
      const nom = String(a.nom || '').trim().slice(0, 80), personne = a.personne ? String(a.personne).slice(0, 20) : null
      const dossier = a.dossier ? cheminPropre(a.dossier) : null
      const droits = nettoyerDroits(a.droits)
      let uid = '', mdp: string | null = null, existant = false
      const { data: cr, error: ec } = await ctx.base.auth.admin.createUser({ email, password: (mdp = motDePasse()), email_confirm: true })
      if (cr?.user) uid = cr.user.id
      else if (/already|registered|exists/i.test(ec?.message || '')) { // compte déjà existant (ex. celui de Djalil) : on le rattache sans toucher au mot de passe
        for (let p = 1; p < 20 && !uid; p++) { const { data } = await ctx.base.auth.admin.listUsers({ page: p, perPage: 200 }); const U = data?.users || []; uid = U.find((u: Any) => String(u.email).toLowerCase() === email)?.id || ''; if (U.length < 200) break }
        if (!uid) throw new Refus('Compte existant introuvable')
        mdp = null; existant = true
      } else throw new Refus('Création refusée : ' + (ec?.message || 'erreur inconnue'), 500)
      const { error } = await ctx.base.from('comptes').upsert({ user_id: uid, email, nom, personne, dossier, droits, actif: true, maj_le: new Date().toISOString() })
      if (error) throw new Refus('Compte créé mais fiche non enregistrée : ' + error.message, 500)
      await preparerSalarie(dossier)
      await ctx.journal(zone('admin'), 'Compte créé', { email })
      return { user_id: uid, email, motDePasse: mdp, existant }
    }
    case 'compte_maj': {
      exigerDjalil(ctx)
      const uid = String(a.user_id || ''), patch: Any = { maj_le: new Date().toISOString() }
      if ('nom' in a) patch.nom = String(a.nom || '').trim().slice(0, 80)
      if ('personne' in a) patch.personne = a.personne ? String(a.personne).slice(0, 20) : null
      if ('dossier' in a) patch.dossier = a.dossier ? cheminPropre(a.dossier) : null
      if ('droits' in a) patch.droits = nettoyerDroits(a.droits)
      if ('actif' in a) {
        if (uid === ctx.uid && !a.actif) throw new Refus('Tu ne peux pas désactiver ton propre compte')
        patch.actif = !!a.actif
        const { error } = await ctx.base.auth.admin.updateUserById(uid, { ban_duration: a.actif ? 'none' : '876000h' })
        if (error) throw new Refus('Microsoft/Supabase refuse : ' + error.message, 500)
      }
      const { data: ex } = await ctx.base.from('comptes').select('user_id').eq('user_id', uid).maybeSingle()
      if (!ex) { // administrateur sans fiche : on la crée
        const { data: u } = await ctx.base.auth.admin.getUserById(uid)
        if (!u?.user) throw new Refus('Compte introuvable', 404)
        patch.email = u.user.email; patch.user_id = uid
        const { error } = await ctx.base.from('comptes').insert(patch); if (error) throw new Refus(error.message, 500)
      } else { const { error } = await ctx.base.from('comptes').update(patch).eq('user_id', uid); if (error) throw new Refus(error.message, 500) }
      if (patch.dossier) await preparerSalarie(patch.dossier)
      if ('droits' in a) await ctx.journal(zone('admin'), 'Droits modifiés', { email: patch.email || '', user_id: uid })
      return { ok: true }
    }
    case 'compte_admin': {
      exigerDjalil(ctx)
      const uid = String(a.user_id || '')
      if (uid === ctx.uid && !a.admin) throw new Refus('Tu ne peux pas te retirer toi-même l\'accès à tout')
      const r = a.admin ? await ctx.base.from('admins').upsert({ user_id: uid }) : await ctx.base.from('admins').delete().eq('user_id', uid)
      if (r.error) throw new Refus(r.error.message, 500)
      await ctx.journal(zone('admin'), a.admin ? 'Accès à tout donné' : 'Accès à tout retiré', { user_id: uid })
      return { ok: true }
    }
    case 'compte_mdp': {
      exigerDjalil(ctx)
      const uid = String(a.user_id || ''), mdp = motDePasse()
      const { error } = await ctx.base.auth.admin.updateUserById(uid, { password: mdp })
      if (error) throw new Refus('Refusé : ' + error.message, 500)
      return { motDePasse: mdp }
    }
  }
  throw new Refus('Action inconnue')
}
export const MODULES = ['dash', 'plan', 'res', 'cli', 'admin', 'paie']
export function nettoyerDroits(d: Any) {
  const o: Record<string, number> = {}
  for (const m of MODULES) { const v = Number(d?.[m]); if (v === 1 || v === 2) o[m] = v }
  return o
}

function cle(...noms: string[]) {
  for (const n of noms) {
    const v = env(n); if (!v) continue
    if (v.trim().startsWith('{')) { try { const k = JSON.parse(v); if (k.default) return String(k.default) } catch { /* format inattendu */ } } else return v
  }
  return ''
}
const reponse = (corps: unknown, status = 200) => new Response(JSON.stringify(corps), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

export async function servir(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return reponse({ erreur: 'POST attendu' }, 405)
  const auth = req.headers.get('Authorization') || '', jwt = auth.replace(/^Bearer\s+/i, '')
  const url = env('SUPABASE_URL') || ''
  if (!jwt || jwt === auth) return reponse({ erreur: 'Connexion requise' }, 401)
  const moi = createClient(url, cle('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY'), { ...SANS_SESSION, global: { headers: { Authorization: auth } } })
  const { data: u, error: eu } = await moi.auth.getUser(jwt)
  if (eu || !u?.user || u.user.is_anonymous) return reponse({ erreur: 'Connexion requise' }, 401)
  const base = createClient(url, cle('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), SANS_SESSION)
  let corps: Any = {}
  try { corps = await req.json() } catch { return reponse({ erreur: 'Demande illisible' }, 400) }
  const cache: Record<string, number> = {}
  const { data: afer } = await moi.rpc('est_afer')
  const { data: compte } = await base.from('comptes').select('*').eq('user_id', u.user.id).maybeSingle()
  const ctx: Ctx = {
    uid: u.user.id, email: u.user.email || '', admin: afer === true, base, compte: compte || null,
    droit: async (m) => { if (m in cache) return cache[m]; const { data, error } = await moi.rpc('droit', { m }); cache[m] = error ? (afer === true ? 2 : 0) : Number(data) || 0; return cache[m] },
    journal: async (z, action, d) => {
      try { await base.from('gestion').insert({ type: z.journal, id: 'J' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), data: { at: new Date().toISOString(), par: u.user.email, action, ...d } }) } catch { /* le journal ne bloque jamais */ }
    },
  }
  try { return reponse(await traiter(String(corps.action || ''), corps, ctx)) } catch (e) {
    const r = e instanceof Refus ? e : new Refus('Erreur : ' + String((e as Error)?.message || e).slice(0, 200), 500)
    if (r.status >= 500) console.error('administratif :', r.message)
    return reponse({ erreur: r.message }, r.status)
  }
}

if ((globalThis as Any).Deno?.serve) (globalThis as Any).Deno.serve(servir)

/* QG 3D (23/11/2026, maquette « Dépôt » validée par Djalil) : vue « jeu » des équipes, véhicules, outillage et fournitures.
   - Le dépôt AFER en coupe : vestiaire (personnes), parking (véhicules), outillage (matériel), fournitures (6 rayonnages de stock).
   - Les chantiers rangés par famille, chacun dans sa zone : salles de bain, VMC et pompes à chaleur, électricité / rénovation / autres,
     poteaux télécom (zone éloignée). Famille : chantier SDB → salles de bain ; sinon lue dans la catégorie et le nom du chantier.
   - Aucune donnée d'affectation à part : la vue lit et écrit les mêmes lignes « aff » que le Planning global ({r, ch, d, c?, m?}).
     Glisser un pion sur un chantier = l'affecter ce jour-là ; le ramener au dépôt = le retirer de ce jour.
   - Stock : lignes « stock » de la table gestion (AFER seul, aucun SQL), id ST-NNN, {ray, des, u, q, min, empl, fourn}.
     Le lien avec un Excel SharePoint « AFER - Stock dépôt » est la brique suivante (synchro-excel).
   Le temps réel de la table gestion relance RENDER() → la vue se recale, les pions se déplacent.
   Chargé après le script principal de gestion.html (utilise CH, CHI, RES, AFF, AFFR, bloque, clash, gputMany, gdelMany, gt, gid, today…). */
(function(){
"use strict";
const THREE_URL="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js";
const JN=["Dim","Lun","Mar","Mer","Jeu","Ven","Sam"];
const Q={day:null,sel:null,E:null,stage:null,three:null};
const nextOuvre=k=>{let d=PK(k);while(d.getDay()===0||d.getDay()===6)d=addD(d,1);return K(d)};
const semaine=k=>{const d=PK(k),l=addD(d,-((d.getDay()+6)%7));return [0,1,2,3,4].map(i=>K(addD(l,i)))};
const jl=k=>JN[PK(k).getDay()]+" "+PK(k).getDate();
const hexOf=c=>{const m=String(c||"").match(/^#?([0-9a-f]{6})$/i);return m?parseInt(m[1],16):0x6B6F76};
const nrm=s=>String(s||"").normalize("NFD").replace(/[̀-ͯ]/g,"").toLowerCase();

/* familles de chantiers (zones) et rayons du stock */
const FAM={
  sdb:{nom:"Salles de bain",c:0x4C8DF0,css:"#4C8DF0",x:-44,z:-14},
  vmc:{nom:"VMC et pompes à chaleur",c:0xF08A3C,css:"#F08A3C",x:44,z:-14},
  elec:{nom:"Électricité, rénovation et autres",c:0xE2B53A,css:"#E2B53A",x:0,z:-40},
  tel:{nom:"Poteaux télécom",c:0x8D72C9,css:"#8D72C9",x:0,z:-112}};
function famille(c){if(c.sdb)return "sdb";const t=nrm((c.cat||"")+" "+c.nom);
  if(/telecom|poteau|fibre|orange|ftth/.test(t))return "tel";
  if(/vmc|pac\b|pompe|chaleur|clim|ventil|chauffage|chaudiere/.test(t))return "vmc";
  if(/salle de bain|sdb\b|douche/.test(t))return "sdb";return "elec"}
const RAY=[{id:"sdb",nom:"Salle de bain"},{id:"plo",nom:"Plomberie"},{id:"ele",nom:"Électricité"},{id:"vmc",nom:"VMC et PAC"},{id:"tel",nom:"Télécom"},{id:"con",nom:"Consommables"}];
const stockL=()=>Object.entries(gt("stock")).filter(([,a])=>a&&!a._supprime&&a.des).map(([id,a])=>({id,...a,q:num(a.q)??0,min:num(a.min)??0}));
const stockEtat=a=>a.q<=0?"bad":a.q<a.min?"warn":"ok";
function nextStock(){let n=0;Object.keys(gt("stock")).forEach(id=>{const m=String(id).match(/^ST-(\d+)$/);if(m)n=Math.max(n,+m[1])});return "ST-"+String(n+1).padStart(3,"0")}

/* ---------- styles ---------- */
const css=`.qg{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:14px}
@media (max-width:1000px){.qg{grid-template-columns:minmax(0,1fr)}}
.qg-stage{position:relative;border-radius:14px;overflow:hidden;height:min(76vh,720px);min-height:420px;background:linear-gradient(#DDEBF0,#EEF3EE);border:1px solid var(--line)}
.qg-stage canvas{display:block;width:100%;height:100%;touch-action:none;cursor:grab}
.qg-stage canvas.grab{cursor:grabbing}
.qg-lbls{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.qg-l{position:absolute;transform:translate(-50%,-100%);white-space:nowrap;font:700 11px var(--body);color:#2E3238;background:rgba(255,255,255,.92);padding:2px 6px 2px 3px;border-radius:999px;box-shadow:0 1px 3px rgba(0,0,0,.18);display:flex;align-items:center;gap:4px}
.qg-l b{display:inline-grid;place-items:center;width:16px;height:16px;border-radius:50%;color:#fff;font-size:8px}
.qg-l.v{padding-left:6px}.qg-l.dbl{box-shadow:0 0 0 2px #E8890C}.qg-l.clash{box-shadow:0 0 0 2px #D9342B}.qg-l.abs{color:#6B6F76}
.qg-l.ch{font:600 14px var(--display);padding:3px 9px 3px 6px;border-radius:7px;gap:6px}
.qg-l.ch i{width:9px;height:9px;border-radius:50%}.qg-l.ch small{font:700 10px var(--body);color:#5F6B72}
.qg-l.zone{font:700 18px var(--display);letter-spacing:.06em;text-transform:uppercase;background:none;box-shadow:none;color:#2E3238;text-shadow:0 1px 0 rgba(255,255,255,.85)}
.qg-hud{position:absolute;inset:0;pointer-events:none;padding:12px;display:flex;flex-direction:column;gap:10px}
.qg-hud>*{pointer-events:auto}
.qg-top{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-start;justify-content:space-between}
.qg-glass{display:flex;flex-wrap:wrap;gap:4px;background:rgba(255,255,255,.82);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);border-radius:12px;padding:5px;box-shadow:0 4px 18px rgba(20,40,50,.12);color:#2E3238}
.qg-pill{border:0;background:transparent;border-radius:8px;padding:5px 9px;font:600 15px var(--display);cursor:pointer;color:#2E3238;font-variant-numeric:tabular-nums}
.qg-pill[aria-pressed="true"]{background:#2E3238;color:#fff}.qg-pill.auj:not([aria-pressed="true"]){box-shadow:inset 0 0 0 1.5px #2FBFBF}
.qg-kpi{display:flex;flex-direction:column;padding:2px 9px;min-width:58px}
.qg-kpi b{font:700 20px var(--display);line-height:1.05;font-variant-numeric:tabular-nums}.qg-kpi span{font-size:11px;color:#5F6B72}.qg-kpi.al b{color:#B3261E}
.qg-fams{align-self:flex-start;gap:1px}
.qg-fam{display:flex;align-items:center;gap:8px;border:0;background:transparent;border-radius:8px;padding:5px 9px;cursor:pointer;text-align:left;font:600 13px var(--body);color:#2E3238}
.qg-fam:hover{background:#E3F6F6}.qg-fam i{width:10px;height:10px;border-radius:3px;flex:none}.qg-fam small{margin-left:auto;color:#5F6B72;font-weight:700;padding-left:10px}
.qg-load{position:absolute;inset:0;display:grid;place-items:center;color:#5F6B72;font-size:14px}
@media (max-width:700px){.qg-fam{padding:4px 6px;font-size:12px}.qg-fam small{display:none}.qg-kpi{min-width:46px}.qg-kpi b{font-size:16px}}
.qg aside{display:flex;flex-direction:column;gap:14px;min-width:0}
.qg .box h3{margin:0 0 4px;display:flex;align-items:center;gap:8px}.qg .dot{width:12px;height:12px;border-radius:50%;flex:none}
.qg-kv{display:flex;justify-content:space-between;gap:8px;font-size:13px;padding:5px 0;border-bottom:1px dashed var(--line-soft)}
.qg-kv:last-child{border-bottom:0}.qg-kv span:last-child{font-weight:700;text-align:right;min-width:0}.qg-kv.on{background:var(--turq-soft);border-radius:6px;padding-inline:6px}
.qg-tasks{margin:4px 0 0;padding-left:18px;font-size:13px}
.qg-acts{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.qg-stock{display:flex;flex-direction:column;max-height:360px;overflow:auto;margin-top:6px}
.qg-art{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 8px;padding:7px 0;border-bottom:1px solid var(--line-soft)}
.qg-art .n{font-weight:600;font-size:13px;min-width:0}.qg-art .n small{display:block;color:var(--muted);font-weight:600;font-size:11px}
.qg-art .q{display:flex;align-items:center;gap:4px}.qg-art .q b{min-width:52px;text-align:center;font-variant-numeric:tabular-nums}
.qg-gauge{grid-column:1/-1;height:5px;border-radius:3px;background:var(--line-soft);overflow:hidden}.qg-gauge i{display:block;height:100%}
.qg-tag{font:800 10px var(--body);letter-spacing:.05em;text-transform:uppercase;padding:1px 6px;border-radius:4px}
.qg-tag.ok{color:var(--ok);background:var(--ok-bg)}.qg-tag.warn{color:var(--warn);background:var(--warn-bg)}.qg-tag.bad{color:var(--bad);background:var(--bad-bg)}
.qg-form{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px}.qg-form label{display:flex;flex-direction:column;font-size:11px;color:var(--muted);gap:2px;min-width:0}
.qg-form .w{grid-column:1/-1}.qg-form input,.qg-form select{font:13px var(--body);color:var(--fg);background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:5px 7px;min-width:0}`;
const st=document.createElement("style");st.textContent=css;document.head.appendChild(st);

/* ---------- vue ---------- */
function vQg(){
  if(GOK===false)return baseManquante("QG 3D");
  if(!Q.day)Q.day=nextOuvre(today());
  queueMicrotask(mount);
  return `<div class="topline"><div><h2>QG 3D</h2><p>Le dépôt (équipe, véhicules, outillage, fournitures) et les chantiers rangés par famille. Glisse un pion du dépôt vers un chantier pour l'y affecter ce jour-là, ramène-le au dépôt pour le retirer : c'est le même planning que « Planning global ». Clique un rayonnage pour le stock. Fond : glisser pour tourner, clic droit ou Maj pour déplacer, molette pour zoomer.</p></div></div>
  <div class="qg"><div id="qg-host"></div><aside>${fiche()}</aside></div>`}

/* ---------- état du jour (tout vient du planning) ---------- */
function jour(k){
  const resL=resList(r=>r.actif&&r.grp!=="bureau");
  const pos={};
  resL.forEach(r=>{const L=(AFFR[r.id+"|"+k]||[]).filter(a=>CHI[a.ch]).slice().sort((a,b)=>String(b.c||"").localeCompare(String(a.c||""))); // « m » avant « a »
    const chs=[...new Set(L.map(a=>a.ch))];
    pos[r.id]={r,L,ch:chs[0]||null,chs,abs:!L.length&&!!bloque(r.id,k),clash:clash(r.id,k)}});
  const ids=new Set(Object.values(pos).flatMap(p=>p.chs));
  const cache=new Set(((typeof gid==="function"&&gid("reglage","planning"))||{}).cache||[]); // chantiers cachés dans le Planning global : cachés ici aussi, sauf si quelqu'un y est ce jour-là
  const chL=CH.filter(c=>ids.has(c.id)||(!cache.has(c.id)&&!termine(c)&&!c.sansDates&&c.deb<=k&&k<=(c.fin||c.deb)))
    .sort((a,b)=>String(a.code).localeCompare(String(b.code),"fr")).map(c=>({c,fam:famille(c)}));
  return {k,resL,pos,chL,stock:stockL()}}

/* ---------- fiche à droite ---------- */
function fiche(){
  const s=Q.sel,k=Q.day;
  if(s&&s.t==="k")return ficheStock(s.id);
  if(!s){const S=stockL(),al=S.filter(a=>stockEtat(a)!=="ok").length;
    return `<div class="box"><h3>Fiche</h3><p class="note">Clique une personne, un véhicule, un chantier ou un rayonnage du dépôt.</p>
    <div class="qg-kv"><span>Articles en stock</span><span>${S.length}</span></div><div class="qg-kv"><span>Sous le seuil d'alerte</span><span>${al}</span></div></div>`}
  if(s.t==="r"){const r=RES[s.id];if(!r){Q.sel=null;return fiche()}
    const L=(AFFR[r.id+"|"+k]||[]).filter(a=>CHI[a.ch]);
    const tasks=L.flatMap(a=>String(a.m||"").split("\n").map(x=>x.trim()).filter(Boolean).map(x=>(L.length>1?CHI[a.ch].nom+" : ":"")+x));
    const wk=semaine(k).map(d=>{const A=(AFFR[r.id+"|"+d]||[]).filter(a=>CHI[a.ch]);const ab=bloque(r.id,d);
      return `<div class="qg-kv ${d===k?"on":""}"><span>${jl(d)}</span><span>${A.length?A.map(a=>esc(CHI[a.ch].nom)+(a.c?" ("+CRN[a.c].toLowerCase()+")":"")).join(" + "):ab?esc(ab.type||"Absent"):"Au dépôt"}</span></div>`}).join("");
    return `<div class="box"><h3>${r.veh||r.tool?"":`<span class="dot" style="background:${esc(r.ac)}"></span>`}${esc(r.nom)}</h3><p class="note">${esc(r.metier||"")}</p>${wk}
      ${tasks.length?`<div class="note" style="margin-top:8px">Tâches du ${jl(k)} :</div><ul class="qg-tasks">${tasks.map(t=>`<li>${esc(t)}</li>`).join("")}</ul>`:""}
      <div class="qg-acts"><button class="btn sm" data-view="plan">Ouvrir le planning</button></div></div>`}
  const c=CHI[s.id];if(!c){Q.sel=null;return fiche()}
  const f=FAM[famille(c)],L=AFF.filter(a=>a.ch===c.id&&a.d===k);
  return `<div class="box"><h3><span class="dot" style="background:${f.css}"></span>${esc(c.code)} · ${esc(c.nom)}</h3><p class="note">${esc(f.nom)} · ${esc(c.cli.nom)} · ${esc(ligneStatut(c))}${c.avConnu!==false?" · "+Math.round(c.av||0)+" %":""}</p>
    <div class="note" style="margin-top:6px">Le ${jl(k)} :</div>
    ${L.length?L.map(a=>{const r=rs(a.r);return `<div class="qg-kv"><span>${esc(r.nom)}${a.c?" · "+CRN[a.c].toLowerCase():""}</span><span>${nTaches(a.m)?plural(nTaches(a.m),"tâche","tâches"):""}</span></div>`}).join(""):`<p class="note">Personne n'est prévu.</p>`}
    <div class="qg-acts"><button class="btn sm" data-view="plan">Ouvrir le planning</button>${c.sdb?`<button class="btn sm" data-qgsdb="${esc(c.id)}">Ouvrir le suivi SDB</button>`:""}</div></div>`}
function ficheStock(rid){const ry=RAY.find(x=>x.id===rid)||RAY[0],L=stockL().filter(a=>a.ray===ry.id).sort((a,b)=>a.des.localeCompare(b.des,"fr")),al=L.filter(a=>stockEtat(a)!=="ok").length;
return `<div class="box"><h3>Rayon ${esc(ry.nom)}</h3><p class="note">${L.length?(al?plural(al,"article","articles")+" sous le seuil d'alerte.":"Tout est au-dessus du seuil d'alerte."):"Aucun article pour l'instant."} Le lien avec un Excel du stock dans SharePoint arrive à la brique suivante.</p>
    <div class="qg-stock">${L.map(a=>{const e=stockEtat(a),pc=Math.min(100,a.q/((a.min||1)*2)*100);return `<div class="qg-art"><div class="n">${esc(a.des)}<small>${esc(a.id)} · seuil ${a.min} ${esc(a.u||"u")}${a.empl?" · "+esc(a.empl):""} <span class="qg-tag ${e}">${e==="ok"?"OK":e==="warn"?"Bas":"Rupture"}</span></small></div>
      <div class="q"><button class="btn xs" data-qgq="${esc(a.id)}" data-v="-1" aria-label="Sortir 1">−</button><b>${a.q} ${esc(a.u||"u")}</b><button class="btn xs" data-qgq="${esc(a.id)}" data-v="1" aria-label="Entrer 1">+</button></div>
      <div class="qg-gauge"><i style="width:${pc}%;background:${e==="ok"?"#7CB66A":e==="warn"?"#F0A73C":"#E05A4E"}"></i></div></div>`}).join("")}</div>
    <div class="qg-acts"><button class="btn sm" data-qgadd="${ry.id}">+ Article</button></div>
    <div class="qg-acts">${RAY.filter(x=>x.id!==ry.id).map(x=>`<button class="btn xs" data-qgray="${x.id}">${esc(x.nom)}</button>`).join("")}</div></div>`}

/* ---------- écriture dans le planning ---------- */
async function poser(rid,chId,k){
  const r=rs(rid),c=CHI[chId];if(!c)return;
  const ab=bloque(rid,k);if(ab){toast(`${r.nom} est absent le ${fkl(k)} (${ab.type}) : rien n'est changé.`);return}
  const L=(AFFR[rid+"|"+k]||[]);
  if(L.length&&L.every(a=>a.ch===chId))return;
  const autres=L.filter(a=>a.ch!==chId),m=autres.map(a=>a.m).filter(Boolean).join("\n");
  const add=[];
  if(!L.some(a=>a.ch===chId)){const crs=estCoupe(chId,k)?["m","a"]:[null];
    crs.forEach(cr=>{const data={r:rid,ch:chId,d:k};if(cr)data.c=cr;if(m)data.m=m;add.push({type:"aff",id:affId(rid,chId,k,cr),data})})}
  if(add.length&&!(await gputMany(add)))return;
  if(autres.length)await gdelMany("aff",autres.map(a=>a.id));
  const de=[...new Set(autres.map(a=>CHI[a.ch]?CHI[a.ch].nom:a.ch))];
  toast(`${r.nom} → ${c.nom}, ${fkl(k)}${de.length?` (au lieu de ${de.join(" et ")})`:""}${m?" : ses tâches ont suivi, à revoir":""}.`)}
async function retirer(rid,k){
  const r=rs(rid),L=(AFFR[rid+"|"+k]||[]);if(!L.length)return;
  const de=[...new Set(L.map(a=>CHI[a.ch]?CHI[a.ch].nom:a.ch))];
  await gdelMany("aff",L.map(a=>a.id));
  toast(`${r.nom} revient au dépôt le ${fkl(k)} (retiré de ${de.join(" et ")}${L.some(a=>a.m)?", tâches comprises":""}).`)}

/* ---------- moteur 3D (une seule scène, gardée d'un rendu à l'autre) ---------- */
function loadThree(){if(window.THREE)return Promise.resolve();if(Q.three)return Q.three;
  Q.three=new Promise((ok,ko)=>{const s=document.createElement("script");s.src=THREE_URL;s.onload=ok;s.onerror=()=>{Q.three=null;ko()};document.head.appendChild(s)});return Q.three}
function mount(){
  const host=document.getElementById("qg-host");if(!host)return;
  if(!Q.stage){Q.stage=document.createElement("div");Q.stage.className="qg-stage";
    Q.stage.innerHTML=`<canvas aria-label="Vue 3D du dépôt AFER et des chantiers par famille"></canvas><div class="qg-lbls"></div>
      <div class="qg-hud"><div class="qg-top"><div class="qg-glass" id="qg-days" role="group" aria-label="Jour affiché"></div><div class="qg-glass" id="qg-kpis"></div></div>
      <div class="qg-glass qg-fams" id="qg-fams" role="group" aria-label="Aller à une zone"></div></div><div class="qg-load">Chargement de la 3D…</div>`}
  host.appendChild(Q.stage);hud();
  loadThree().then(()=>{if(!Q.E)Q.E=engine(Q.stage);Q.stage.querySelector(".qg-load").hidden=true;Q.E.sync(jour(Q.day));Q.E.run()})
    .catch(()=>{Q.stage.querySelector(".qg-load").textContent="La 3D n'a pas pu se charger (réseau). Le Planning global reste utilisable."})}
function hud(){const k=Q.day,t=today(),W=semaine(k),J=jour(k);
  Q.stage.querySelector("#qg-days").innerHTML=`<button class="qg-pill" data-qgw="-7" aria-label="Semaine précédente">◀</button>${W.map(d=>`<button class="qg-pill ${d===t?"auj":""}" data-qgd="${d}" aria-pressed="${d===k}">${jl(d)}</button>`).join("")}<button class="qg-pill" data-qgw="7" aria-label="Semaine suivante">▶</button>${W.includes(nextOuvre(t))?"":`<button class="qg-pill" data-qgd="${nextOuvre(t)}">Aujourd'hui</button>`}`;
  const P=Object.values(J.pos),pers=P.filter(p=>!p.r.veh&&!p.r.tool),sur=pers.filter(p=>p.ch).length,abs=pers.filter(p=>p.abs).length,veh=P.filter(p=>p.r.veh),al=J.stock.filter(a=>stockEtat(a)!=="ok").length;
  Q.stage.querySelector("#qg-kpis").innerHTML=`<div class="qg-kpi"><b>${sur}</b><span>sur chantier</span></div><div class="qg-kpi"><b>${pers.length-sur-abs}</b><span>au dépôt</span></div><div class="qg-kpi"><b>${abs}</b><span>absent${abs>1?"s":""}</span></div><div class="qg-kpi"><b>${veh.filter(p=>p.ch).length}/${veh.length}</b><span>véhicules sortis</span></div><div class="qg-kpi ${al?"al":""}"><b>${al}</b><span>alertes stock</span></div>`;
  Q.stage.querySelector("#qg-fams").innerHTML=`<button class="qg-fam" data-qggo="dep"><i style="background:#2FBFBF"></i>Dépôt<small>${P.filter(p=>!p.ch&&!p.abs).length}</small></button>`+
    Object.entries(FAM).map(([id,f])=>`<button class="qg-fam" data-qggo="${id}"><i style="background:${f.css}"></i>${f.nom}<small>${J.chL.filter(x=>x.fam===id).length}</small></button>`).join("")+
    `<button class="qg-fam" data-qggo="all"><i style="background:#8F9BA2"></i>Vue d'ensemble</button>`}

function engine(stage){
  const T=THREE,cv=stage.querySelector("canvas"),LB=stage.querySelector(".qg-lbls");
  const R=new T.WebGLRenderer({canvas:cv,antialias:true});R.setPixelRatio(Math.min(2,devicePixelRatio||1));
  R.shadowMap.enabled=true;R.shadowMap.type=T.PCFSoftShadowMap;R.toneMapping=T.ACESFilmicToneMapping;R.toneMappingExposure=1.12;
  const S=new T.Scene();S.background=new T.Color(0xDCEAF0);S.fog=new T.Fog(0xDCEAF0,230,460);
  const cam=new T.PerspectiveCamera(36,1,.5,800);
  S.add(new T.HemisphereLight(0xF4FBFF,0x9DB29A,.85));
  const sun=new T.DirectionalLight(0xFFF2DE,.9);sun.position.set(-40,90,50);sun.castShadow=true;sun.shadow.mapSize.set(4096,4096);
  Object.assign(sun.shadow.camera,{left:-90,right:90,top:80,bottom:-140,far:300});sun.shadow.bias=-.0004;S.add(sun);
  const MC={};const mat=(c,o={})=>{const k=c+JSON.stringify(o);return MC[k]||(MC[k]=new T.MeshStandardMaterial(Object.assign({color:c,roughness:.85,metalness:0},o)))};
  const mesh=(g,c,o)=>{const m=new T.Mesh(g,mat(c,o));m.castShadow=true;m.receiveShadow=true;return m};
  const box=(w,h,d,c,o)=>mesh(new T.BoxGeometry(w,h,d),c,o);
  const cyl=(a,b,h,c,s=20)=>mesh(new T.CylinderGeometry(a,b,h,s),c);
  const at=(m,x,y,z)=>{m.position.set(x,y,z);return m};
  let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
  const GR=0x98C97A;
  const ground=new T.Mesh(new T.PlaneGeometry(700,700),mat(GR));ground.rotation.x=-Math.PI/2;ground.receiveShadow=true;S.add(ground);
  const flat=(geo,c,y,parent=S)=>{const m=new T.Mesh(geo,mat(c));m.rotation.x=-Math.PI/2;m.position.y=y;m.receiveShadow=true;parent.add(m);return m};
  function road(x1,z1,x2,z2,w=4.2){const L=Math.hypot(x2-x1,z2-z1),a=Math.atan2(x2-x1,z2-z1);
    const r=flat(new T.PlaneGeometry(w,L),0x8E989D,.03);r.position.x=(x1+x2)/2;r.position.z=(z1+z2)/2;r.rotation.z=a;
    for(let t=3;t<L-2;t+=4){const d=flat(new T.PlaneGeometry(.22,1.6),0xF2F2EC,.04);d.position.x=x1+(x2-x1)*t/L;d.position.z=z1+(z2-z1)*t/L;d.rotation.z=a}}
  road(0,6,0,-98);road(-1,-4,-30,-12);road(1,-4,30,-12);
  flat(new T.CircleGeometry(7,40),0x8E989D,.025).position.set(0,.025,-4);
  function tree(x,z,s){const g=new T.Group();g.add(at(cyl(.18*s,.25*s,1.4*s,0x7A5638,8),0,.7*s,0));
    const c=[0x6FA35A,0x5C9450,0x7DB065][Math.floor(rnd()*3)];g.add(at(mesh(new T.ConeGeometry(1.4*s,2.6*s,7),c),0,2.4*s,0));g.add(at(mesh(new T.ConeGeometry(1.05*s,2*s,7),c),0,3.5*s,0));g.position.set(x,0,z);S.add(g)}
  const libre=(x,z)=>!(Math.abs(x)<34&&z>-8&&z<36)&&Math.abs(x)>4.5&&Object.entries(FAM).every(([id,f])=>id==="tel"?!(Math.abs(x-f.x)<40&&Math.abs(z-f.z)<12):Math.hypot(x-f.x,z-f.z)>21)&&!(Math.abs(z+12)<4&&Math.abs(x)<34);
  for(let i=0;i<260;i++){const x=(rnd()-.5)*230,z=40-rnd()*190;if(libre(x,z))tree(x,z,.8+rnd()*.6)}
  const labels=[];const lab=(obj,y,html,cls)=>{const el=document.createElement("div");el.className="qg-l "+(cls||"");el.innerHTML=html;LB.appendChild(el);const L={el,obj,y};labels.push(L);return L};
  const unlab=L=>{L.el.remove();labels.splice(labels.indexOf(L),1)};

  /* dépôt en coupe (sans toit) */
  const DEP={x0:-22,x1:22,z0:8,z1:34};const dep=new T.Group();S.add(dep);
  dep.add(at(box(44,.3,26,0xC9CFD1),0,.15,21));
  [[0,8,44,.6],[-22,21,.6,26],[22,21,.6,26]].forEach(([x,z,w,d])=>dep.add(at(box(w,3.2,d,0xF4F6F5),x,1.75,z)));
  dep.add(at(box(44.4,.35,.9,0x2FBFBF),0,3.4,8));[-22,22].forEach(x=>dep.add(at(box(.9,.35,26.4,0x2FBFBF),x,3.4,21)));
  [[-15.5,0x5B7FA6,13,"Vestiaire"],[-3.5,0x8D99A0,11,"Parking"],[6.5,0xC08A2E,9,"Outillage"],[16,0x2FBFBF,11,"Fournitures"]].forEach(([x,c,w,t])=>{
    flat(new T.PlaneGeometry(w-.6,24.6),new T.Color(c).lerp(new T.Color(0xC9CFD1),.55).getHex(),.31,dep).position.set(x,.31,21);
    const o=new T.Object3D();o.position.set(x,0,31.5);dep.add(o);lab(o,.3,t,"v")});
  for(let i=0;i<8;i++)dep.add(at(box(1.3,2.4,.7,[0x5B7FA6,0x6A8DB3][i%2]),-20.6+i*1.55,1.5,8.8));
  for(let i=0;i<4;i++)[0,1,2].forEach(r=>{flat(new T.PlaneGeometry(.15,5),0xF4F4F0,.33,dep).position.set(-9.3+i*3.4,.33,13+r*6.5)});
  dep.add(at(box(6,1,1.4,0x9C7B55),6.5,.8,9.6));dep.add(at(box(6,.12,1.6,0x6D5A45),6.5,1.35,9.6));
  [-5.5,5.5].forEach(x=>dep.add(at(box(.6,4.6,.6,0x2E3238),x,2.3,34.6)));dep.add(at(box(11.6,1.2,.4,0x2E3238),0,4.9,34.6));
  const sign=new T.Object3D();sign.position.set(0,5.6,34.6);dep.add(sign);lab(sign,0,"Dépôt AFER","zone");
  const absBench=at(box(6,.4,1.6,0x9AA3AB),-30,.2,28);S.add(absBench);lab(absBench,.8,"Absents","v");
  // rayonnages de fournitures : un par rayon, cartons verts / orange / rouges selon le stock
  const RACKS={};
  RAY.forEach((ry,i)=>{const g=new T.Group();const x=13+(i%2)*6.6,z=11+Math.floor(i/2)*7.6;
    [-1.6,1.6].forEach(dx=>[-.45,.45].forEach(dz=>g.add(at(box(.12,3,.12,0x37474F),dx,1.5,dz))));
    [.35,1.3,2.25].forEach(y=>g.add(at(box(3.4,.08,1,0x607D8B),0,y,0)));
    g.scale.setScalar(1.25);g.position.set(x,.3,z);dep.add(g);g.traverse(m=>m.userData.rack=ry.id);RACKS[ry.id]={g,boxes:[]};
    const o=new T.Object3D();o.position.set(x,4.4,z);dep.add(o);lab(o,0,ry.nom,"v")});
  const SCOL={ok:0x7CB66A,warn:0xF0A73C,bad:0xE05A4E};
  function drawStock(L){RAY.forEach(ry=>{const K=RACKS[ry.id];K.boxes.forEach(b=>K.g.remove(b));K.boxes=[];
    L.filter(a=>a.ray===ry.id).slice(0,9).forEach((a,j)=>{const lvl=Math.floor(j/3),k=j%3,fill=Math.max(.15,Math.min(1,a.q/((a.min||1)*2))),h=.55*fill+.1;
      const b=at(box(.9,h,.8,SCOL[stockEtat(a)]),-1.05+k*1.05,[.35,1.3,2.25][lvl]+.04+h/2,0);b.userData.rack=ry.id;K.g.add(b);K.boxes.push(b)})})}

  /* zones par famille */
  Object.entries(FAM).forEach(([id,f])=>{const tint=new T.Color(f.c).lerp(new T.Color(GR),.64).getHex();
    if(id==="tel")flat(new T.PlaneGeometry(80,16),tint,.02).position.set(f.x,.02,f.z);
    else{flat(new T.CircleGeometry(19,56),tint,.02).position.set(f.x,.02,f.z);flat(new T.RingGeometry(18.6,19,64),f.c,.025).position.set(f.x,.025,f.z)}
    const o=new T.Object3D();o.position.set(f.x,0,f.z+(id==="tel"?-10:-22));S.add(o);lab(o,0,f.nom,"zone")});
  road(0,-98,0,-104);

  /* chantiers */
  function sdbBuilding(){const g=new T.Group();g.add(at(box(5,6,4.4,0xEDE6DA),0,3,0));
    for(let f=0;f<3;f++)for(let w=0;w<3;w++)g.add(at(box(.9,1,.06,0x3E5566,{roughness:.3}),-1.5+w*1.5,1.4+f*1.8,2.22));
    g.add(at(box(5.2,.35,4.6,FAM.sdb.c),0,6.15,0));return g}
  function house(roof){const g=new T.Group();g.add(at(box(5,3,4.4,0xF2EEE6),0,1.5,0));
    const r=mesh(new T.CylinderGeometry(0,3.9,2,4,1),roof);r.rotation.y=Math.PI/4;r.scale.set(1,1,.82);g.add(at(r,0,4,0));
    g.add(at(box(.9,1.7,.06,0x5A4636),0,.85,2.22));g.add(at(box(1,.8,.06,0x3E5566,{roughness:.3}),-1.6,1.8,2.22));return g}
  function pac(){const g=new T.Group();g.add(at(box(1.6,1.1,.6,0xF7F7F7),0,.6,0));const f=at(cyl(.4,.4,.05,0x37474F),0,.65,.31);f.rotation.x=Math.PI/2;g.add(f);return g}
  function poles(n,len){const g=new T.Group(),P=[];
    for(let i=0;i<n;i++){const x=-len/2+i*len/(n-1);g.add(at(cyl(.18,.24,8,0x8A6A4A,10),x,4,0));g.add(at(box(1.8,.14,.14,0x6D5338),x,7.4,0));P.push(x)}
    for(let i=0;i<n-1;i++)[-.7,.7].forEach(o=>{const a=new T.Vector3(P[i]+o,7.5,0),b=new T.Vector3(P[i+1]+o,7.5,0),pts=[];for(let t=0;t<=10;t++){const v=a.clone().lerp(b,t/10);v.y-=Math.sin(Math.PI*t/10)*.5;pts.push(v)}
      g.add(new T.Line(new T.BufferGeometry().setFromPoints(pts),new T.LineBasicMaterial({color:0x2E3238})))});return g}
  function chantierObj(fam){const g=fam==="sdb"?sdbBuilding():fam==="vmc"?(()=>{const h=house(0xB5533C),u=pac();u.position.set(3.4,0,.6);h.add(u);return h})():fam==="elec"?(()=>{const h=house(0x6B7B8C);h.add(at(box(.9,1.6,.5,0xD9D9D9),3,.8,1));return h})():poles(4,12);
    S.add(g);const tel=fam==="tel",r1=tel?1.6:5.2,r2=tel?2.2:5.8;
    const pad=tel?null:flat(new T.CircleGeometry(4.6,40),0xE6EAE4,.035);
    const rb=new T.Mesh(new T.RingGeometry(r1,r2,48),new T.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:.45}));rb.rotation.x=-Math.PI/2;S.add(rb);
    const ring=flat(new T.RingGeometry(r1,r2,48,1,Math.PI/2,.01),0xA8D40A,.05);
    const o=new T.Object3D();S.add(o);return {g,pad,rb,ring,o,fam,av:-1,L:lab(o,tel?9.2:fam==="sdb"?7.4:6,"","ch")}}
  function siteSlot(fam,i,n){const f=FAM[fam];if(fam==="tel"){const w=Math.min(18,72/Math.max(n,1));return [f.x-(n-1)*w/2+i*w,f.z]}
    if(n===1)return [f.x,f.z-3];if(n<=6){const a=-Math.PI/2+i*2*Math.PI/n;return [f.x+Math.cos(a)*9,f.z+Math.sin(a)*8-1]}
    const inner=Math.min(6,Math.ceil(n/2)),ri=i<inner?7:14.5,m=i<inner?inner:n-inner,j=i<inner?i:i-inner,a=-Math.PI/2+j*2*Math.PI/m+(i<inner?0:Math.PI/m);return [f.x+Math.cos(a)*ri*.62,f.z+Math.sin(a)*ri*.55]}

  /* pions */
  function person(r){const g=new T.Group(),col=hexOf(r.ac);
    [-.17,.17].forEach(x=>g.add(at(box(.24,.7,.28,0x2E3238),x,.35,0)));
    g.add(at(cyl(.36,.4,.85,0x3C4A55,14),0,1.1,0));g.add(at(cyl(.405,.42,.18,0xF2C230,14),0,1.15,0));
    g.add(at(mesh(new T.SphereGeometry(.3,16,12),0xEBC2A0),0,1.8,0));
    const hc=r.grp==="externe"?0xF4F4F4:col;g.add(at(mesh(new T.SphereGeometry(.34,16,10,0,Math.PI*2,0,Math.PI/2),hc),0,1.9,0));g.add(at(cyl(.42,.42,.05,hc,16),0,1.9,0));return g}
  function van(r){const g=new T.Group(),L=3.4,nac=/nacelle/i.test(r.nom+" "+r.metier);
    g.add(at(box(1.7,1.4,L,0xF5F7F8,{roughness:.5}),0,1.1,0));g.add(at(box(1.72,.25,L*.98,0x2FBFBF),0,1.05,0));
    g.add(at(box(1.5,.6,.06,0x2B3A44,{roughness:.2}),0,1.45,L/2+.01));
    [[-.82,L/2-.7],[.82,L/2-.7],[-.82,-L/2+.7],[.82,-L/2+.7]].forEach(([x,z])=>{const w=at(cyl(.36,.36,.3,0x22272B,14),x,.36,z);w.rotation.z=Math.PI/2;g.add(w)});
    if(nac){g.add(at(box(.4,.4,2.6,0xF0A73C),0,2.1,-.4));g.add(at(box(1,.7,.9,0xF0A73C),0,2.3,-1.6))}return g}
  function crate(r){const g=new T.Group();g.add(at(box(1.1,.75,.8,0xC08A2E),0,.38,0));g.add(at(box(1.15,.1,.85,0x2E3238),0,.78,0));return g}
  const CHS={},PI={};let SITES={};
  let orbit={th:.12,ph:.86,dist:150,tx:0,tz:-26},flyA=null,first=true;
  function fly(tx,tz,dist,ph){flyA={from:{...orbit},to:{th:orbit.th,ph,dist,tx,tz},t0:performance.now()}}
  function sync(J){
    drawStock(J.stock);
    // chantiers du jour, rangés dans la zone de leur famille
    const parFam={};J.chL.forEach(x=>(parFam[x.fam]=parFam[x.fam]||[]).push(x.c));const vus=new Set();SITES={};
    Object.entries(parFam).forEach(([fam,L])=>L.forEach((c,i)=>{vus.add(c.id);let o=CHS[c.id];if(o&&o.fam!==fam){S.remove(o.g);S.remove(o.rb);S.remove(o.ring);if(o.pad)S.remove(o.pad);S.remove(o.o);unlab(o.L);o=null}
      if(!o){o=CHS[c.id]=chantierObj(fam);o.g.traverse(m=>m.userData.ch=c.id)}
      const [x,z]=siteSlot(fam,i,L.length),tel=fam==="tel",sz=tel?z+5:z+4.6;o.g.position.set(x,0,z);if(o.pad)o.pad.position.set(x,.035,sz);o.rb.position.set(x,.045,sz);o.ring.position.set(x,.05,sz);o.o.position.set(x,0,tel?z-5:z-4.6);
      const av=Math.max(0,Math.min(100,Math.round(c.av||0)));if(av!==o.av){o.av=av;o.ring.geometry.dispose();o.ring.geometry=new T.RingGeometry(tel?1.6:5.2,tel?2.2:5.8,48,1,Math.PI/2,Math.max(.01,av/100*Math.PI*2))}
      const n=J.resL.filter(r=>J.pos[r.id].chs.includes(c.id)&&!r.veh&&!r.tool).length;
      o.L.el.innerHTML=`<i style="background:${FAM[fam].css}"></i>${esc(c.code)} · ${esc(c.nom.replace(/^Chantier /,""))}<small>${c.avConnu!==false?av+" % · ":""}${n?n+" pers.":"personne"}</small>`;
      SITES[c.id]={x,z:sz,r:tel?6:6.5,tel}}));
    Object.keys(CHS).forEach(id=>{if(!vus.has(id)){const o=CHS[id];S.remove(o.g);S.remove(o.rb);S.remove(o.ring);if(o.pad)S.remove(o.pad);S.remove(o.o);unlab(o.L);delete CHS[id]}});
    // pions
    const vr=new Set(),par={};
    J.resL.forEach(r=>{const p=J.pos[r.id];vr.add(r.id);const w=p.ch&&SITES[p.ch]?p.ch:p.abs?"_abs":"_dep";(par[w]=par[w]||[]).push(p)});
    Object.keys(PI).forEach(id=>{if(!vr.has(id)){S.remove(PI[id].g);unlab(PI[id].L);delete PI[id]}});
    Object.entries(par).forEach(([w,L])=>{const typ=p=>p.r.veh?2:p.r.tool?1:0;L.sort((a,b)=>typ(a)-typ(b)||a.r.nom.localeCompare(b.r.nom,"fr"));const cnt=[0,0,0];
      L.forEach((p,i)=>{const t=typ(p),j=cnt[t]++;let x,z;
        if(w==="_dep"){if(t===0){x=-20+(j%5)*2.1;z=13+Math.floor(j/5)*2.4}else if(t===2){x=-7.6+(j%4)*3.4;z=13+Math.floor(j/4)*6.5}else{x=4.3+(j%3)*2.1;z=13+Math.floor(j/3)*2}}
        else if(w==="_abs"){x=-32.4+(j%6)*1.3;z=29.6+Math.floor(j/6)*1.4}
        else{const s=SITES[w],n=L.length,a=Math.PI*.12+i*Math.PI*.76/Math.max(n-1,1),rr=t===2?5.4:t===1?3.4:4;x=s.x+Math.cos(a)*rr*(s.tel?2.2:1);z=s.z+Math.sin(a)*rr*(s.tel?.55:1)}
        let o=PI[p.r.id];if(!o){const g=p.r.veh?van(p.r):p.r.tool?crate(p.r):person(p.r);g.traverse(m=>m.userData.r=p.r.id);S.add(g);g.position.set(x,0,z);
          o=PI[p.r.id]={g,r:p.r,tx:x,tz:z,L:lab(g,p.r.veh?2.4:2.5,p.r.veh||p.r.tool?esc(p.r.nom):`<b style="background:${esc(p.r.ac)}">${esc(initials(p.r.nom))}</b>${esc(p.r.nom)}`,p.r.veh||p.r.tool?"v":"")}}
        if(!(drag&&drag.r===p.r.id)){o.tx=x;o.tz=z}o.where=w;
        o.L.el.classList.toggle("dbl",p.chs.length>1&&!p.clash);o.L.el.classList.toggle("clash",!!p.clash);o.L.el.classList.toggle("abs",p.abs)})});
    if(first){first=false;Object.values(PI).forEach(o=>o.g.position.set(o.tx,0,o.tz))}}
  // caméra et interactions
  const ray=new T.Raycaster(),ndc=new T.Vector2(),pl=new T.Plane(new T.Vector3(0,1,0),0),hit=new T.Vector3(),v3=new T.Vector3();
  let drag=null,rot=null,moved=0,pinch=null;const ptrs=new Map();
  const pick=e=>{const b=cv.getBoundingClientRect();ndc.set((e.clientX-b.left)/b.width*2-1,-(e.clientY-b.top)/b.height*2+1);ray.setFromCamera(ndc,cam)};
  const sol=e=>{pick(e);return ray.ray.intersectPlane(pl,hit)?hit.clone():null};
  cv.addEventListener("contextmenu",e=>e.preventDefault());
  cv.addEventListener("pointerdown",e=>{cv.setPointerCapture(e.pointerId);ptrs.set(e.pointerId,e);flyA=null;
    if(ptrs.size===2){drag=null;rot=null;const [a,b]=[...ptrs.values()];pinch={d:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY),dist:orbit.dist};return}
    pick(e);moved=0;const h=ray.intersectObjects(S.children,true).find(h=>h.object.userData.r||h.object.userData.ch||h.object.userData.rack);
    if(h&&h.object.userData.r&&e.button===0){drag={r:h.object.userData.r,x:e.clientX,y:e.clientY};cv.classList.add("grab");return}
    rot={x:e.clientX,y:e.clientY,o:{...orbit},hit:h?h.object.userData:null,pan:e.button===2||e.shiftKey}});
  cv.addEventListener("pointermove",e=>{if(ptrs.has(e.pointerId))ptrs.set(e.pointerId,e);
    if(pinch&&ptrs.size===2){const [a,b]=[...ptrs.values()];orbit.dist=Math.min(240,Math.max(22,pinch.dist*pinch.d/Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY))));return}
    if(drag){moved=Math.max(moved,Math.hypot(e.clientX-drag.x,e.clientY-drag.y));const p=sol(e),o=PI[drag.r];if(p&&o&&moved>4){o.tx=p.x;o.tz=p.z;o.lift=true}return}
    if(rot){moved=Math.max(moved,Math.hypot(e.clientX-rot.x,e.clientY-rot.y));
      if(rot.pan){const k=orbit.dist/600,dx=(e.clientX-rot.x)*k,dz=(e.clientY-rot.y)*k;orbit.tx=rot.o.tx-dx*Math.cos(orbit.th)-dz*Math.sin(orbit.th);orbit.tz=rot.o.tz+dx*Math.sin(orbit.th)-dz*Math.cos(orbit.th)}
      else{orbit.th=rot.o.th-(e.clientX-rot.x)*.005;orbit.ph=Math.min(1.25,Math.max(.35,rot.o.ph-(e.clientY-rot.y)*.004))}}});
  const cible=p=>{if(!p)return null;if(p.x>DEP.x0&&p.x<DEP.x1&&p.z>DEP.z0&&p.z<DEP.z1+2)return "_dep";let best=null,bd=1e9;
    Object.entries(SITES).forEach(([id,s])=>{const k=Math.hypot(p.x-s.x,(p.z-s.z)*(s.tel?2.5:1));if(k<s.r*(s.tel?2.6:1)&&k<bd){bd=k;best=id}});return best};
  cv.addEventListener("pointerup",e=>{ptrs.delete(e.pointerId);if(ptrs.size<2)pinch=null;cv.classList.remove("grab");
    if(drag){const d=drag;drag=null;const o=PI[d.r];if(o)o.lift=false;Q.sel={t:"r",id:d.r};
      if(moved>4){const t=cible(sol(e));if(t==="_dep"){retirer(d.r,Q.day).then(RENDER);return}if(t){poser(d.r,t,Q.day).then(RENDER);return}}
      RENDER();return}
    if(rot&&moved<=4){const h=rot.hit;Q.sel=h&&h.ch?{t:"c",id:h.ch}:h&&h.rack?{t:"k",id:h.rack}:null;RENDER()}rot=null});
  cv.addEventListener("pointercancel",e=>{ptrs.delete(e.pointerId);pinch=null;if(drag){drag=null;RENDER()}rot=null});
  cv.addEventListener("wheel",e=>{e.preventDefault();flyA=null;orbit.dist=Math.min(240,Math.max(22,orbit.dist*(1+e.deltaY*.0012)))},{passive:false});
  const reduce=matchMedia("(prefers-reduced-motion: reduce)").matches,clock=new T.Clock();let on=false;
  function tick(){if(!stage.isConnected||VIEW!=="qg"){on=false;return}
    const t=clock.getElapsedTime(),w=stage.clientWidth,h=stage.clientHeight,pr=R.getPixelRatio();
    if(cv.width!==Math.round(w*pr)||cv.height!==Math.round(h*pr)){R.setSize(w,h,false);cam.aspect=w/Math.max(h,1);cam.updateProjectionMatrix()}
    if(flyA){const k=Math.min(1,(performance.now()-flyA.t0)/(reduce?1:900)),e=k<.5?2*k*k:1-Math.pow(-2*k+2,2)/2;["th","ph","dist","tx","tz"].forEach(p=>orbit[p]=flyA.from[p]+(flyA.to[p]-flyA.from[p])*e);if(k>=1)flyA=null}
    const o=orbit,D=o.dist*Math.max(1,1.2/cam.aspect);cam.position.set(o.tx+D*Math.sin(o.ph)*Math.sin(o.th),D*Math.cos(o.ph),o.tz+D*Math.sin(o.ph)*Math.cos(o.th));cam.lookAt(o.tx,0,o.tz);
    Object.values(PI).forEach(P=>{const g=P.g,dx=P.tx-g.position.x,dz=P.tz-g.position.z,dist=Math.hypot(dx,dz);
      const sp=reduce||P.lift?dist:Math.min(dist,Math.max(.12,dist*.06));if(dist>.02){g.position.x+=dx/dist*sp;g.position.z+=dz/dist*sp}
      const moving=dist>.3;if(moving&&!P.lift)g.rotation.y=Math.atan2(dx,dz);else if(P.r.veh&&P.where==="_dep")g.rotation.y+=(Math.PI-g.rotation.y)*.1;
      const y=P.lift?1.4:(!P.r.veh&&!P.r.tool&&moving&&!reduce?Math.abs(Math.sin(t*12))*.15:0);g.position.y+=(y-g.position.y)*.3});
    const near=orbit.dist<125;
    labels.forEach(L=>{L.obj.getWorldPosition(v3);v3.y+=L.y;v3.project(cam);const c=L.el.classList,vis=v3.z<1&&(c.contains("zone")||c.contains("ch")||near);
      L.el.style.display=vis?"":"none";if(vis){L.el.style.left=(v3.x+1)/2*w+"px";L.el.style.top=(1-v3.y)/2*h+"px"}});
    R.render(S,cam);requestAnimationFrame(tick)}
  // pour les tests : position à l'écran d'un pion, d'un chantier ou du dépôt ; zone où un pion est placé
  function scr(kind,id){let p;if(kind==="r"){const o=PI[id];if(!o)return null;p=o.g.position.clone();p.y=1.2}else if(id==="_dep")p=new T.Vector3(-14,0,20);else{const s=SITES[id];if(!s)return null;p=new T.Vector3(s.x,0,s.z)}
    p.project(cam);const b=cv.getBoundingClientRect();return {x:b.left+(p.x+1)/2*b.width,y:b.top+(1-p.y)/2*b.height}}
  const where=id=>PI[id]?PI[id].where:null;
  return {sync,scr,where,fly,run(){if(!on){on=true;requestAnimationFrame(tick)}},get sites(){return SITES}}}

/* ---------- clics (barre du jour, zones, fiche, stock) ---------- */
document.addEventListener("click",async e=>{if(VIEW!=="qg")return;const t=e.target.closest("[data-qgd],[data-qgw],[data-qggo],[data-qgsdb],[data-qgq],[data-qgadd],[data-qgray]");if(!t)return;
  if(t.dataset.qgd){Q.day=t.dataset.qgd;RENDER()}
  else if(t.dataset.qgw){Q.day=K(addD(PK(Q.day),+t.dataset.qgw));RENDER()}
  else if(t.dataset.qggo){if(!Q.E)return;const g=t.dataset.qggo;if(g==="all")Q.E.fly(0,-26,150,.86);else if(g==="dep")Q.E.fly(0,21,58,.9);else{const f=FAM[g];Q.E.fly(f.x,f.z+2,g==="tel"?80:62,.92)}}
  else if(t.dataset.qgsdb)openSdb(t.dataset.qgsdb);
  else if(t.dataset.qgq){const a=stockL().find(x=>x.id===t.dataset.qgq);if(!a)return;const q=Math.max(0,a.q+ +t.dataset.v);const d={...gid("stock",a.id),q,maj:new Date().toISOString()};
    if(await gputMany([{type:"stock",id:a.id,data:d}]))toast(`${a.des} : ${q} ${a.u||"u"} en stock.`)}
  else if(t.dataset.qgadd)ajoutArticle(t.dataset.qgadd);
  else if(t.dataset.qgray){Q.sel={t:"k",id:t.dataset.qgray};RENDER()}});
// ajout d'un article : fenêtre (le tableau de bord ne se redessine pas pendant la saisie)
function ajoutArticle(rayId){const ry=RAY.find(x=>x.id===rayId)||RAY[0];
  const p=openModal(`<h3>Nouvel article · rayon ${esc(ry.nom)}</h3><div class="note">Enregistré dans l'appli (AFER seul). Le lien avec un Excel du stock dans SharePoint arrive ensuite.</div>
    <div class="qg-form"><label class="w">Désignation<input id="qg-f-des" maxlength="120" placeholder="Receveur extra-plat 90 × 120"></label>
    <label>Quantité<input id="qg-f-q" type="number" step="any" min="0" value="0"></label><label>Seuil d'alerte<input id="qg-f-min" type="number" step="any" min="0" value="1"></label>
    <label>Unité<input id="qg-f-u" maxlength="12" value="u"></label><label>Emplacement<input id="qg-f-empl" maxlength="40" placeholder="Étagère 2"></label>
    <label class="w">Fournisseur<input id="qg-f-fourn" maxlength="60"></label></div>
    <div class="acts"><button class="btn sm" data-x>Annuler</button><button class="btn sm pri" data-ok>Ajouter l'article</button></div>`);
  setTimeout(()=>{const i=p.querySelector("#qg-f-des");if(i)i.focus()},0);
  p.querySelector("[data-ok]").onclick=async()=>{const v=id=>(p.querySelector("#"+id)||{}).value||"";const des=v("qg-f-des").trim();if(!des){toast("Écris la désignation de l'article.");return}
    const id=nextStock(),data={ray:ry.id,des,u:v("qg-f-u").trim()||"u",q:num(v("qg-f-q"))??0,min:num(v("qg-f-min"))??0,empl:v("qg-f-empl").trim(),fourn:v("qg-f-fourn").trim(),cree:new Date().toISOString()};
    closeFloat();if(await gputMany([{type:"stock",id,data}]))toast(`Article ${id} ajouté : ${des}.`)}}

/* ---------- branchement dans gestion.html ---------- */
VIEWS.qg=vQg;TITRES.qg="QG 3D";
window.QG=Q; // pour les tests
if(!document.querySelector('.nav[data-view="qg"]')){const p=document.querySelector('.nav[data-view="plan"]');if(p){const b=document.createElement("button");b.className="nav";b.dataset.view="qg";b.textContent="QG 3D";p.after(b)}}
if(location.hash==="#qg"&&typeof C!=="undefined"&&C)setView("qg");
})();

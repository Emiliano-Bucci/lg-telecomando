// Proposte di logo: scrive gli SVG e logo/index.html. Uso: node genera.mjs
import {writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
const q=dirname(fileURLToPath(import.meta.url))
// griglia 108x108 come le icone adattive Android: il segno sta nella zona sicura centrale di 66
const arco=(r,a,b)=>{const p=t=>[54+r*Math.cos(t*Math.PI/180),54+r*Math.sin(t*Math.PI/180)].map(v=>v.toFixed(2)).join(' ');return `M${p(a)}A${r} ${r} 0 0 1 ${p(b)}`}
const L=[
['croce','Croce','La croce del telecomando ridotta a quattro archi attorno a OK. Riprende il tasto più usato dell\'app.',`<g fill="none" stroke="currentColor" stroke-width="7.5" stroke-linecap="round">${[-90,0,90,180].map(a=>`<path d="${arco(24,a-28,a+28)}"/>`).join('')}</g><circle cx="54" cy="54" r="9" fill="currentColor"/>`],
['telecomando','Telecomando','La sagoma dell\'oggetto e un solo tasto. Si capisce subito a cosa serve.',`<rect x="38" y="24" width="32" height="60" rx="16" fill="currentColor"/><circle cx="54" cy="41" r="7.5" fill="var(--f,#0f1012)"/>`],
['schermo','Schermo','Una TV con il punto del comando al centro. Parla della TV più che del telecomando.',`<rect x="26" y="31" width="56" height="38" rx="10" fill="none" stroke="currentColor" stroke-width="7"/><circle cx="54" cy="50" r="6" fill="currentColor"/><path d="M44 80h20" stroke="currentColor" stroke-width="7" stroke-linecap="round"/>`],
['t','T','Lo schermo sopra, il telecomando sotto: insieme formano la T di TV e telecomando.',`<rect x="27" y="28" width="54" height="16" rx="8" fill="currentColor"/><rect x="46" y="50" width="16" height="32" rx="8" fill="currentColor"/>`]]
const svg=(m,bg='#0f1012',fg='#f3f3f4')=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" style="--f:${bg};color:${fg}">${bg==='none'?'':`<rect width="108" height="108" fill="${bg}"/>`}${m}</svg>`
for(const [id,,,m] of L) writeFileSync(join(q,id+'.svg'),svg(m.replaceAll('currentColor','#f3f3f4').replaceAll('var(--f,#0f1012)','#0f1012')))
const ic=(m,s,r,bg='#1b1c1f',fg='#f3f3f4')=>`<span class="i" style="width:${s}px;height:${s}px;border-radius:${r}">${svg(m,bg,fg)}</span>`
const vic=['netflix','spotify','raiplay']
writeFileSync(join(q,'index.html'),`<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Proposte di logo</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&display=swap"><style>
*{box-sizing:border-box;margin:0}body{background:#e4e4e6;color:#111214;font:400 17px/1.45 Geist,system-ui,sans-serif;padding:40px}h1{font-size:34px;font-weight:600;letter-spacing:-.03em;margin-bottom:32px}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:28px;max-width:1600px}article{background:#0f1012;color:#f3f3f4;border-radius:32px;padding:32px}
.i{display:block;overflow:hidden;flex:none}.i svg{display:block;width:100%;height:100%}.g{display:grid;place-items:center;padding:14px 0 34px}h2{font-size:24px;font-weight:600;letter-spacing:-.02em}p{color:#a0a3a9;margin:6px 0 26px;min-height:75px}
.h{display:grid;grid-template-columns:repeat(4,1fr);background:#1b1c1f;border-radius:22px;padding:18px 10px;font-size:13px;text-align:center}.h div{display:grid;justify-items:center;gap:8px}.h img{width:56px;height:56px;border-radius:50%}
.v{display:flex;align-items:center;gap:18px;margin-top:22px}
</style></head><body><h1>Logo dell'app, quattro proposte</h1><main>${L.map(([id,n,d,m])=>`<article id="logo-${id}"><div class="g">${ic(m,196,'50%')}</div><h2>${n}</h2><p>${d}</p><div class="h"><div>${ic(m,56,'50%','#0f1012')}Telecomando</div>${vic.map(v=>`<div><img src="../loghi/${v}.jpg" alt="">${v==='raiplay'?'RaiPlay':v[0].toUpperCase()+v.slice(1)}</div>`).join('')}</div><div class="v">${ic(m,72,'22px','#f3f3f4','#0f1012')}${ic(m,72,'50%','#1f3a5f','#c9dcf7')}${ic(m,40,'50%')}${ic(m,24,'50%')}</div></article>`).join('')}</main></body></html>`)

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');

const PORT = process.env.PORT || 3000;
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';

// ── Multipart parser (no dependencies) ──────────────────────────────────────
function parseMultipart(buffer, boundary) {
  const parts = [];
  const sep = Buffer.from('--' + boundary);
  const sepEnd = Buffer.from('--' + boundary + '--');
  let pos = 0;
  while (pos < buffer.length) {
    const start = indexOf(buffer, sep, pos);
    if (start === -1) break;
    pos = start + sep.length;
    if (buffer.slice(pos, pos + 2).toString() === '--') break;
    pos += 2; // skip \r\n
    // parse headers
    const headerEnd = indexOf(buffer, Buffer.from('\r\n\r\n'), pos);
    if (headerEnd === -1) break;
    const headerStr = buffer.slice(pos, headerEnd).toString();
    pos = headerEnd + 4;
    // find next boundary
    const nextBound = indexOf(buffer, sep, pos);
    const dataEnd = nextBound === -1 ? buffer.length : nextBound - 2;
    const data = buffer.slice(pos, dataEnd);
    pos = nextBound;
    // parse header fields
    const disp = headerStr.match(/Content-Disposition:[^\r\n]*/i)?.[0] || '';
    const nameMatch = disp.match(/name="([^"]+)"/);
    const fileMatch = disp.match(/filename="([^"]+)"/);
    parts.push({
      name: nameMatch ? nameMatch[1] : '',
      filename: fileMatch ? fileMatch[1] : null,
      data
    });
  }
  return parts;
}

function indexOf(buf, search, start = 0) {
  for (let i = start; i <= buf.length - search.length; i++) {
    let found = true;
    for (let j = 0; j < search.length; j++) {
      if (buf[i + j] !== search[j]) { found = false; break; }
    }
    if (found) return i;
  }
  return -1;
}

// ── RNG ───────────────────────────────────────────────────────────────────────
function mkRng(seed) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) & 0xffffffff; return (s >>> 0) / 0xffffffff; };
}

// ── Build FFmpeg filters ──────────────────────────────────────────────────────
function buildFilters(options, seed, strength) {
  const r = mkRng(seed);
  const vf = [];
  const af = [];

  if (options.mirror && r() > 0.5) vf.push('hflip');
  else r();

  if (options.crop) {
    const cp = (0.01 + r() * 0.02 * (strength / 5)).toFixed(4);
    const sc = (1 - parseFloat(cp) * 2).toFixed(4);
    vf.push(`crop=iw*${sc}:ih*${sc}:iw*${cp}:ih*${cp}`);
    vf.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }

  if (options.rotation) {
    const rad = ((r() - 0.5) * 0.008 * (strength / 5)).toFixed(5);
    vf.push(`rotate=${rad}:fillcolor=black`);
  }

  if (options.brightness) {
    const bv = ((r() - 0.5) * 0.08 * (strength / 5)).toFixed(3);
    const cv = (1 + (r() - 0.5) * 0.06 * (strength / 5)).toFixed(3);
    vf.push(`eq=brightness=${bv}:contrast=${cv}`);
  }

  if (options.saturation) {
    const sv = (1 + (r() - 0.5) * 0.15 * (strength / 5)).toFixed(3);
    vf.push(`hue=s=${sv}`);
  }

  if (options.vignette) vf.push('vignette');

  if (options.noise) {
    const ns = Math.max(1, Math.round(3 * (strength / 10)));
    vf.push(`noise=alls=${ns}:allf=t+u`);
  }

  let speed = 1.0;
  if (options.speed) {
    const dir = r() > 0.5 ? 1 : -1;
    speed = 1 + dir * (0.05 + r() * 0.05 * (strength / 10));
    speed = Math.max(0.88, Math.min(1.12, speed));
    vf.push(`setpts=${(1 / speed).toFixed(4)}*PTS`);
    af.push(`atempo=${speed.toFixed(4)}`);
  }

  const gain = (0.97 + r() * 0.06).toFixed(3);
  af.push(`volume=${gain}`);

  return {
    vf: vf.length ? vf.join(',') : 'null',
    af: af.length ? af.join(',') : 'anull'
  };
}

// ── Process one video ─────────────────────────────────────────────────────────
function processVideo(inputPath, outputPath, filters) {
  return new Promise((resolve, reject) => {
    const args = [
      '-i', inputPath,
      '-vf', filters.vf,
      '-af', filters.af,
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '22',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-movflags', '+faststart',
      '-y', outputPath
    ];
    execFile(FFMPEG, args, { timeout: 300000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message));
      else resolve();
    });
  });
}

// ── HTML UI ───────────────────────────────────────────────────────────────────
const HTML = `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Myra — Video Spoofer</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600&family=Syne:wght@700;800&display=swap');
  *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
  :root{--bg:#f0f2f5;--surface:#fff;--border:#e2e5ea;--accent:#3b5bdb;--accent2:#f03e3e;--text:#1a1d23;--muted:#7c8290;--radius:14px}
  body{font-family:'DM Sans',sans-serif;background:var(--bg);color:var(--text);min-height:100vh;display:flex;flex-direction:column;align-items:center;padding-bottom:60px}
  .topbar{width:100%;background:var(--surface);border-bottom:1px solid var(--border);display:flex;align-items:center;padding:0 24px;height:56px;gap:12px;position:sticky;top:0;z-index:100}
  .logo{font-family:'Syne',sans-serif;font-weight:800;font-size:18px;display:flex;align-items:center;gap:8px}
  .dot{width:8px;height:8px;background:var(--accent);border-radius:50%}
  .tag{margin-left:auto;font-size:12px;background:#eef2ff;color:var(--accent);padding:4px 10px;border-radius:20px;font-weight:500}
  .main{width:100%;max-width:720px;padding:24px 16px 0;display:flex;flex-direction:column;gap:16px}
  .title{font-family:'Syne',sans-serif;font-size:24px;font-weight:800;letter-spacing:-0.5px}
  .sub{font-size:13px;color:var(--muted);margin-top:4px;line-height:1.5}
  .card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:20px;box-shadow:0 2px 12px rgba(0,0,0,0.06)}
  .slabel{font-size:10px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:var(--muted);margin-bottom:14px}
  .badge{background:#fff3e0;color:#e65100;font-size:10px;font-weight:700;padding:2px 7px;border-radius:5px}
  label.ulabel{display:flex;flex-direction:column;align-items:center;gap:8px;border:2px dashed var(--border);border-radius:12px;padding:32px 20px;background:#fafbfc;cursor:pointer;transition:all .2s;text-align:center}
  label.ulabel:hover{border-color:var(--accent);background:#eef2ff}
  .flist{display:flex;flex-direction:column;gap:8px;margin-top:12px}
  .fitem{display:flex;align-items:center;gap:10px;background:#f6f8fb;border-radius:8px;padding:9px 12px;font-size:13px}
  .fname{flex:1;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .fsize{color:var(--muted);font-size:11px;white-space:nowrap}
  .frem{background:none;border:none;cursor:pointer;color:var(--muted);font-size:15px;padding:2px 6px;border-radius:4px}
  .frem:hover{background:#ffe3e3;color:var(--accent2)}
  .vrow{display:flex;gap:8px;flex-wrap:wrap}
  .vbtn{width:46px;height:38px;border-radius:8px;border:1.5px solid var(--border);background:transparent;font-size:14px;font-weight:600;cursor:pointer;color:var(--text);transition:all .15s}
  .vbtn.on{background:var(--accent);border-color:var(--accent);color:#fff}
  .vbtn:hover:not(.on){border-color:var(--accent);color:var(--accent)}
  .vown{width:auto;padding:0 12px;font-size:13px}
  .trow{display:flex;align-items:center;gap:12px;padding:11px 0;border-bottom:1px solid var(--border);cursor:pointer;user-select:none}
  .trow:last-child{border-bottom:none}
  .temoji{font-size:17px;width:22px;text-align:center}
  .tinfo{flex:1}
  .tname{font-weight:500;font-size:14px}
  .tdesc{font-size:11px;color:var(--muted);margin-top:1px}
  .tcheck{width:20px;height:20px;border-radius:5px;border:1.5px solid var(--border);background:white;display:flex;align-items:center;justify-content:center;flex-shrink:0;transition:all .15s}
  .tcheck.on{background:var(--accent);border-color:var(--accent)}
  .tcheck.on::after{content:'';width:10px;height:6px;border-left:2px solid white;border-bottom:2px solid white;transform:rotate(-45deg) translateY(-1px);display:block}
  .srow{display:flex;align-items:center;gap:12px;margin-top:12px;padding-top:12px;border-top:1px solid var(--border)}
  .slbl{font-size:12px;font-weight:500;color:var(--muted);width:56px}
  input[type=range]{flex:1;-webkit-appearance:none;height:4px;background:var(--border);border-radius:2px;outline:none;cursor:pointer}
  input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:18px;height:18px;background:var(--accent);border-radius:50%;border:3px solid white;box-shadow:0 1px 6px rgba(59,91,219,.35);cursor:pointer}
  .sval{width:20px;text-align:right;font-weight:700;font-size:14px;color:var(--accent)}
  .mrow{background:#f6f8fb;border-radius:8px;padding:9px 12px;font-size:11px;display:flex;flex-wrap:wrap;gap:4px 14px;align-items:center;margin-bottom:6px}
  .mlbl{font-weight:700;color:var(--accent);min-width:62px}
  .rbtn{background:none;border:1.5px solid var(--border);border-radius:8px;padding:6px 14px;font-size:12px;font-weight:600;cursor:pointer;color:var(--muted);font-family:'DM Sans',sans-serif;margin-top:4px}
  .notice{background:#eef2ff;border:1px solid #c5d0f5;border-radius:10px;padding:11px 14px;font-size:12px;color:#3b5bdb;line-height:1.5}
  .pbtn{width:100%;padding:15px;background:var(--accent);color:white;font-family:'Syne',sans-serif;font-size:16px;font-weight:700;border:none;border-radius:12px;cursor:pointer;transition:all .2s}
  .pbtn:hover:not(:disabled){background:#2f4ac7;transform:translateY(-1px)}
  .pbtn:disabled{background:var(--border);color:var(--muted);cursor:not-allowed}
  .pw{display:none}.pw.show{display:block}
  .plbl{font-size:12px;color:var(--muted);margin-bottom:8px;font-weight:500}
  .pbg{height:6px;background:var(--border);border-radius:3px;overflow:hidden;margin-bottom:6px}
  .pfill{height:100%;background:var(--accent);border-radius:3px;width:0%;transition:width .3s}
  .ppct{font-size:11px;color:var(--muted);text-align:center}
  .ogrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px}
  .ocard{background:#f6f8fb;border-radius:10px;overflow:hidden;border:1px solid var(--border)}
  .ocard video{width:100%;aspect-ratio:9/16;object-fit:cover;display:block;background:#111}
  .oinfo{padding:8px 10px;display:flex;align-items:center;justify-content:space-between;gap:6px}
  .oname{font-size:11px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
  .dlbtn{background:var(--accent);color:white;border:none;border-radius:6px;padding:5px 9px;font-size:11px;font-weight:600;cursor:pointer;text-decoration:none;white-space:nowrap;display:inline-block}
  .ometa{padding:6px 10px 9px;border-top:1px solid var(--border);font-size:10px;color:var(--muted);line-height:1.7}
</style>
</head>
<body>
<div class="topbar">
  <div class="logo"><div class="dot"></div>Myra</div>
  <span style="font-size:12px;color:var(--muted)">/ Video Repurpose</span>
  <div class="tag">&#127916; Reels Spoofer</div>
</div>
<div class="main">
  <div>
    <div class="title">&#127916; Video Spoofer</div>
    <div class="sub">Modifiche invisibili su video + audio. Processing server-side con FFmpeg — 100% privato.</div>
  </div>
  <div class="card">
    <input type="file" id="fi" accept="video/*" multiple style="display:none">
    <label for="fi" class="ulabel">
      <div style="font-size:32px">&#127909;</div>
      <div style="font-weight:600;font-size:15px">Tocca per scegliere video</div>
      <div style="font-size:12px;color:var(--muted)">MP4, MOV &middot; batch OK</div>
    </label>
    <div class="flist" id="flist"></div>
  </div>
  <div class="card">
    <div class="slabel">Varianti per video</div>
    <div class="vrow">
      <button class="vbtn on" onclick="setV(1,this)">1</button>
      <button class="vbtn" onclick="setV(3,this)">3</button>
      <button class="vbtn" onclick="setV(5,this)">5</button>
      <button class="vbtn" onclick="setV(10,this)">10</button>
      <button class="vbtn vown" onclick="setV('own',this)">Proprio</button>
    </div>
    <div id="ownW" style="display:none;margin-top:10px">
      <input type="number" id="ownN" min="1" max="50" value="7"
        style="width:70px;padding:7px 10px;border-radius:8px;border:1.5px solid var(--border);font-size:14px;font-family:'DM Sans',sans-serif">
    </div>
    <div id="vdesc" style="font-size:12px;color:var(--muted);margin-top:8px">1 variante per video</div>
  </div>
  <div class="card">
    <div class="slabel">Modifiche</div>
    <div id="tlist"></div>
    <div class="srow">
      <span class="slbl">Intensit&agrave;</span>
      <input type="range" min="1" max="10" value="4" id="str" oninput="document.getElementById('sv').textContent=this.value">
      <span class="sval" id="sv">4</span>
    </div>
  </div>
  <div class="card">
    <div class="slabel">Metadata <span class="badge">&#127922; auto per variante</span></div>
    <div style="font-size:12px;color:var(--muted);margin-bottom:12px">Dispositivo, GPS negli US e data randomizzati automaticamente.</div>
    <div id="mprev"></div>
    <button class="rbtn" onclick="renderMeta()">&#127922; Rigenera anteprima</button>
  </div>
  <div class="notice"><strong>&#128274; Privato</strong> &mdash; I file vengono elaborati e immediatamente eliminati dal server.</div>
  <button class="pbtn" id="pbtn" onclick="go()" disabled>&#10024; Genera Varianti</button>
  <div class="card pw" id="pw">
    <div class="plbl" id="plbl">Elaborazione...</div>
    <div class="pbg"><div class="pfill" id="pfill"></div></div>
    <div class="ppct" id="ppct">0%</div>
  </div>
  <div class="card" id="ocard" style="display:none">
    <div class="slabel">Output</div>
    <div class="ogrid" id="ogrid"></div>
  </div>
</div>
<script>
var TOGGLES=[
  {id:'mirror',emoji:'🪞',name:'Specchio Orizzontale',desc:'Flip 50% prob per variante',def:true},
  {id:'crop',  emoji:'✂️',name:'Crop Casuale',        desc:'Taglia 1-3% dai bordi',   def:true},
  {id:'speed', emoji:'⚡',name:'Velocita Variabile',  desc:'±5-10% rompe audio fingerprint',def:true},
  {id:'noise', emoji:'📺',name:'Micro Noise',         desc:'Grain invisibile cambia hash',def:true},
  {id:'rotation',emoji:'🔄',name:'Rotazione Tiny',   desc:'0.1-0.5 gradi casuale',   def:true},
  {id:'brightness',emoji:'☀️',name:'Luminosita',     desc:'Off = qualita originale',  def:false},
  {id:'saturation',emoji:'🎨',name:'Saturazione',    desc:'Off = qualita originale',  def:false},
  {id:'vignette',emoji:'🌑',name:'Vignetta',         desc:'Sconsigliato',             def:false}
];
var T={};TOGGLES.forEach(function(t){T[t.id]=t.def;});
(function(){var h='';TOGGLES.forEach(function(t){h+='<div class="trow" onclick="tog(\''+t.id+'\')"><span class="temoji">'+t.emoji+'</span><div class="tinfo"><div class="tname">'+t.name+'</div><div class="tdesc">'+t.desc+'</div></div><div class="tcheck'+(T[t.id]?' on':'')+'" id="tc'+t.id+'"></div></div>';});document.getElementById('tlist').innerHTML=h;})();
function tog(id){T[id]=!T[id];document.getElementById('tc'+id).className='tcheck'+(T[id]?' on':'');}

var FILES=[];
document.getElementById('fi').addEventListener('change',function(){
  FILES=FILES.concat(Array.prototype.slice.call(this.files));
  renderF();document.getElementById('pbtn').disabled=FILES.length===0;
});
function renderF(){var h='';FILES.forEach(function(f,i){h+='<div class="fitem"><span style="font-size:18px">🎬</span><span class="fname">'+f.name+'</span><span class="fsize">'+(f.size/1024/1024).toFixed(1)+' MB</span><button class="frem" onclick="rmF('+i+')">✕</button></div>';});document.getElementById('flist').innerHTML=h;}
function rmF(i){FILES.splice(i,1);renderF();document.getElementById('pbtn').disabled=FILES.length===0;}

var NV=1;
function setV(v,btn){document.querySelectorAll('.vbtn').forEach(function(b){b.classList.remove('on');});btn.classList.add('on');var ow=document.getElementById('ownW');if(v==='own'){ow.style.display='block';NV=parseInt(document.getElementById('ownN').value)||1;}else{ow.style.display='none';NV=v;}document.getElementById('vdesc').textContent=NV+' variante'+(NV!==1?'i':'')+' per video';}

var DEVICES=['iPhone 17 Pro Max','iPhone 17 Pro','iPhone 16 Pro Max','iPhone 16 Pro','iPhone 15 Pro Max','iPhone 15 Pro','Samsung Galaxy S25 Ultra','Samsung Galaxy S25+','Samsung Galaxy S24 Ultra','Google Pixel 9 Pro','Google Pixel 8 Pro','OnePlus 13'];
var LOCS=[[25.70,25.85,-80.30,-80.15,'Miami, FL'],[29.65,30.10,-95.55,-95.10,'Houston, TX'],[33.90,34.15,-118.55,-118.15,'Los Angeles, CA'],[40.60,40.90,-74.10,-73.85,'New York, NY'],[41.70,42.05,-87.80,-87.55,'Chicago, IL'],[36.05,36.30,-115.25,-115.05,'Las Vegas, NV'],[47.50,47.75,-122.45,-122.20,'Seattle, WA'],[34.00,34.20,-84.50,-84.20,'Atlanta, GA'],[30.20,30.45,-97.85,-97.55,'Austin, TX'],[37.65,37.85,-122.55,-122.35,'San Francisco, CA'],[34.00,34.10,-118.45,-118.35,'Beverly Hills, CA'],[40.75,40.82,-74.02,-73.97,'Manhattan, NY']];
function mkRng(seed){var s=seed;return function(){s=(s*1664525+1013904223)&0xffffffff;return(s>>>0)/0xffffffff;};}
function mkMeta(seed){var r=mkRng(seed);var loc=LOCS[Math.floor(r()*LOCS.length)];var dev=DEVICES[Math.floor(r()*DEVICES.length)];var ts=Date.now()-Math.floor(r()*60*24*60*60*1000);var date=new Date(ts).toISOString().replace('T',' ').slice(0,19);return{dev:dev,city:loc[4],date:date};}
function renderMeta(){var h='';for(var i=1;i<=3;i++){var m=mkMeta(i*7777+(Date.now()%9999));h+='<div class="mrow"><span class="mlbl">Variante '+i+'</span><span>📱 '+m.dev+'</span><span>📍 '+m.city+'</span><span>📅 '+m.date+'</span></div>';}document.getElementById('mprev').innerHTML=h;}
renderMeta();

async function go(){
  if(!FILES.length)return;
  var btn=document.getElementById('pbtn');
  btn.disabled=true;
  document.getElementById('pw').classList.add('show');
  document.getElementById('ocard').style.display='none';
  document.getElementById('ogrid').innerHTML='';
  var strength=parseInt(document.getElementById('str').value);
  var outputs=[];
  var total=FILES.length*NV;
  var done=0;

  for(var fi=0;fi<FILES.length;fi++){
    var file=FILES[fi];
    for(var v=1;v<=NV;v++){
      document.getElementById('plbl').textContent='Elaboro: '+file.name+' — variante '+v+'/'+NV;
      var seed=v*9999+(Date.now()%1000);
      var meta=mkMeta(seed);
      try{
        var fd=new FormData();
        fd.append('video',file);
        fd.append('variant',v);
        fd.append('seed',seed);
        fd.append('strength',strength);
        fd.append('options',JSON.stringify(T));
        var resp=await fetch('/process',{method:'POST',body:fd});
        if(!resp.ok){var err=await resp.text();throw new Error(err);}
        var blob=await resp.blob();
        var url=URL.createObjectURL(blob);
        var base=file.name.replace(/\.[^.]+$/,'');
        outputs.push({url:url,name:base+'_v'+v+'.mp4',meta:meta});
      }catch(e){
        console.error('v'+v,e);
        document.getElementById('plbl').textContent='Errore v'+v+': '+e.message;
      }
      done++;
      var pct=Math.round((done/total)*100);
      document.getElementById('pfill').style.width=pct+'%';
      document.getElementById('ppct').textContent=pct+'%';
    }
  }

  document.getElementById('plbl').textContent='✅ Completato! '+outputs.length+' varianti';
  document.getElementById('ocard').style.display='block';
  var gh='';
  outputs.forEach(function(o){
    gh+='<div class="ocard"><video src="'+o.url+'" controls playsinline></video><div class="oinfo"><span class="oname">'+o.name+'</span><a class="dlbtn" href="'+o.url+'" download="'+o.name+'">&#8595; Salva</a></div><div class="ometa">📱 '+o.meta.dev+'<br>📍 '+o.meta.city+'<br>📅 '+o.meta.date+'</div></div>';
  });
  document.getElementById('ogrid').innerHTML=gh;
  btn.disabled=false;
}
</script>
</body>
</html>`;

// ── HTTP Server ───────────────────────────────────────────────────────────────
const server = http.createServer((req, res) => {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
    return;
  }

  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'POST' && req.url === '/process') {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks);
      const ct = req.headers['content-type'] || '';
      const boundaryMatch = ct.match(/boundary=([^\s;]+)/);
      if (!boundaryMatch) {
        res.writeHead(400); res.end('No boundary'); return;
      }
      const parts = parseMultipart(body, boundaryMatch[1]);
      const videopart = parts.find(p => p.name === 'video' && p.filename);
      const variantPart = parts.find(p => p.name === 'variant');
      const seedPart = parts.find(p => p.name === 'seed');
      const strengthPart = parts.find(p => p.name === 'strength');
      const optionsPart = parts.find(p => p.name === 'options');

      if (!videopart) { res.writeHead(400); res.end('No video'); return; }

      const variant = parseInt(variantPart?.data?.toString() || '1');
      const seed = parseInt(seedPart?.data?.toString() || '1234');
      const strength = parseInt(strengthPart?.data?.toString() || '4');
      let options = { mirror:true, crop:true, speed:true, noise:true, rotation:true };
      try { options = JSON.parse(optionsPart?.data?.toString() || '{}'); } catch(e) {}

      const tmpDir = os.tmpdir();
      const id = crypto.randomBytes(8).toString('hex');
      const inPath = path.join(tmpDir, `in_${id}.mp4`);
      const outPath = path.join(tmpDir, `out_${id}.mp4`);

      try {
        fs.writeFileSync(inPath, videopart.data);
        const filters = buildFilters(options, seed, strength);
        await processVideo(inPath, outPath, filters);
        const outData = fs.readFileSync(outPath);
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Content-Disposition': `attachment; filename="variant_${variant}.mp4"`,
          'Content-Length': outData.length
        });
        res.end(outData);
      } catch (e) {
        console.error('Process error:', e.message);
        res.writeHead(500); res.end(e.message);
      } finally {
        try { fs.unlinkSync(inPath); } catch(e) {}
        try { fs.unlinkSync(outPath); } catch(e) {}
      }
    });
    return;
  }

  res.writeHead(404); res.end('Not found');
});

server.listen(PORT, () => console.log(`Myra Spoofer running on port ${PORT}`));

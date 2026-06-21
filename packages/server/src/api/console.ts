// ThirdLayer "control room" — a driveable demo console served at GET /console.
// Dependency-free SPA (string); talks to the read-only /admin/* API.
// Design: "operator" — Dex-inspired (joindex.com) editorial monochrome. Pure white ground,
// near-black ink, hairline structure, generous whitespace; Fraunces (display serif) + Manrope
// (geometric sans) + JetBrains Mono (instruments). Colour is spent only on status: emerald=ok, red=fail.
export const consoleHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>ThirdLayer · control room</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600;9..144,700&family=Manrope:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
<style>
  :root{
    --paper:#FFFFFF; --panel:#FAFAFA; --panel2:#F4F4F6;
    --ink:#0A0A0A; --ink2:#000000; --muted:#6B6B6B; --faint:#9A9A9A;
    --line:#ECECEE; --line2:#DEDEE2;
    --ok:#0E7A53; --warn:#B45309; --err:#B42318;
    --serif:"Fraunces",ui-serif,Georgia,"Times New Roman",serif;
    --ui:"Manrope",-apple-system,BlinkMacSystemFont,system-ui,sans-serif;
    --mono:"JetBrains Mono",ui-monospace,Menlo,monospace;
  }
  *{box-sizing:border-box}
  body{margin:0;background:var(--paper);color:var(--ink);font:14px/1.55 var(--ui);
       -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
       background-image:radial-gradient(rgba(10,10,10,.035) 1px,transparent 1px);
       background-size:24px 24px;background-position:-1px -1px;background-attachment:fixed}
  body::before{content:"";position:fixed;inset:0;z-index:0;pointer-events:none;
       background:radial-gradient(1100px 460px at 50% -10%,rgba(10,10,10,.05),transparent 60%)}
  body>*{position:relative;z-index:1}
  /* header */
  header{display:flex;align-items:center;gap:26px;padding:14px 26px;border-bottom:1px solid var(--line);
         background:rgba(255,255,255,.82);backdrop-filter:blur(10px);position:sticky;top:0;z-index:10}
  .brand{display:flex;align-items:center;gap:9px}
  .brand b{font-family:var(--serif);font-weight:600;font-size:19px;letter-spacing:-.015em;color:var(--ink2)}
  .brand .sub{font-size:12px;color:var(--muted);font-weight:500}
  .readouts{display:flex;gap:28px;margin-left:6px}
  .ro .v{font-family:var(--serif);font-size:23px;font-weight:600;color:var(--ink2);line-height:1}
  .ro .k{font-size:9.5px;color:var(--faint);text-transform:uppercase;letter-spacing:.15em;font-weight:600;margin-top:4px}
  .ctrls{margin-left:auto;display:flex;gap:10px;align-items:center}
  input{background:var(--paper);border:1px solid var(--line2);color:var(--ink);border-radius:999px;padding:7px 13px;font:inherit;font-size:13px}
  input::placeholder{color:var(--faint)}
  input:focus{outline:none;border-color:var(--ink)}
  button{font:inherit;font-size:13px;font-weight:600;cursor:pointer;border-radius:999px;border:1px solid var(--line2);background:var(--paper);color:var(--ink);padding:7px 15px;transition:border-color .15s,background .15s,color .15s}
  button:hover{border-color:var(--ink)}
  /* pipeline */
  .pipe{display:flex;align-items:center;gap:24px;padding:16px 26px;border-bottom:1px solid var(--line);flex-wrap:wrap}
  .pipe-cap{flex:0 0 168px}
  .cap-serif{font-family:var(--serif);font-size:15px;font-weight:500;color:var(--ink);line-height:1.25;margin-top:4px}
  svg#pipeline{flex:1;min-width:520px}
  .stage rect{fill:var(--paper);stroke:var(--line2);stroke-width:1.25;transition:fill .25s,stroke .25s}
  .stage text{fill:var(--ink);font:600 12.5px var(--ui)}
  .stage .sub{fill:var(--muted);font:10px var(--mono)}
  .stage.active rect{fill:var(--ink2);stroke:var(--ink2);animation:work 1.1s ease-in-out infinite}
  .stage.active text{fill:#fff} .stage.active .sub{fill:rgba(255,255,255,.72)}
  .stage.ok rect{fill:#F1FAF5;stroke:var(--ok)} .stage.ok text{fill:#0B5C3E} .stage.ok .sub{fill:#3E8A6E}
  .stage.err rect{fill:#FDF3F2;stroke:var(--err)} .stage.err text{fill:#8E1B12} .stage.err .sub{fill:#B4554E}
  .wire{stroke:var(--line2);stroke-width:1.5;fill:none;transition:stroke .25s,stroke-width .25s}
  .wire.lit{stroke:var(--ink2);stroke-width:2}
  /* pipeline motion */
  .packet{opacity:0;fill:var(--ink2)}
  .packet.show{opacity:1}
  .packet.resume{fill:var(--ok)}
  .spark{opacity:0;fill:none;stroke:var(--err);stroke-width:2}
  .spark.go{animation:spark .5s ease-out}
  .stage.snap{animation:snap .42s cubic-bezier(.36,.07,.19,.97)}
  @keyframes work{0%,100%{filter:drop-shadow(0 0 0 rgba(10,10,10,0))}50%{filter:drop-shadow(0 2px 7px rgba(10,10,10,.26))}}
  @keyframes snap{10%{transform:translateX(-2px)}30%{transform:translateX(3px)}50%{transform:translateX(-3px)}70%{transform:translateX(2px)}90%{transform:translateX(-1px)}100%{transform:translateX(0)}}
  @keyframes spark{0%{opacity:.85;r:6}100%{opacity:0;r:22}}
  /* layout */
  main{display:grid;grid-template-columns:256px 1fr 332px;min-height:calc(100vh - 184px)}
  aside{border-right:1px solid var(--line);padding:20px 18px;overflow:auto}
  aside.right{border-right:0;border-left:1px solid var(--line);background:var(--panel)}
  section{padding:22px 24px;overflow:auto}
  .eyebrow{font:600 10px var(--ui);letter-spacing:.18em;text-transform:uppercase;color:var(--faint);margin:0 0 12px}
  /* scenarios */
  .scn{display:block;width:100%;text-align:left;margin-bottom:9px;padding:12px 13px;border-radius:12px;background:var(--paper);border:1px solid var(--line2);transition:border-color .15s,box-shadow .15s,transform .05s}
  .scn:hover{border-color:var(--ink);box-shadow:0 1px 0 var(--ink)}
  .scn:active{transform:translateY(1px)}
  .scn .ic{color:var(--faint);margin-right:9px;font-size:12px}
  .scn:hover .ic{color:var(--ink)}
  .scn .t{font-weight:600;color:var(--ink2)} .scn .d{font-size:12px;color:var(--muted);margin-top:2px}
  /* tree */
  .tree{margin-top:24px}
  .tnt{font:11px var(--mono);color:var(--faint);border-bottom:1px solid var(--line);padding:5px 2px;margin:10px 0 4px}
  .titem{display:flex;justify-content:space-between;align-items:center;padding:6px 9px;border-radius:8px;cursor:pointer;transition:background .12s}
  .titem:hover,.titem.sel{background:var(--panel2)}
  .titem.sel{box-shadow:inset 2px 0 0 var(--ink2)}
  .badge{background:var(--panel2);color:var(--muted);font:11px var(--mono);padding:1px 8px;border-radius:999px}
  /* tabs */
  .tabs{display:flex;gap:24px;margin-bottom:20px;border-bottom:1px solid var(--line)}
  .tab{background:none;border:none;border-radius:0;padding:0 0 11px;margin:0;color:var(--muted);font-weight:600;font-size:13.5px;border-bottom:2px solid transparent}
  .tab:hover{color:var(--ink);border-color:transparent}
  .tab.active{color:var(--ink2);border-bottom-color:var(--ink2)}
  /* tables */
  table{border-collapse:collapse;width:100%;font-size:12.5px}
  th,td{text-align:left;padding:8px 11px;border-bottom:1px solid var(--line);white-space:nowrap;max-width:380px;overflow:hidden;text-overflow:ellipsis}
  th{position:sticky;top:0;background:var(--paper);color:var(--faint);font-weight:600;font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;cursor:default}
  tbody tr:hover{background:var(--panel)}
  td.mono,.mono{font-family:var(--mono)}
  code{font-family:var(--mono);color:var(--ink);background:var(--panel2);padding:1px 6px;border-radius:5px;font-size:12px}
  h2{font-family:var(--serif);font-size:17px;font-weight:600;letter-spacing:-.01em;margin:0 0 12px;color:var(--ink2)}
  .muted{color:var(--muted)} .err{color:var(--err);white-space:pre-wrap}
  /* trace */
  .step{display:flex;gap:12px;padding:11px 12px;border:1px solid var(--line2);border-left-width:3px;border-radius:10px;margin-bottom:9px;background:var(--paper)}
  .step.ok{border-left-color:var(--ok)} .step.error{border-left-color:var(--err)} .step.info{border-left-color:var(--line2)}
  .step .ph{font:600 10px var(--mono);text-transform:uppercase;letter-spacing:.09em;color:var(--faint);min-width:64px;padding-top:1px}
  .step .lb{flex:1;color:var(--ink)} .step .dt{font-family:var(--mono);font-size:11px;color:var(--muted);margin-top:3px}
  /* decision */
  .decision{background:var(--paper);border:1px solid var(--line2);border-radius:14px;padding:18px}
  .decision .verdict{font-family:var(--serif);font-size:17px;font-weight:600;line-height:1.3;margin-bottom:10px}
  .decision p{color:var(--ink);margin:0 0 4px}
  .ok-c{color:var(--ok)} .err-c{color:var(--err)}
  .pill{display:inline-block;font:11px var(--mono);padding:2px 9px;border-radius:999px;border:1px solid var(--line2);color:var(--muted);margin-right:6px}
  /* subtabs (postgres) */
  .subtabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px;align-items:center}
  .subtab{font:11px var(--mono);padding:4px 10px;border-radius:999px;border:1px solid var(--line2);background:var(--paper);color:var(--muted);cursor:pointer}
  .subtab:hover{border-color:var(--ink)}
  .subtab.active{color:var(--paper);background:var(--ink2);border-color:var(--ink2)}
  @media (max-width:1100px){.pipe-cap{flex-basis:100%}svg#pipeline{min-width:100%}}
  @media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
</style>
</head>
<body>
<header>
  <div class="brand"><b>ThirdLayer</b><span class="sub">· control room</span></div>
  <div class="readouts">
    <div class="ro"><div class="v" id="ro-tenants">–</div><div class="k">tenants</div></div>
    <div class="ro"><div class="v" id="ro-rows">–</div><div class="k">live rows</div></div>
    <div class="ro"><div class="v" id="ro-epoch">–</div><div class="k">max epoch</div></div>
    <div class="ro"><div class="v" id="ro-runs">–</div><div class="k">runs</div></div>
  </div>
  <div class="ctrls">
    <input id="token" placeholder="admin token (if set)" style="width:150px" />
    <button class="ghost" onclick="boot()">Refresh</button>
  </div>
</header>

<div class="pipe">
  <div class="pipe-cap"><div class="eyebrow">Data path</div><div class="cap-serif">source of record → your typed rows</div></div>
  <svg viewBox="0 0 1000 86" height="86" id="pipeline" preserveAspectRatio="xMidYMid meet">
    <path class="wire" id="w1" d="M188,43 H236"/><path class="wire" id="w2" d="M404,43 H452"/>
    <path class="wire" id="w3" d="M620,43 H668"/><path class="wire" id="w4" d="M836,43 H884"/>
    <g class="stage" id="st-source"><rect x="16" y="16" width="172" height="54" rx="10"/><text x="32" y="40">Source</text><text class="sub" x="32" y="58">execute(state)</text></g>
    <g class="stage" id="st-engine"><rect x="236" y="16" width="168" height="54" rx="10"/><text x="252" y="40">Engine</text><text class="sub" x="252" y="58">lease · fence</text></g>
    <g class="stage" id="st-rows"><rect x="452" y="16" width="168" height="54" rx="10"/><text x="468" y="40">rows (pg)</text><text class="sub" x="468" y="58">jsonb · RLS</text></g>
    <g class="stage" id="st-api"><rect x="668" y="16" width="168" height="54" rx="10"/><text x="684" y="40">Data API</text><text class="sub" x="684" y="58">filter · keyset</text></g>
    <g class="stage" id="st-client"><rect x="884" y="16" width="100" height="54" rx="10"/><text x="900" y="40">Client</text><text class="sub" x="900" y="58">typed</text></g>
    <circle id="packet" class="packet" cx="188" cy="43" r="4"></circle>
    <circle id="spark" class="spark" cx="320" cy="43" r="6"></circle>
  </svg>
</div>

<main>
  <aside class="left">
    <div class="eyebrow">Run a scenario</div>
    <div id="scenarios"></div>
    <div class="tree"><div class="eyebrow">Tenants</div><div id="tree"></div></div>
  </aside>
  <section>
    <div class="tabs">
      <button class="tab active" id="tab-trace" onclick="showTab('trace')">Trace</button>
      <button class="tab" id="tab-tables" onclick="showTab('tables')">Tables</button>
      <button class="tab" id="tab-postgres" onclick="showTab('postgres')">Postgres</button>
      <button class="tab" id="tab-engine" onclick="showTab('engine')">Engine</button>
    </div>
    <div id="trace"><p class="muted">Run a scenario on the left — you'll see each step here, and the decision it proves on the right.</p></div>
    <div id="tables" style="display:none"></div>
    <div id="postgres" style="display:none"></div>
    <div id="engine" style="display:none"></div>
  </section>
  <aside class="right">
    <div class="eyebrow">Decision</div>
    <div id="decision"><p class="muted">The "why" behind the last scenario shows here.</p></div>
  </aside>
</main>

<script>
  var base=location.origin, S={current:null, overview:[]};
  function $(id){return document.getElementById(id)}
  function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]})}
  function fmt(v){if(v===null||v===undefined)return "";if(typeof v==="object")return JSON.stringify(v);return String(v)}
  function hdr(extra){var h={};var t=$("token").value.trim();if(t)h["x-admin-token"]=t;if(extra)for(var k in extra)h[k]=extra[k];return h}
  async function api(path,opts){opts=opts||{};var r=await fetch(base+path,{method:opts.method||"GET",headers:hdr(opts.body?{"content-type":"application/json"}:undefined),body:opts.body?JSON.stringify(opts.body):undefined});var j=await r.json().catch(function(){return {}});if(!r.ok)throw new Error((j&&j.error)||("HTTP "+r.status));return j}

  async function boot(){
    try{
      var o=await api("/admin/overview"); S.overview=o.tenants;
      $("ro-tenants").textContent=o.totals.tenants; $("ro-rows").textContent=o.totals.liveRows; $("ro-runs").textContent=o.totals.runs;
      renderTree(o.tenants);
      var sc=await api("/admin/scenarios"); renderScenarios(sc.scenarios);
      var ss=await api("/admin/syncs"); var ep=0; ss.syncs.forEach(function(x){if(Number(x.lease_epoch)>ep)ep=Number(x.lease_epoch)}); $("ro-epoch").textContent=ep;
    }catch(e){ $("scenarios").innerHTML="<p class='err'>"+esc(String(e.message||e))+"</p>" }
  }

  var SCN={
    "sync-live":{t:"Sync live data",d:"pull real Hacker News, no key"},
    "crash-resume":{t:"Crash & resume",d:"kill mid-run → resume, no loss"},
    "reconcile":{t:"Reconcile",d:"drop an upstream row → tombstone"},
    "isolation":{t:"Tenant isolation",d:"RLS blocks cross-tenant reads"},
    "injection":{t:"SQL injection",d:"payload neutralized, table intact"},
    "migration":{t:"Schema migration",d:"add ✓ vs narrow ✗"}
  };
  function renderScenarios(names){
    var order=["sync-live","crash-resume","reconcile","isolation","injection","migration"];
    var list=order.filter(function(n){return names.indexOf(n)>=0});
    $("scenarios").innerHTML=list.map(function(n){var m=SCN[n]||{t:n,d:""};
      return "<button class='scn' onclick=\\"runScenario('"+n+"')\\"><span class='ic'>▸</span><span class='t'>"+esc(m.t)+"</span><div class='d'>"+esc(m.d)+"</div></button>"}).join("")
  }

  var WIRES={1:[188,236],2:[404,452],3:[620,668],4:[836,884]};
  var CENTERS={source:102,engine:320,rows:536,api:752,client:934};
  var IDS=["source","engine","rows","api","client"];
  function setStages(){
    IDS.forEach(function(id){var e=$("st-"+id);e.classList.remove("active","ok","err","snap")});
    [1,2,3,4].forEach(function(i){$("w"+i).classList.remove("lit")});
    var p=$("packet"); if(p)p.classList.remove("show","resume");
    var sp=$("spark"); if(sp)sp.classList.remove("go");
  }
  function sendPacket(wire,kind){
    var seg=WIRES[wire]; if(!seg)return; var p=$("packet"); if(!p)return;
    p.classList.remove("show","resume");
    p.setAttribute("cx",seg[0]); p.setAttribute("cy",43);
    p.style.transition="none"; p.style.transform="translateX(0)"; void p.getBBox();
    if(kind==="resume")p.classList.add("resume");
    p.classList.add("show");
    p.style.transition="transform .17s linear,opacity .1s";
    p.style.transform="translateX("+(seg[1]-seg[0])+"px)";
    setTimeout(function(){p.classList.remove("show")},175);
  }
  function crashSnap(id){
    var g=$("st-"+id); if(g){g.classList.add("snap"); setTimeout(function(){g.classList.remove("snap")},460);}
    var sp=$("spark"); if(sp){sp.setAttribute("cx",CENTERS[id]); sp.setAttribute("cy",43); sp.classList.remove("go"); void sp.getBBox(); sp.classList.add("go");}
  }
  function flowPipeline(failAt){
    setStages();
    var failIndex=failAt?IDS.indexOf(failAt):-1;
    var last=failIndex>=0?failIndex:IDS.length-1;
    for(var i=0;i<=last;i++){(function(i){ setTimeout(function(){
      var id=IDS[i], fail=(failAt===id);
      $("st-"+id).classList.add(fail?"err":"active");
      if(i>0)$("w"+i).classList.add("lit");
      if(fail)crashSnap(id); else if(i<last)sendPacket(i+1,"flow");
    }, i*180); })(i);}
  }
  function settlePipeline(ok,failAt){
    var failIndex=failAt?IDS.indexOf(failAt):-1;
    var base=failIndex>=0?300:820;
    if(ok&&failIndex>=0){
      setTimeout(function(){
        for(var a=0;a<failIndex;a++){var e=$("st-"+IDS[a]);e.classList.remove("active","err");e.classList.add("ok");}
        for(var b=failIndex;b<IDS.length;b++){(function(j,step){ setTimeout(function(){
          var e=$("st-"+IDS[j]); e.classList.remove("active","err"); e.classList.add("ok");
          if(j>0)$("w"+j).classList.add("lit");
          if(j<IDS.length-1)sendPacket(j+1,"resume");
        }, step*200); })(b, b-failIndex);}
      }, base);
    } else {
      setTimeout(function(){ IDS.forEach(function(id){var e=$("st-"+id); e.classList.remove("active"); e.classList.add(ok?"ok":"err")}); }, base);
    }
  }

  async function runScenario(name){
    $("trace").innerHTML="<p class='muted'>running "+esc(name)+"…</p>"; showTab("trace");
    var failAt=(name==="crash-resume")?"engine":null; flowPipeline(failAt);
    try{
      var res=await api("/admin/scenarios/"+name,{method:"POST"});
      settlePipeline(res.ok,failAt);
      S.current={tenant:res.tenant,table:res.table};
      renderTrace(res); renderDecision(res); boot();
    }catch(e){ settlePipeline(false,failAt); $("trace").innerHTML="<p class='err'>"+esc(String(e.message||e))+"</p>" }
  }
  function renderTrace(res){
    var steps=res.steps.map(function(s){
      var dt=s.detail?("<div class='dt'>"+esc(fmt(s.detail))+"</div>"):"";
      return "<div class='step "+s.status+"'><div class='ph'>"+esc(s.phase)+"</div><div class='lb'>"+esc(s.label)+dt+"</div></div>"}).join("");
    $("trace").innerHTML="<h2>"+esc(SCN[res.scenario]?SCN[res.scenario].t:res.scenario)+" "+
      "<span class='"+(res.ok?"ok-c":"err-c")+"' style='font-family:var(--mono);font-size:12px'>"+(res.ok?"✓ pass":"✗ fail")+"</span></h2>"+steps
  }
  function renderDecision(res){
    $("decision").innerHTML="<div class='verdict "+(res.ok?"ok-c":"err-c")+"'>"+(res.ok?"✓ ":"✗ ")+esc(res.summary)+"</div>"+
      "<p>"+esc(res.decision)+"</p>"+
      "<div style='margin-top:10px'><span class='pill'>tenant "+esc(String(res.tenant).slice(0,8))+"</span><span class='pill'>"+esc(res.table)+"</span></div>"+
      "<p class='muted' style='margin-top:10px;font-size:12px'>Open the <b>Postgres</b> tab to see the raw rows this produced.</p>"
  }

  function renderTree(tenants){
    $("tree").innerHTML=tenants.slice(0,12).map(function(t){
      var items=t.tables.map(function(tb){var sel=(S.current&&S.current.tenant===t.tenantId&&S.current.table===tb.name)?" sel":"";
        return "<div class='titem"+sel+"' onclick=\\"pick('"+t.tenantId+"','"+esc(tb.name)+"')\\"><span>"+esc(tb.name)+"</span><span class='badge'>"+tb.rowCount+"</span></div>"}).join("");
      return "<div class='tnt' title='"+esc(t.tenantId)+"'>"+esc(t.tenantId.slice(0,8))+"…</div>"+items}).join("")
  }
  function pick(tenant,tableName){S.current={tenant:tenant,table:tableName};showTab("tables")}

  function showTab(tab){
    ["trace","tables","postgres","engine"].forEach(function(t){$("tab-"+t).classList.toggle("active",t===tab);$(t).style.display=t===tab?"block":"none"});
    if(tab==="tables")loadTables(); if(tab==="postgres")loadPostgres(); if(tab==="engine")loadEngine();
  }

  async function loadTables(){
    if(!S.current){$("tables").innerHTML="<p class='muted'>Run a scenario or pick a table on the left.</p>";return}
    try{
      var d=await api("/admin/rows",{method:"POST",body:{tenant:S.current.tenant,table:S.current.table,page_size:50}});
      var cols=Object.keys(d.fields||{});
      var head=cols.map(function(c){return "<th>"+esc(c)+"</th>"}).join("");
      var rows=d.results.map(function(r){return "<tr>"+cols.map(function(c){return "<td class='mono'>"+esc(fmt(r[c]))+"</td>"}).join("")+"</tr>"}).join("");
      $("tables").innerHTML="<h2>"+esc(S.current.table)+" <span class='muted'>· logical view · tenant "+esc(S.current.tenant.slice(0,8))+"…</span></h2><table><thead><tr>"+head+"</tr></thead><tbody>"+rows+"</tbody></table>"
    }catch(e){$("tables").innerHTML="<p class='err'>"+esc(String(e.message||e))+"</p>"}
  }

  var PG={table:"rows",mode:"rows"};
  async function loadPostgres(){
    try{
      var t=await api("/admin/db/tables");
      var tabs=t.tables.map(function(x){var a=(x.table===PG.table)?" active":"";return "<button class='subtab"+a+"' onclick=\\"pgPick('"+x.table+"')\\">"+esc(x.table)+" <span class='muted'>"+x.rows+"</span></button>"}).join("");
      var toggle="<span style='margin-left:auto'></span><button class='subtab"+(PG.mode==="rows"?" active":"")+"' onclick=\\"pgMode('rows')\\">data</button><button class='subtab"+(PG.mode==="ddl"?" active":"")+"' onclick=\\"pgMode('ddl')\\">schema</button>";
      var body=PG.mode==="rows"?await pgRows():await pgDdl();
      $("postgres").innerHTML="<div class='subtabs'>"+tabs+toggle+"</div><h2 class='mono'>"+esc(PG.table)+"</h2>"+body
    }catch(e){$("postgres").innerHTML="<p class='err'>"+esc(String(e.message||e))+"</p>"}
  }
  function pgPick(t){PG.table=t;loadPostgres()} function pgMode(m){PG.mode=m;loadPostgres()}
  async function pgRows(){
    var d=await api("/admin/db/"+PG.table+"?limit=25");
    var head=d.columns.map(function(c){return "<th>"+esc(c)+"</th>"}).join("");
    var rows=d.rows.map(function(r){return "<tr>"+d.columns.map(function(c){return "<td class='mono'>"+esc(fmt(r[c]))+"</td>"}).join("")+"</tr>"}).join("");
    return "<p class='muted' style='font-size:12px'>raw rows — the shared physical table</p><table><thead><tr>"+head+"</tr></thead><tbody>"+rows+"</tbody></table>"
  }
  async function pgDdl(){
    var d=await api("/admin/db/"+PG.table+"/ddl");
    var cols=d.columns.map(function(c){return "<tr><td class='mono'>"+esc(c.column_name)+"</td><td class='mono muted'>"+esc(c.data_type)+"</td><td class='muted'>"+(c.is_nullable==="YES"?"null":"not null")+"</td></tr>"}).join("");
    var idx=d.indexes.map(function(i){return "<div class='mono' style='font-size:11px;color:var(--muted);margin:3px 0'>"+esc(i.indexdef)+"</div>"}).join("");
    var pol=d.policies.map(function(p){return "<div class='mono' style='font-size:11px;margin:3px 0'><code>"+esc(p.policyname)+"</code> "+esc(p.cmd)+" USING "+esc(fmt(p.qual))+"</div>"}).join("")||"<span class='muted'>none</span>";
    return "<h2 style='margin-top:8px'>columns</h2><table>"+cols+"</table>"+
      "<h2 style='margin-top:14px'>indexes ("+d.indexes.length+")</h2>"+idx+
      "<h2 style='margin-top:14px'>RLS policies</h2>"+pol
  }

  async function loadEngine(){
    try{
      var runs=(await api("/admin/runs?limit=12")).runs;
      var syncs=(await api("/admin/syncs")).syncs;
      var rr=runs.map(function(x){return "<tr><td class='mono'>"+x.id+"</td><td class='mono'>"+esc(String(x.tenant_id).slice(0,8))+"</td><td>"+esc(x.sync)+"</td><td class='"+(x.status==="success"?"ok-c":x.status==="error"?"err-c":"")+"'>"+esc(x.status)+"</td><td class='mono'>"+x.pages+"</td><td class='mono'>"+x.rows_upserted+"</td><td class='mono'>"+x.rows_deleted+"</td></tr>"}).join("");
      var sr=syncs.map(function(x){return "<tr><td class='mono'>"+esc(String(x.tenant_id).slice(0,8))+"</td><td>"+esc(x.name)+"</td><td>"+esc(x.mode)+"</td><td>"+esc(x.schedule)+"</td><td class='mono'>"+esc(fmt(x.cursor))+"</td><td class='mono'>"+x.lease_epoch+"</td></tr>"}).join("");
      var ex=S.current?"<button class='ghost' onclick='doExplain()'>EXPLAIN "+esc(S.current.table)+" (keyset)</button><pre id='explain' class='mono' style='font-size:11px;color:var(--ink);white-space:pre-wrap;margin-top:8px'></pre>":"<span class='muted'>pick a table to EXPLAIN</span>";
      $("engine").innerHTML="<h2>EXPLAIN</h2>"+ex+
        "<h2 style='margin-top:16px'>sync_runs</h2><table><thead><tr><th>run</th><th>tenant</th><th>sync</th><th>status</th><th>pages</th><th>+rows</th><th>-rows</th></tr></thead><tbody>"+rr+"</tbody></table>"+
        "<h2 style='margin-top:16px'>sync_state (cursor + lease)</h2><table><thead><tr><th>tenant</th><th>sync</th><th>mode</th><th>schedule</th><th>cursor</th><th>epoch</th></tr></thead><tbody>"+sr+"</tbody></table>"
    }catch(e){$("engine").innerHTML="<p class='err'>"+esc(String(e.message||e))+"</p>"}
  }
  async function doExplain(){
    try{
      var firstField=null;
      var t=(S.overview.find?S.overview.find(function(x){return x.tenantId===S.current.tenant}):null);
      var tb=t&&t.tables.find(function(x){return x.name===S.current.table});
      if(tb)firstField=Object.keys(tb.fields)[0];
      var d=await api("/admin/explain",{method:"POST",body:{tenant:S.current.tenant,table:S.current.table,sorts:firstField?[{property:firstField,direction:"descending"}]:[]}});
      $("explain").textContent=d.plan.join("\\n")
    }catch(e){$("explain").textContent=String(e.message||e)}
  }

  window.boot=boot;window.runScenario=runScenario;window.showTab=showTab;window.pick=pick;window.pgPick=pgPick;window.pgMode=pgMode;window.doExplain=doExplain;
  var p=new URLSearchParams(location.search); if(p.get("token"))$("token").value=p.get("token");
  boot();
</script>
</body>
</html>`;

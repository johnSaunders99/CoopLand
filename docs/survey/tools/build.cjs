// Regenerate docs/survey/index.html from the project root: node docs/survey/tools/build.cjs
const fs=require("fs");
const path=require("path");
const ROOT=process.argv[2]||process.cwd();
const S=p=>path.join(ROOT,"docs","survey",p);
const B=JSON.parse(fs.readFileSync(S("bugs.json"),"utf8"));
const M=JSON.parse(fs.readFileSync(S("metrics.json"),"utf8"));
const esc=s=>String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const SEV=["P0","P1","P2","P3"];
const sevName={P0:"當機或資料遺失",P1:"功能失效",P2:"體驗問題",P3:"小瑕疵"};
const sevTag=s=>`<span class="sev sev-${s.toLowerCase()}" title="${sevName[s]}"><i></i>${s}</span>`;
const lvl=l=>{const k={"高":"h","中高":"mh","中":"m","低":"l"}[l]||"m";const ic={"h":"▲","mh":"▲","m":"■","l":"●"}[k];return `<span class="lvl lvl-${k}">${ic} ${l}</span>`};
const stIcon={"已修":"✓","反覆出現":"↻","部分修":"◐","未修":"✕"};
const stTag=s=>`<span class="st st-${{"已修":"ok","反覆出現":"re","部分修":"pa","未修":"no"}[s]}">${stIcon[s]} ${s}</span>`;
const src=t=>`<p class="src">來源：${t}</p>`;
const bugById=Object.fromEntries(B.bugs.map(b=>[b.id,b]));
const bugChip=id=>{const b=bugById[id];return `<span class="chip" data-tip="${esc(id+"｜"+b.title+"｜"+b.severity+"・"+b.status)}" tabindex="0">${id}</span>`};
const fmt=n=>n.toLocaleString("en-US");
function miniBar(p){ return `<span class="mini" aria-hidden="true">${SEV.filter(k=>p[k]>0).map(k=>`<i class="sv-${k.toLowerCase()}" style="width:${p[k]*3}px"></i>`).join("")}</span> <span class="minit">${SEV.filter(k=>p[k]>0).map(k=>k+" "+p[k]).join("・")}</span>`; }

function hbar(x,y,w,h,r){ if(w<=0) return ""; r=Math.min(r,w,h/2); return `M${x},${y}H${x+w-r}Q${x+w},${y} ${x+w},${y+r}V${y+h-r}Q${x+w},${y+h} ${x+w-r},${y+h}H${x}Z`; }
function vbar(x,y,w,h,r){ if(h<=0) return ""; r=Math.min(r,h,w/2); return `M${x},${y+h}V${y+r}Q${x},${y} ${x+r},${y}H${x+w-r}Q${x+w},${y} ${x+w},${y+r}V${y+h}Z`; }
const r1=n=>Math.round(n*10)/10;
const CW=1060;

// ---------- commits per day with releases ----------
function commitChart(){
  const d=M.commits.daily, W=CW,H=280, L=40,R=16,T=84,Bm=34, pw=W-L-R, ph=H-T-Bm, max=25;
  const step=pw/d.length, bw=24;
  const rel={}; M.timeline.releases.forEach(r=>{const k=r.date||r.draftDate; (rel[k]=rel[k]||[]).push(r)});
  let s=`<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-labelledby="c1t"><title id="c1t">每日提交數與發佈時點，2026-12-07 到 12-14</title>`;
  for(const v of [0,5,10,15,20,25]){const y=r1(T+ph-v/max*ph); s+=`<line class="${v?"grid":"axis"}" x1="${L}" x2="${W-R}" y1="${y}" y2="${y}"/><text class="tick" x="${L-6}" y="${y+4}" text-anchor="end">${v}</text>`;}
  d.forEach((p,i)=>{const cx=r1(L+step*i+step/2), h=r1(p.commits/max*ph), y=r1(T+ph-h);
    const lbl=p.date.slice(5).replace("-","/");
    s+=`<path class="m-blue" d="${vbar(cx-bw/2,y,bw,h,4)}"/>`;
    const rs=rel[p.date];
    if(rs){ rs.forEach((r,j)=>{const yy=16+j*22; const draft=!r.date;
      s+=`<circle class="${draft?"mk-draft":"mk-rel"}" cx="${cx}" cy="${yy}" r="5"/><text class="rel" x="${cx+9}" y="${yy+4}">${r.version}${draft?" 草案":""}</text>`;});
      s+=`<line class="relline" x1="${cx}" x2="${cx}" y1="${16+(rs.length-1)*22+6}" y2="${y-(p.commits===25?20:4)}"/>`;}
    if(p.commits===25) s+=`<text class="val" x="${cx}" y="${y-6}" text-anchor="middle">25</text>`;
    s+=`<text class="tick" x="${cx}" y="${H-12}" text-anchor="middle">${lbl}</text>`;
    const relTxt=rs?"｜發佈："+rs.map(r=>r.version+(r.date?"":"（草案，未發佈）")).join("、"):"";
    s+=`<rect class="hit" x="${r1(cx-step/2)}" y="0" width="${r1(step)}" height="${T+ph}" tabindex="0" data-tip="${lbl}｜當日 ${p.commits} 筆提交｜累計 ${p.cumulative} 筆${p.mainCommits===0?"｜只在工作分支，主線 0 筆":""}${relTxt}"/>`;
  });
  return s+`</svg>`;
}
// ---------- stacked horizontal by severity ----------
function stackChart(rows,id,title,labelW=110){
  const W=CW, rowH=28, bh=16, T=8, L=labelW, R=50, pw=W-L-R;
  const max=Math.max(...rows.map(r=>r.total)); const H=T+rows.length*rowH+24;
  const top=Math.ceil(max/10)*10; const scale=pw/top; const tickStep=top>30?10:5;
  let s=`<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-labelledby="${id}t"><title id="${id}t">${esc(title)}</title>`;
  for(let v=0; v<=top; v+=tickStep){const x=r1(L+v*scale); s+=`<line class="${v?"grid":"axis"}" x1="${x}" x2="${x}" y1="${T-4}" y2="${T+rows.length*rowH}"/><text class="tick" x="${x}" y="${H-6}" text-anchor="middle">${v}</text>`;}
  rows.forEach((r,i)=>{const y=T+i*rowH+(rowH-bh)/2; let x=L;
    s+=`<text class="lab" x="${L-8}" y="${y+bh/2+4}" text-anchor="end">${esc(r.label)}</text>`;
    const segs=SEV.filter(k=>r[k]>0); segs.forEach((k,j)=>{const w=r[k]*scale; const last=j===segs.length-1; const gw=r1(last?w:w-2);
      s+= last? `<path class="sv-${k.toLowerCase()}" d="${hbar(r1(x),y,gw,bh,4)}"/>` : `<rect class="sv-${k.toLowerCase()}" x="${r1(x)}" y="${y}" width="${Math.max(gw,1)}" height="${bh}"/>`;
      x+=w;});
    s+=`<text class="val" x="${r1(x+6)}" y="${y+bh/2+4}">${r.total}</text>`;
    s+=`<rect class="hit" x="0" y="${T+i*rowH}" width="${W}" height="${rowH}" tabindex="0" data-tip="${esc(r.label)}｜共 ${r.total} 筆｜${SEV.map(k=>k+" "+(r[k]||0)).join("・")}"/>`;
  });
  return s+`</svg>`;
}
const sevLegend=`<div class="legend">${SEV.map(k=>`<span><i class="sw sv-${k.toLowerCase()}"></i>${k} ${sevName[k]}</span>`).join("")}</div>`;
function tallBar(parts,id,title){
  const W=CW,h=28,total=parts.reduce((a,p)=>a+p.value,0); let x=0;
  let s=`<svg viewBox="0 0 ${W} ${h}" class="chart tall" role="img" aria-labelledby="${id}t"><title id="${id}t">${esc(title)}</title>`;
  parts.forEach((p,i)=>{const w=p.value/total*W; const gw=r1(i<parts.length-1?w-2:w); const pct=Math.round(p.value/total*100);
    s+=`<rect class="${p.cls}" x="${r1(x)}" y="0" width="${gw}" height="${h}" rx="4"/>`;
    const txt=`${p.value}`; if(gw>txt.length*9+16) s+=`<text class="in ${p.ink||""}" x="${r1(x+8)}" y="19">${txt}</text>`;
    s+=`<rect class="hit" x="${r1(x)}" y="0" width="${r1(w)}" height="${h}" tabindex="0" data-tip="${esc(p.label)}｜${p.value}（${pct}%）"/>`; x+=w;});
  return s+`</svg>`;
}
// ---------- feedback heat ----------
const themes=[
 {n:"1. 狀態可讀性與「放心離開」",h:13,l:"高",st:"◐ 部分滿足",need:"我不在螢幕前時，碼嶼要能替我判斷；我回來時，一眼就懂。"},
 {n:"2. 操作控制與審批",h:11,l:"高",st:"◐ 部分滿足",need:"「停」「繼續」「允許」都要照我的意思，不能多花一回合。"},
 {n:"3. 用量、成本與額度透明",h:13,l:"高",st:"✅ 已滿足（主幹）",need:"數字可以少，但不能假；可以貴，但要知道貴在哪。"},
 {n:"4. 多島協作與任務板",h:8,l:"高",st:"◐ 部分滿足",need:"分工是讓我看結果；換人接手不要讓我重講。"},
 {n:"5. 穩定、資料安全與隱私",h:8,l:"高",st:"◐ 部分滿足",need:"資料不能丟、動作能反悔、升級能退回。"},
 {n:"6. 效能與資源",h:8,l:"中",st:"✅ 大致滿足",need:"常駐背景但不吃資源；放在旁邊但不能停住。"},
 {n:"7. 語言與在地化",h:4,l:"中",st:"✅ 大致滿足",need:"像當地人寫的，外文不擠、不截字。"},
 {n:"8. 陪伴與生活感",h:9,l:"中",st:"◐ 部分滿足",need:"有生活感，但不能蓋過工作訊號，也不能偷偷花錢。"},
];
function heatChart(){
  const W=CW,rowH=30,bh=16,T=6,L=230,R=40,pw=W-L-R,max=15,H=T+themes.length*rowH+24, sc=pw/max;
  let s=`<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-labelledby="fbt"><title id="fbt">各回饋主題出現在幾份批註（共 26 份）</title>`;
  for(const v of [0,5,10,15]){const x=r1(L+v*sc); s+=`<line class="${v?"grid":"axis"}" x1="${x}" x2="${x}" y1="${T-4}" y2="${T+themes.length*rowH}"/><text class="tick" x="${x}" y="${H-6}" text-anchor="middle">${v}</text>`;}
  themes.forEach((t,i)=>{const y=T+i*rowH+(rowH-bh)/2; const w=r1(t.h*sc);
    s+=`<text class="lab" x="${L-8}" y="${y+bh/2+4}" text-anchor="end">${esc(t.n)}</text><path class="m-blue" d="${hbar(L,y,w,bh,4)}"/><text class="val" x="${L+w+6}" y="${y+bh/2+4}">${t.h}</text>`;
    s+=`<rect class="hit" x="0" y="${T+i*rowH}" width="${W}" height="${rowH}" tabindex="0" data-tip="${esc(t.n)}｜出現在 ${t.h} 份批註｜重要級別 ${t.l}｜${t.st}"/>`;});
  return s+`</svg>`;
}
// ---------- roadmap matrix ----------
const opts=[
 {id:"O1",p:"P0",i:"高",c:"低",t:"畫面重算太頻繁",plain:"主畫面每 2 秒、每打一個字都把整段對話重新整理一次；對話越長越卡。改成只算有變動的部分。"},
 {id:"O2",p:"P1",i:"高",c:"中",t:"拆分巨型程式檔",plain:"幾個核心檔案已經 850 到 2,700 行，群聊又自己寫了第二套和 AI 溝通的程式。先拆開，之後加新功能才不會越改越亂。"},
 {id:"O3",p:"P1",i:"高",c:"中",t:"啟動與存檔不卡主程式",plain:"開 App 時一次讀進所有歷史對話，每次存檔都同步寫整份檔案；資料越多越慢。改成需要時才載入。"},
 {id:"O4",p:"P1",i:"中",c:"低",t:"完成卡去重＋雙軌卡住判斷",plain:"同一個對話的「完成」卡會一直累積；卡住判斷分不清「還連著」和「真的有進度」。"},
 {id:"O5",p:"P1",i:"中",c:"中",t:"補齊 macOS 浮窗",plain:"macOS 浮窗還沒照設計改成專用的面板視窗與游標偵測，也沒有在實機驗證。"},
 {id:"O6",p:"P2",i:"中",c:"中",t:"隔離工作區通用化",plain:"隔離工作區目前只能綁在任務分工上；有前後依賴的分工要人工先合併才能開工。"},
 {id:"O7",p:"P2",i:"中",c:"中",t:"群聊省 token",plain:"群聊每句話都重開一次 CLI（Codex 啟動 11–17 秒），Codex 還多帶約 4,700 token 用不到的工具說明。"},
 {id:"O8",p:"P2",i:"低",c:"低",t:"同步規格與版本基準",plain:"規格文件還寫 Node 18 與 5 種語言，實際已是 Node 24 與 8 種；CLI「已驗證版本」過舊，一直跳版本提示。"},
 {id:"O9",p:"P3",i:"中",c:"中",t:"預留 ACP v2",plain:"ACP 協定只支援第 1 版，上游若改預設版本會接不上；撞額度的判斷規則還沒在真機驗證。"},
];
function matrix(){
  const W=CW,H=390,L=74,T=12,cw=(W-L-10)/3,ch=(H-T-52)/3; const lv=["低","中","高"];
  let s=`<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-labelledby="mxt"><title id="mxt">優化建議 O1–O9 的影響與成本矩陣</title>`;
  s+=`<rect class="wash" x="${L}" y="${T}" width="${r1(cw)}" height="${r1(ch)}"/><text class="note" x="${L+10}" y="${T+18}">先做區：影響高、成本低</text>`;
  for(let r=0;r<=3;r++) s+=`<line class="grid" x1="${L}" x2="${r1(L+3*cw)}" y1="${r1(T+r*ch)}" y2="${r1(T+r*ch)}"/>`;
  for(let c=0;c<=3;c++) s+=`<line class="grid" x1="${r1(L+c*cw)}" x2="${r1(L+c*cw)}" y1="${T}" y2="${r1(T+3*ch)}"/>`;
  lv.forEach((v,i)=>{ s+=`<text class="tick" x="${r1(L+i*cw+cw/2)}" y="${r1(T+3*ch+20)}" text-anchor="middle">成本 ${v}</text>`; s+=`<text class="tick" x="${L-8}" y="${r1(T+(2-i)*ch+ch/2+4)}" text-anchor="end">影響 ${v}</text>`;});
  s+=`<text class="axt" x="${r1(L+1.5*cw)}" y="${H-6}" text-anchor="middle">成本越往右越高 →</text>`;
  const cells={}; opts.forEach(o=>{const k=o.i+o.c;(cells[k]=cells[k]||[]).push(o)});
  for(const k in cells){const o0=cells[k][0]; const col=lv.indexOf(o0.c), row=2-lv.indexOf(o0.i);
    cells[k].forEach((o,j)=>{const n=cells[k].length; const cx=r1(L+col*cw+20+(n>2?(j%2)*(cw/2):0)), cy=r1(T+row*ch+(k==="高低"?48:26)+(n>2?Math.floor(j/2):j)*34);
      const label=o.id+" "+o.t; const short=n>2&&label.length>11?label.slice(0,11)+"…":label;
      s+=`<g tabindex="0" class="pt" data-tip="${esc(o.id+" "+o.t+"｜優先級 "+o.p+"｜影響 "+o.i+"・成本 "+o.c)}"><circle class="pr-${o.p.toLowerCase()} ring" cx="${cx}" cy="${cy}" r="8"/><text class="lab" x="${cx+14}" y="${cy+4}">${esc(short)}</text></g>`;});}
  return s+`</svg>`;
}
// ---------- tables ----------
const modRows=Object.entries(B.stats.moduleBySeverity).map(([k,v])=>({label:k,...v,total:B.stats.byModule[k]}));
const phaseRows=Object.keys(B.stats.byPhase).map(k=>({label:k,...B.stats.byPhase[k]}));
const tbl=(head,rows,cls="")=>`<div class="tw"><table class="${cls}"><thead><tr>${head.map(h=>`<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const sb=B.stats, bs=sb.bySeverity, bst=sb.byStatus;
const unresolved=B.bugs.filter(b=>b.status==="未修"||b.status==="部分修").sort((a,b)=>SEV.indexOf(a.severity)-SEV.indexOf(b.severity));
const tl=M.timeline.releases;
const phaseOf={"1.0.1":"1.0.1","1.1.0":"1.1.0","1.2.0":"1.2.0","1.2.1":"1.2.1","1.3.0":"1.3.0","1.4.0":"1.4.0"};
const fr=M.briefs.distribution;

// ---------- usage test ----------
const usage=[
 ["高","ACP 島執行時沒有「列出資料夾」和「全文搜尋」工具，又不能跑命令","C（Antigravity）","全倉 TODO／FIXME 掃描、部分檔名無法窮舉，報告只能標註「未完整覆蓋」。E（DeepSeek Harness）則有 glob／grep 可用，可見各 ACP 島工具能力不一致","roadmap.md 開頭聲明、文末 #1；feedback.md 文末「好的地方」"],
 ["高","ACP 島每條命令都要批准，派工只好直接禁止所有命令","C、E","唯讀查證（數行數、看版本、讀 git）全部做不到；E 的數字只能照批註原文，無法驗算","roadmap.md 文末 #2；feedback.md 文末「工具邊界」「摩擦的地方」"],
 ["中","派工外框用簡體字寫，任務本文卻是繁體；專案規則規定簡體字只能出現在 zh-CN","A、D","不影響產出，但派工範本本身違反專案語言規則；本步收到的外框同樣是簡體","bugs.md 文末 #1；本步觀察"],
 ["中","規則檔寫的寫入範圍是主線資料夾，實際卻在 worktree 工作；規則檔還寫「執行者是 GPT」","A、D","執行者要自己判斷寫到哪裡；本步實際由 Claude Code 執行，與規則檔描述不同","bugs.md 文末 #2；AGENTS.md；本步觀察"],
 ["中","主要來源 coopland-briefs 不在工作階段的「額外工作目錄」清單（清單裡反而是 conduit-briefs）","A、D","讀得到，但每個命令都要寫絕對路徑；本步的清單同樣沒有 coopland-briefs（本步只讀 docs/survey，未受影響）","bugs.md 文末 #3；本步觀察"],
 ["中","前一步的結果傳給下一步時被截斷","D","本步拿到的 A 最後回覆在「做的決定」處被截斷，只能回頭讀檔補齊","本步觀察"],
 ["中","各分工產出格式不一，沒有共用索引，重要級別用了三套標尺","D、E","A、B 有 JSON，C、E 只有 Markdown；「P0」在 A 指 bug 嚴重度、在 C 指優化優先級，E 用高／中／低。彙整時要人工對齊","feedback.md 文末「寫入」；本步觀察"],
 ["中","長時間調查任務沒有中途進度回報的管道","A、D","A 期間兩次收到「使用者很久沒看到回應」提示；本步也收到多次","bugs.md 文末 #6；本步觀察"],
 ["中","工作區與主線兩份完整原始碼並存，容易數錯","B","若直接在主線清點，會少算 12 筆提交與 24 個介面鍵","metrics.md 文末「卡點」"],
 ["中","批註原文含真實路徑與帳號痕跡","E","這次沒有抄進報告；之後做公開版要再掃一次","feedback.md 文末「隱私」"],
 ["中","過長的單一命令在 Windows 上送不出去","D","本步第一次把產生頁面的程式直接交給 shell，被拒絕「太長」；改存成暫存檔再執行","本步觀察"],
 ["低","長檔第一次讀取被截斷，文件又沒有目錄","E","第 19 批八百多行，第一次只回三百多行，容易以為讀完了","feedback.md 文末「長檔截斷」"],
 ["低","執行中「主要工作目錄」會跟著 cd 漂移","A、D","本步在 docs/survey、.cache/survey-d 執行命令後，環境把主要工作目錄跟著改過去","bugs.md 文末 #4；本步觀察"],
 ["低","合併執行的多個命令只要最後一步失敗，整批標成錯誤","A","要往下讀才知道只有最後一步失敗","bugs.md 文末 #5"],
 ["低","派工指定的檔名樣式漏掉兩份退修文件","A","22b-fix-collab、23b-fix-models 由執行者自行補入","bugs.md 文末 #8"],
 ["低","檔案清單依修改時間排序，不等於批次順序","E","要逐檔打開確認日期與版本","feedback.md 文末「檔案順序」"],
 ["低","查詢指令寫錯（PowerShell 參數、環境沒有 head）","B","B 自述屬查詢指令錯誤，不算碼嶼故障；列出供參考","metrics.md 文末「錯誤」"],
];
const positives=[
 ["四種不同的代理（Claude Code、Codex、Antigravity、DeepSeek Harness）各自完成分工，檔案沒有互相覆蓋","派工結果；feedback.md 文末「好的地方」"],
 ["A、B 全程沒有出現權限或批准提示，也沒有等待人工回覆","bugs.md 文末 #7；metrics.md 文末「權限與等待」"],
 ["ACP 島讀檔免批准，可一次平行讀十餘份文件","roadmap.md 文末 #3"],
 ["附加資料夾清單會自動告訴 ACP 島，不必回頭問路徑","roadmap.md 文末 #4"],
 ["各分工都主動標註了自己的盤點邊界與未驗證項目","roadmap.md 開頭聲明；metrics.md「判讀限制」；feedback.md「分析限制」"],
];
const workers=[
 ["A","Bug 與修正史調查","Claude Code","bugs.md、bugs.json"],
 ["B","迭代數據與量化指標","Codex","metrics.md、metrics.json"],
 ["C","優化空間與未來方向","Antigravity（ACP 島）","roadmap.md"],
 ["E","使用者批註與需求主題","DeepSeek Harness（ACP 島）","feedback.md"],
 ["D","彙整成匯報頁面（本頁）","Claude Code","index.html、README.md"],
];
const conflicts=[
 ["「卡住提醒被額度更新蓋掉」修好了沒有？","feedback.md 寫「第 21 批修掉」，當作已完成的一項。","bugs.md 把 B105（BUG-02）列為 🟨 部分修，完整版「分開連線存活與真的有進度」仍在待辦；roadmap.md M3 與 O4 也列為缺口。","本頁採「部分修」：表面症狀修了，根本的判斷方式還沒改。"],
 ["「P0」代表什麼？","bugs.md 的 P0 是 bug 嚴重度（當機或資料遺失）。","roadmap.md 的 P0 是優化優先級；O1「畫面重算」是效能問題，不是當機。","本頁 bug 用紅色系圓點標籤，優化用藍色系方形標籤，兩者不能直接比較。"],
 ["1.2.1 算不算一個版本？","bugs.md 把 B090–B092 歸在「1.2.1」階段。","metrics.md：1.2.1 沒有發佈標籤，三項重點併入 1.3.0；正式發佈只算 6 次。","發佈次數採 6 次；1.2.1 只當作 bug 的階段標籤。"],
 ["Codex 版本數字","bugs.md B118 寫「Codex 已驗證版本落後（0.177.1）」。","roadmap.md O8 寫已驗證版本（verifiedCli）停在 0.169.0-alpha.11.1。","兩個數字不同，可能一個指實際安裝的版本、一個指已驗證的版本。本次沒有核對原始碼，照錄並標為未核對。"],
 ["「試用」指的是哪一次？","metrics.md 的試用用量 392,711 token 來自 12/09 的 1 串、3 回合。","feedback.md 的「試用週」指 1.4.0 試用版（第 22 批）。","兩者不是同一次試用；392,711 不能代表 1.4.0 試用週的用量。"],
 ["ACP 島有沒有搜尋工具？","roadmap.md（Antigravity 島）：沒有 glob／grep，無法列出資料夾。","feedback.md（DeepSeek Harness 島）：讀檔、glob、grep 對純調查夠用。","不是誰寫錯，而是不同 ACP 島的工具不同；本頁列為使用測試問題 U1。"],
 ["效能有多急？","roadmap.md 把 O1 畫面重算列為唯一的 P0，建議第一步先做。","feedback.md 把「效能與資源」列為中、大致滿足（8 小時耐久測試通過）；bugs.md 的五大風險也沒有效能。","視角不同：C 看程式結構，E 看使用者感受。本頁綜合清單把可靠性排在效能前面。"],
 ["「一次就過」的比例","metrics.md：38.1% 功能派工沒有另開修正單，並明說這不是驗收通過率。","bugs.md：沒有修正單的 07 檢查點功能，到 1.4.0 仍出現 P0（B099 清理時刪光回合）。","38.1% 只當參考，不代表那些功能沒有 bug。"],
 ["bug 調查從哪一天開始？","bugs.md：從 M1（12/06）開始。","metrics.md：git 提交從 12/07 開始，1.0.0 標籤前沒進版本庫的工作不在提交圖內。","不是矛盾，是範圍不同；時間線把 12/06–12/07 標成「1.0 前」。"],
];
const synth=[
 ["高","讓使用者敢把工作放著：卡住判斷分成「還連著」和「真的有進度」，並讓收件匣的完成卡只留最新一張","bugs.md 風險第 5 名、B105 部分修、B117 未修；roadmap.md O4、建議下一步 #1–2；feedback.md 前 5 名第 1、M5"],
 ["高","存檔讀寫出錯時有一套共用的退路，升級後也能退回舊版","bugs.md 風險第 2 名、R01（6 次；7 個 P0 中占 5 個）、B107 部分修；feedback.md 主題 5「升級要能退回」。roadmap.md 的 O1–O9 沒有對應項目"],
 ["高","隔離工作區（worktree）補完整端對端測試，並用真的被鎖住的資料夾驗證","bugs.md 風險第 1 名、R08（12/12–12/14 修 6 個）；feedback.md 把「合併工作區失敗幾次」列為試用週考題；roadmap.md O6"],
 ["高","減輕 ACP 島的審批負擔：一般對話也能「這串都允許」，或提供唯讀命令集","roadmap.md 建議下一步 #2、方向 2；feedback.md H4（一個任務批准 39 次、25 分鐘在等人）；本次使用測試 U1–U2"],
 ["中","每接一家新 CLI 都重檢「沒回報不能顯示 0」，並更新已驗證的 CLI 樣本","bugs.md 風險第 3、4 名、R02；roadmap.md O8；feedback.md 前 5 名第 4"],
 ["中","處理效能熱點、拆分巨型程式檔，為圓桌等大功能鋪路","roadmap.md O1–O3、建議下一步 #1、#3；feedback.md 主題 6 判為大致滿足"],
];
const gaps=[
 "bugs.md 的第 2 大風險「存檔讀寫出錯沒有退路」（含 5 個 P0），在 roadmap.md 的 O1–O9 裡沒有對應的優化項目。",
 "feedback.md 最高級別的 H1「交接摘要卡＋傳輸範圍預覽」，roadmap.md 只在方向 1（F3 王冠）間接提到，沒有獨立的優化項目。",
 "bugs.md 第 1 大風險 worktree 談的是「穩定性」；roadmap.md O6 談的是「通用化」，兩者不是同一件事。",
];
const dirs=[
 ["1. 多島結構化決策（圓桌＋王冠）","讓多座島各自獨立作答、匿名互評，再由人拍板；大專案可以分階段，主導島能記住並交接。","圓桌第一期任務書已定案；要先有「用完即丟」的對話層級工作區（O6）。","盲寫加互評會讓 token 倍增；流程太重，日常就不會用。"],
 ["2. ACP 島一等公民化","讓 Antigravity、DeepSeek 等島補上唯讀保證、「本串命令都允許」、自動續跑與 token 回報。","碼嶼這邊的命令放行規則；丟棄式工作區（O6）；真機額度錯誤樣本與 v2 預留（O9）。","各家 CLI 差異大、上游常變；條款與額度邊界要保守處理。"],
 ["3. 透明化工作台","讓使用者看見碼嶼額外塞給 AI 多少內容與 token，常駐顯示 Git 狀態，並提供「做到驗證通過為止」的目標迴圈。","盤點所有注入內容；唯讀 Git 狀態卡；串接驗證命令與預算上限。","自動迴圈失控會燒光額度；介面資訊過多。"],
 ["4. 跨平台正式發佈","macOS 實機驗證、程式簽章與更新提醒，讓外部使用者能放心安裝。","先完成 O5；決定要不要負擔簽章年費。","固定成本；太早引入自動更新會增加安全風險。"],
 ["5. 按需開啟的共用工具層","用碼嶼的 MCP 架構，按專案、按島開關瀏覽器等外部工具，預設關閉。","確認真的有需求；先做方向 3 讓 token 成本看得見；高風險網頁動作要專屬批准。","每掛一組工具，每輪都要多付 token；接觸登入狀態有安全風險。"],
];
const unmet=[
 ["高","H1","換島接手不重講：交接摘要卡＋傳輸範圍預覽","◐ 摘要卡與「傳到哪、傳多少」未做"],
 ["高","H2","停止要真的停；接手前確認原工作已停","◐「確認停止後再接手」未做"],
 ["高","H3","回來一眼看懂：已交付、驗證結果、父島已收到","◐ 試用週仍在驗證"],
 ["高","H4","審批負擔：ACP 島逐條批准","◐ 一般對話仍沒有「這串都允許」"],
 ["中","M1","對話區空間目標（70%／60%）","◐ 沒有驗收數字"],
 ["中","M2","ACP 島「只評不改」","○ 只有提案"],
 ["中","M3","斜線指令後續（/goal 狀態條、Codex skills、Antigravity 計畫卡）","◐ 部分已做"],
 ["中","M4","Windows PowerShell 5.1 提示","○ 9 個對話裡 8 次語法錯誤"],
 ["中","M5","完成卡去重","○ 耐久測試留下 692 張"],
 ["中","M6","Mac 實機與換資料夾手動流程","○ 沒有實機"],
 ["中","M7","通知點擊跳回碼嶼","？未確認"],
 ["中","M8","用量「為什麼貴」的說明","◐ 介面沒有集中說明"],
 ["中","M9","群聊成本與互動","○ 凍結中，未優化"],
 ["低","L1","島嶼細節（水平捲軸、系統匣「0 個回合」等）","◐／○"],
 ["低","L2","生活與群聊細節","◐ 主幹有，細節未做"],
 ["低","L3","命名與入口（「交接」改名「委派」、唯讀 git 卡）","○ 待決定"],
 ["低","L4","自動壓縮與待辦清單的真機驗證","○ 只有模擬"],
];
const specs=[
 ["M1","骨架、統一對話、Codex／Claude 轉接","✅ 已完成","—"],
 ["M2","任務看板、分工、協調者","✅ 已完成","—"],
 ["M3","狀態機、卡住偵測、收件匣、通知","🟡 部分完成","卡住判斷沒有分雙軌；完成卡不去重"],
 ["M4","額度、預算、自動續跑、接力","🟡 部分完成","ACP 島不能自動續跑；DeepSeek 沒有官方 token 回報"],
 ["M5","ACP 通用島、檔案檢查點","🟡 部分完成","只支援 ACP v1；ACP 島無法保證唯讀"],
 ["M6","島嶼視圖","✅ 已完成","—"],
 ["M7","桌面浮窗、統計、時間軸","🟡 部分完成","macOS 浮窗未照設計補齊"],
 ["其他","macOS 預覽版","🟡 部分完成","沒有實機驗證、未簽章"],
 ["其他","圓桌會審、F3 王冠、/goal 迴圈","⬜ 未開始／暫緩","12/14 暫緩排程"],
];

const darkVars=`color-scheme:dark;
  --page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;--axis:#474747;--border:rgba(255,255,255,.12);--wash:#16263b;
  --blue:#338ced;--accent:#84b9f3;
  --sv0:#f6b7a8;--sv1:#ec7a68;--sv2:#d9403f;--sv3:#8f2526;
  --pr0:#9dc8f7;--pr1:#519ced;--pr2:#2370cd;--pr3:#1757ac;
  --si0:#0b0b0b;--si1:#0b0b0b;--si2:#fff;--si3:#fff;--bi0:#fff;--bi1:#0b0b0b;--bi2:#0b0b0b;
  --goodtext:#53c556;`;

const html=`<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>碼嶼 CoopLand 迭代調查匯報｜2026-12-14</title>
<style>
:root{
 color-scheme:light;
 --page:#f6f6f4;--surface:#ffffff;--ink:#191919;--ink2:#666666;--grid:#e7e7e7;--axis:#c2c2c2;--border:rgba(11,11,11,.10);--wash:#eef4fc;
 --blue:#257de0;--accent:#1b64be;
 --sv0:#7a1617;--sv1:#b8292a;--sv2:#de5a4f;--sv3:#eb9580;
 --pr0:#0f4a96;--pr1:#2370cd;--pr2:#519ced;--pr3:#84b9f3;
 --si0:#fff;--si1:#fff;--si2:#fff;--si3:#0b0b0b;--bi0:#0b0b0b;--bi1:#fff;--bi2:#fff;
 --good:#0aac23;--warn:#fbb315;--serious:#f18a59;--crit:#dc3c3d;--goodtext:#006c10;
}
@media (prefers-color-scheme:dark){ :root:where(:not([data-theme="light"])){ ${darkVars} } }
:root[data-theme="dark"]{ ${darkVars} }
*{box-sizing:border-box}
html{scroll-behavior:smooth;scroll-padding-top:64px}
body{margin:0;background:var(--page);color:var(--ink);font:15px/1.7 system-ui,-apple-system,"Segoe UI","Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif}
a{color:var(--accent)}
header.top{position:sticky;top:0;z-index:5;background:var(--surface);border-bottom:1px solid var(--border)}
.bar{max-width:1120px;margin:0 auto;padding:10px 20px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.bar strong{font-size:15px}
nav{display:flex;gap:2px;flex-wrap:wrap;flex:1}
nav a{color:var(--ink2);text-decoration:none;font-size:13px;padding:4px 8px;border-radius:6px}
nav a:hover,nav a:focus{background:var(--wash);color:var(--ink)}
button.theme{border:1px solid var(--border);background:var(--surface);color:var(--ink);border-radius:8px;padding:5px 10px;font:inherit;font-size:13px;cursor:pointer}
main{max-width:1120px;margin:0 auto;padding:12px 20px}
.hero{padding:26px 0 4px}
.hero h1{margin:0 0 6px;font-size:30px;line-height:1.3}
.hero p{margin:0;color:var(--ink2)}
section{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:24px 26px;margin:22px 0}
@media (max-width:640px){section{padding:18px 14px}}
section>h2{margin:0 0 4px;font-size:22px}
section>h2 .no{display:inline-block;min-width:28px;color:var(--ink2);font-weight:500}
.lead{color:var(--ink2);margin:0 0 16px;font-size:15.5px}
h3{font-size:17px;margin:28px 0 8px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;margin:16px 0}
.card{border:1px solid var(--border);border-radius:12px;padding:14px 16px;display:flex;flex-direction:column}
.card .k{font-size:13px;color:var(--ink2)}
.card .v{font-size:34px;font-weight:650;line-height:1.25;margin:4px 0}
.card .v small{font-size:15px;font-weight:500;color:var(--ink2)}
.card .d{font-size:13.5px;margin:0 0 6px}
.card .src{margin-top:auto}
.card.next{grid-column:1/-1;background:var(--wash);border-color:transparent}
.card.next .v{font-size:22px}
.src{font-size:12px;color:var(--ink2);margin:6px 0 0;line-height:1.5}
.src::before{content:"ⓘ ";}
td .src::before,li .src::before{content:"";}
li .src,.callout .src{display:block}
.chart{width:100%;height:auto;display:block;margin:8px 0}
.chart text{font-family:inherit}
.chart .grid{stroke:var(--grid);stroke-width:1}
.chart .axis{stroke:var(--axis);stroke-width:1}
.chart .tick{fill:var(--ink2);font-size:12px;font-variant-numeric:tabular-nums}
.chart .lab{fill:var(--ink);font-size:13px}
.chart .val,.chart .rel{fill:var(--ink);font-size:12px;font-weight:600}
.chart .note,.chart .axt{fill:var(--ink2);font-size:12px}
.chart .in{fill:#fff;font-size:13px;font-weight:600}
.chart .in.dk{fill:#0b0b0b}
.chart .in.si0{fill:var(--si0)}.chart .in.si1{fill:var(--si1)}.chart .in.si2{fill:var(--si2)}.chart .in.si3{fill:var(--si3)}
.chart .in.bi0{fill:var(--bi0)}.chart .in.bi1{fill:var(--bi1)}.chart .in.bi2{fill:var(--bi2)}
.chart .hit{fill:transparent;outline:none}
.chart .hit:hover,.chart .hit:focus{fill:var(--ink);fill-opacity:.06}
.chart .m-blue{fill:var(--blue)}
.chart .mk-rel{fill:var(--accent);stroke:var(--surface);stroke-width:2}
.chart .mk-draft{fill:var(--surface);stroke:var(--ink2);stroke-width:2}
.chart .relline{stroke:var(--axis);stroke-width:1}
.chart .wash{fill:var(--wash)}
.chart .ring{stroke:var(--surface);stroke-width:2}
.chart .pt{outline:none}
.chart .pt:focus circle,.chart .pt:hover circle{stroke:var(--ink)}
.sv-p0{fill:var(--sv0);background:var(--sv0)}.sv-p1{fill:var(--sv1);background:var(--sv1)}.sv-p2{fill:var(--sv2);background:var(--sv2)}.sv-p3{fill:var(--sv3);background:var(--sv3)}
.pr-p0{fill:var(--pr0);background:var(--pr0)}.pr-p1{fill:var(--pr1);background:var(--pr1)}.pr-p2{fill:var(--pr2);background:var(--pr2)}.pr-p3{fill:var(--pr3);background:var(--pr3)}
.c-ok{fill:var(--good);background:var(--good)}.c-re{fill:var(--warn);background:var(--warn)}.c-pa{fill:var(--serious);background:var(--serious)}.c-no{fill:var(--crit);background:var(--crit)}
.c-b0{fill:var(--pr3);background:var(--pr3)}.c-b1{fill:var(--pr1);background:var(--pr1)}.c-b2{fill:var(--pr0);background:var(--pr0)}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:13px;color:var(--ink2);margin:6px 0}
.legend span{display:inline-flex;align-items:center;gap:6px}
.sw{display:inline-block;width:12px;height:12px;border-radius:3px}
.sev{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:650;border:1px solid var(--border);border-radius:999px;padding:0 8px 0 6px;white-space:nowrap;color:var(--ink)}
.sev i{width:9px;height:9px;border-radius:50%;display:inline-block}
.sev-p0 i{background:var(--sv0)}.sev-p1 i{background:var(--sv1)}.sev-p2 i{background:var(--sv2)}.sev-p3 i{background:var(--sv3)}
.pri{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:650;border:1px solid var(--border);border-radius:6px;padding:0 7px;white-space:nowrap}
.pri i{width:9px;height:9px;border-radius:2px;display:inline-block}
.lvl{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:650;border-radius:6px;padding:0 7px;white-space:nowrap;border:1px solid var(--border);color:var(--ink)}
.lvl::before{content:"";width:4px;height:12px;border-radius:2px;background:var(--axis)}
.lvl-h::before,.lvl-mh::before{background:var(--crit)}
.lvl-m::before{background:var(--warn)}
.lvl-l{color:var(--ink2)}
.st{font-size:12.5px;white-space:nowrap;font-weight:600}
.st-ok{color:var(--goodtext)}
.chip{display:inline-block;font-size:11.5px;font-variant-numeric:tabular-nums;border:1px solid var(--border);border-radius:5px;padding:0 5px;margin:1px 3px 1px 0;color:var(--ink2)}
.chip:hover,.chip:focus{color:var(--ink);border-color:var(--ink2);outline:none}
.tw{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:13.5px}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--grid);vertical-align:top}
th{font-weight:600;color:var(--ink2);font-size:12.5px;white-space:nowrap}
td:first-child{white-space:nowrap}
details{margin:6px 0 10px}
summary{cursor:pointer;color:var(--accent);font-size:13px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:14px}
@media (max-width:820px){.grid2{grid-template-columns:1fr}}
.box{border:1px solid var(--border);border-radius:12px;padding:12px 16px}
.box h4{margin:0 0 4px;font-size:15px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.box p{margin:2px 0;font-size:14px}
.risk{display:grid;grid-template-columns:40px 1fr;gap:4px 10px;padding:12px 0;border-bottom:1px solid var(--grid)}
.risk:last-of-type{border-bottom:0}
.risk .rk{font-size:26px;font-weight:650;color:var(--ink2);line-height:1.1}
.risk h4{margin:0 0 2px;font-size:15.5px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.risk p{margin:2px 0;font-size:14px}
.callout{border-left:4px solid var(--crit);background:var(--wash);padding:10px 14px;border-radius:0 10px 10px 0;margin:14px 0;font-size:14px}
.callout.info{border-left-color:var(--blue)}
.takeaways{margin:6px 0 0;padding-left:22px}
.takeaways li{margin:7px 0}
.tlv{list-style:none;margin:10px 0;padding:0;position:relative}
.tlv::before{content:"";position:absolute;left:101px;top:10px;bottom:10px;width:2px;background:var(--grid)}
.tlv li{display:grid;grid-template-columns:88px 26px 1fr;padding:7px 0}
.tlv .dt{color:var(--ink2);font-size:13px;font-variant-numeric:tabular-nums;text-align:right;padding-right:6px;padding-top:1px}
.tlv .dot{width:14px;height:14px;border-radius:50%;background:var(--accent);border:3px solid var(--surface);margin:4px 0 0 7px;position:relative;z-index:1;box-sizing:content-box;margin-left:5px}
.tlv .dot.draft{background:var(--surface);box-shadow:inset 0 0 0 2px var(--ink2)}
.tlv .dot.pre{background:var(--ink2)}
.tlv h4{margin:0;font-size:15px}
.tlv p{margin:3px 0;font-size:13.5px}
.feat{display:inline-block;font-size:12px;background:var(--wash);border-radius:5px;padding:0 6px;margin:2px 4px 0 0}
.mini{display:inline-flex;height:8px;vertical-align:middle;margin-left:6px;gap:2px}
.mini i{display:block;height:8px;border-radius:2px}
.minit{font-size:12px;color:var(--ink2)}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin:12px 0}
.kpi{border:1px solid var(--border);border-radius:10px;padding:10px 12px}
.kpi b{display:block;font-size:21px}
.kpi span{font-size:12.5px;color:var(--ink2)}
.dir{border:1px solid var(--border);border-radius:12px;padding:14px 16px;margin:10px 0}
.dir h4{margin:0 0 6px;font-size:16px}
.dir dl{margin:0;display:grid;grid-template-columns:72px 1fr;gap:4px 10px;font-size:14px}
.dir dt{color:var(--ink2)}
.dir dd{margin:0}
#tip{position:fixed;left:0;top:0;pointer-events:none;z-index:20;background:var(--ink);color:var(--surface);font-size:12.5px;padding:6px 9px;border-radius:7px;max-width:320px;line-height:1.5;opacity:0;transition:opacity .08s;white-space:pre-line}
footer{color:var(--ink2);font-size:12.5px;text-align:center;padding:16px 0 40px}
nav a{white-space:nowrap}
@media (max-width:700px){header.top{position:static}nav{flex-wrap:nowrap;overflow-x:auto;flex-basis:100%;order:3}.tlv li{grid-template-columns:70px 24px 1fr}.tlv::before{left:83px}}
@media print{header.top{position:static}nav,button.theme{display:none}section{break-inside:auto}}
@media (forced-colors:active){.sev i,.sw,.mini i,.pri i{forced-color-adjust:none}}
</style>
</head>
<body>
<header class="top"><div class="bar"><strong>碼嶼 CoopLand 迭代調查匯報</strong>
<nav aria-label="章節">
<a href="#summary">摘要</a><a href="#timeline">時間線</a><a href="#bugs">Bug</a><a href="#feedback">回饋</a><a href="#optimize">優化</a><a href="#future">未來</a><a href="#usage">使用測試</a><a href="#conflicts">來源差異</a><a href="#sources">資料來源</a>
</nav>
<button class="theme" id="themeBtn" type="button">◐ 切換深淺色</button>
</div></header>
<main>
<div class="hero">
<h1>碼嶼 CoopLand：迭代調查匯報</h1>
<p>資料快照 2026-12-14（台灣時間）・範圍從 M1 開發（12/06）到 chat-redesign 分支（12/14）・由五個分工、四種代理在碼嶼裡協作完成</p>
<p class="src">每個數字或結論下方的小字註明出自哪份檔案，檔案都在同一個資料夾（docs/survey/）。把滑鼠移到圖表上，或用 Tab 鍵移過去，可以看到細節。</p>
</div>

<section id="summary">
<h2><span class="no">1</span>一頁摘要</h2>
<p class="lead">碼嶼在 7 天內發佈了 6 個版本，功能交付很快；但最嚴重的問題集中在「出錯時的退路」，而使用者最在意的是「敢不敢把工作放著」。</p>
<div class="cards">
 <div class="card"><span class="k">正式發佈</span><span class="v">${M.timeline.publishedCount} <small>個版本</small></span><p class="d">12/07 的 1.0.0 到 12/13 的 1.4.0。另有 1.2.1 只寫了說明，併入 1.3.0。</p>${src("metrics.json → timeline.publishedCount、releases；本頁以 git 標籤核對")}</div>
 <div class="card"><span class="k">調查到的 bug</span><span class="v">${sb.total} <small>個</small></span><p class="d">${bst["已修"]+bst["反覆出現"]} 個已修（其中 ${bst["反覆出現"]} 個屬於「同類問題還會再來」），${bst["部分修"]} 個部分修，${bst["未修"]} 個未修。</p>${src("bugs.json → stats.total、stats.byStatus")}</div>
 <div class="card"><span class="k">最嚴重的兩級</span><span class="v">${bs.P0} <small>P0</small>・${bs.P1} <small>P1</small></span><p class="d">${sevTag("P0")} 當機或資料遺失、${sevTag("P1")} 功能失效。7 個 P0 中有 5 個出在「資料儲存」。</p>${src("bugs.json → stats.bySeverity、stats.moduleBySeverity")}</div>
 <div class="card"><span class="k">功能派工沒另開修正單</span><span class="v">${M.briefs.firstPassProxyPct}<small>%</small></span><p class="d">21 份功能派工中 8 份沒有配對的修正單。<b>這只是替代指標，不是驗收通過率。</b></p>${src("metrics.json → briefs.firstPassProxyPct、distribution")}</div>
 <div class="card next"><span class="k">最重要的下一步（本頁綜合判斷）</span><span class="v">讓使用者「敢把工作放著」</span><p class="d">把卡住判斷分成「還連著」和「真的有進度」，並讓收件匣的完成卡只留最新一張。三份來源都指向這裡：bug 調查列為部分修與未修、優化建議列為 O4、使用者回饋排第 1 名。</p>${src("bugs.md 風險第 5 名、B105、B117；roadmap.md O4、建議下一步 #1–2；feedback.md 前 5 名第 1、M5")}</div>
</div>
<h3>三個重點</h3>
<ol class="takeaways">
 <li><b>功能本身很少當機，出事多在「出錯時的退路」。</b>讀到壞檔、檔案被鎖、資料夾搬家、寫入失敗，就讓 App 打不開；同一類錯誤出現 6 次，每次都是單點補洞。<span class="src">來源：bugs.md「三句話結論」#1、§2.6 R01</span></li>
 <li><b>使用者要的不是更多功能，而是放心離開。</b>8 個回饋主題中，「狀態可讀性與放心離開」出現在 13 份批註，排第 1；「停止、繼續、審批的控制權」排第 2。<span class="src">來源：feedback.md「回饋主題地圖」「前 5 件事」</span></li>
 <li><b>最新的隔離工作區（worktree）是目前最不穩的地方。</b>12/12 到 12/14 修了 6 個，包含 1 個不問就刪掉改動的 P0，大多還沒跑完整的端對端測試。<span class="src">來源：bugs.md 風險第 1 名、R08</span></li>
</ol>
</section>

<section id="timeline">
<h2><span class="no">2</span>迭代時間線</h2>
<p class="lead">12/13 單日 25 筆提交，占工作區歷史的 ${M.commits.peakSharePct}%，當天也發佈了 1.4.0。12/14 的 12 筆還只在工作分支上。</p>
${commitChart()}
<div class="legend"><span><i class="sw" style="background:var(--blue)"></i>每日提交數（筆）</span><span><i class="sw" style="background:var(--accent);border-radius:50%"></i>正式發佈</span><span><i class="sw" style="box-shadow:inset 0 0 0 2px var(--ink2);border-radius:50%"></i>草案，未發佈</span></div>
${src("metrics.json → commits.daily、timeline.releases（日期是本機 git 標籤建立日，不是下載頁上架時間）；本頁以 git 核對提交總數 74")}
<details><summary>看數據表</summary>${tbl(["日期","當日提交","累計","主線上的提交"],M.commits.daily.map(p=>[p.date,p.commits,p.cumulative,p.mainCommits]))}</details>

<h3>每個版本做了什麼、修了多少 bug</h3>
<ul class="tlv">
 <li><span class="dt">12/06–12/07</span><span class="dot pre"></span><div><h4>1.0 前：M1–M7 開發</h4><p>每個里程碑都有一輪退修，所以 bug 數最多。這段開發大多在 git 紀錄之前。</p><p>該階段 bug：<b>${sb.byPhase["1.0 前"].total}</b> 個 ${miniBar(sb.byPhase["1.0 前"])}</p></div></li>
 ${tl.map(r=>{const ph=sb.byPhase[phaseOf[r.version]]; return `<li><span class="dt">${r.date?r.date.slice(5).replace("-","/"):"12/09 草案"}</span><span class="dot${r.date?"":" draft"}"></span><div><h4>${r.version}${r.date?"":"（未單獨發佈，併入 1.3.0）"}・${r.featureCount} 項重點</h4><p>${r.features.map(f=>`<span class="feat">${esc(f)}</span>`).join("")}</p>${ph?`<p>該階段 bug：<b>${ph.total}</b> 個 ${miniBar(ph)}</p>`:""}</div></li>`}).join("\n ")}
 <li><span class="dt">12/13–12/14</span><span class="dot pre"></span><div><h4>1.4.0 之後（chat-redesign 分支）</h4><p>worktree、側欄、額度顯示等修正，尚未推送。</p><p>該階段 bug：<b>${sb.byPhase["1.4.0 後"].total}</b> 個 ${miniBar(sb.byPhase["1.4.0 後"])}</p></div></li>
</ul>
${sevLegend}
${src("功能：metrics.json → timeline.releases（重點數以發佈說明主段計，跨版可能重複，不能相加）；bug：bugs.json → stats.byPhase（1.0.0 沒有獨立階段；另有「開發流程」1 個未列入時間線）")}

<h3>開發規模（工作區快照）</h3>
<div class="kpis">
 <div class="kpi"><b>${fmt(M.commits.total)}</b><span>筆提交（主線 ${M.commits.mainTotal}）</span></div>
 <div class="kpi"><b>${fmt(M.inventory.active.totals.codeLines)}</b><span>行程式與樣式</span></div>
 <div class="kpi"><b>${fmt(M.inventory.active.testTotals.declarations)}</b><span>處測試宣告（不是執行數）</span></div>
 <div class="kpi"><b>${fmt(M.inventory.active.i18n.uniqueKeys)} × 8</b><span>個介面字串，八種語言一致</span></div>
 <div class="kpi"><b>${M.briefs.briefCount}</b><span>份派工文件（功能 ${M.briefs.featureCount}、修正 ${M.briefs.fixRounds}、其他 5）</span></div>
</div>
${src("metrics.json → commits.total、inventory.active.totals.codeLines、testTotals.declarations、i18n.uniqueKeys、briefs")}
<h3>每份功能派工補了幾輪</h3>
${tallBar(fr.map((d,i)=>({label:`${d.rounds} 輪修正：${d.ids.join("、")}`,value:d.count,cls:"c-b"+i,ink:"bi"+i})),"fr","功能派工的修正輪數分布")}
<div class="legend">${fr.map((d,i)=>`<span><i class="sw c-b${i}"></i>${d.rounds} 輪修正：${d.count} 份（${d.percent}%）</span>`).join("")}</div>
<p style="font-size:14px;margin:6px 0">多數功能補過一輪，只有 M1（01）補到第二輪。「0 輪」只代表沒有另開修正單，不代表沒有 bug：例如 0 輪的檢查點功能（07），到 1.4.0 仍出現 P0（B099）。</p>
${src("metrics.json → briefs.distribution（平均 0.67 輪）；B099 見 bugs.json")}
<div class="callout info"><b>試用數據很少，不要拿來推算。</b>可核對的試用紀錄只有 12/09 的 1 串、3 個回合，共回報 ${fmt(M.trial.totalTokens)} token（2 個完成、1 個中斷；快取讀取占 ${M.trial.cacheReadSharePct}%，這是處理量占比，不是費用占比）。另一串沒有事件檔，用量未知。<span class="src">來源：metrics.json → trial；metrics.md「試用」</span></div>
</section>

<section id="bugs">
<h2><span class="no">3</span>Bug 概況</h2>
<p class="lead">共 ${sb.total} 個。數量最多的是介面（UI），但多是體驗問題；最嚴重的 P0 集中在資料儲存。</p>
<div class="legend" style="margin-bottom:10px"><b style="color:var(--ink)">嚴重度標籤：</b>${SEV.map(s=>`<span>${sevTag(s)} ${sevName[s]}</span>`).join("")}</div>
<div>
<div><h3 style="margin-top:8px">嚴重度分布</h3>
${tallBar(SEV.map((s,i)=>({label:`${s} ${sevName[s]}`,value:bs[s],cls:"sv-"+s.toLowerCase(),ink:"si"+i})),"sevb","bug 嚴重度分布")}
<div class="legend">${SEV.map(s=>`<span><i class="sw sv-${s.toLowerCase()}"></i>${s}：${bs[s]}</span>`).join("")}</div></div>
<div><h3 style="margin-top:8px">處理狀態</h3>
${tallBar([["已修","ok"],["反覆出現","re"],["部分修","pa"],["未修","no"]].map(([k,c])=>({label:k,value:bst[k],cls:"c-"+c,ink:c==="re"?"dk":""})),"stb","bug 處理狀態")}
<div class="legend"><span><i class="sw c-ok"></i>✓ 已修 ${bst["已修"]}</span><span><i class="sw c-re"></i>↻ 反覆出現 ${bst["反覆出現"]}</span><span><i class="sw c-pa"></i>◐ 部分修 ${bst["部分修"]}</span><span><i class="sw c-no"></i>✕ 未修 ${bst["未修"]}</span></div></div>
</div>
${src("bugs.json → stats.bySeverity、stats.byStatus；本頁從 121 筆明細重算，數字一致。「反覆出現」的那一筆本身已修，但同類問題可能再來")}

<h3>各模組的 bug 數與嚴重度</h3>
${stackChart(modRows,"mod","各模組 bug 數，依嚴重度堆疊")}
${sevLegend}
${src("bugs.json → stats.moduleBySeverity、stats.byModule")}
<details><summary>看數據表</summary>${tbl(["模組","P0","P1","P2","P3","合計"],modRows.map(r=>[r.label,r.P0||"",r.P1||"",r.P2||"",r.P3||"",`<b>${r.total}</b>`]))}</details>

<h3>各版本階段的 bug 數</h3>
${stackChart(phaseRows,"ph","各版本階段 bug 數，依嚴重度堆疊")}
${sevLegend}
<p style="font-size:14px;margin:6px 0">1.0 之後 P0 並沒有減少：1.0.1、1.1.0 和 1.4.0 都還有。</p>
${src("bugs.json → stats.byPhase；bugs.md §2.5")}
<details><summary>看數據表</summary>${tbl(["階段","P0","P1","P2","P3","合計"],phaseRows.map(r=>[r.label,r.P0||"",r.P1||"",r.P2||"",r.P3||"",`<b>${r.total}</b>`]))}</details>

<h3>風險最高的 5 個區域</h3>
${B.topRisks.map(r=>`<div class="risk"><span class="rk">${r.rank}</span><div><h4>${esc(r.area)} ${lvl(r.level)}</h4><p>${esc(r.reason)}</p><p>相關 bug：${r.bugIds.map(bugChip).join("")}</p></div></div>`).join("")}
${src("bugs.json → topRisks；細節見 bugs.md §3。把滑鼠移到 bug 編號上可看標題")}
<div class="callout">橫跨所有區域的驗證缺口：執行者的沙盒開不了 Electron，幾乎每份退修回報都寫著「端對端測試未驗證」，要等總監另外補跑；整批測試的偶發失敗從 M2 到現在都沒根治。<span class="src">來源：bugs.md §3 附註；B120、B021、B054</span></div>

<h3>還沒完全解決的 ${unresolved.length} 個</h3>
${tbl(["編號","問題","模組","嚴重度","狀態"],unresolved.map(b=>[b.id,esc(b.title),esc(b.module),sevTag(b.severity),stTag(b.status)]))}
${src("bugs.json → bugs（狀態為「未修」或「部分修」）")}

<h3>反覆出現的問題（${B.recurring.length} 組）</h3>
${tbl(["代號","問題","種類","次數","目前狀況"],B.recurring.map(r=>[r.id,esc(r.name)+"<br>"+r.bugIds.map(bugChip).join(""),`<span style="white-space:nowrap">${esc(r.kind)}</span>`,`<b>${r.count}</b>`,esc(r.currentState)]))}
${src("bugs.json → recurring；bugs.md §2.6")}
</section>

<section id="feedback">
<h2><span class="no">4</span>使用者回饋主題</h2>
<p class="lead">整理自 26 份批註。回饋最密集的不是「功能不夠」，而是「不敢走開」：狀態要可信、停止要真的停、回來要看得懂。</p>
${heatChart()}
${src("feedback.md「回饋主題地圖」。熱度＝出現在幾份批註，同一份批註只算一次；不是提及次數，也不是滿意度")}
${tbl(["主題","重要級別","目前狀態","需求一句話"],themes.map(t=>[esc(t.n),lvl(t.l),esc(t.st),esc(t.need)]))}

<h3>使用者最在意的前 5 件事</h3>
<div class="grid2">
 <div class="box"><h4>1. 放心離開 ${lvl("高")}</h4><p>卡住、撞額度、中斷、完成都要主動告知；回來不用重讀全部對話。◐ 部分滿足</p></div>
 <div class="box"><h4>2. 停止、繼續、審批的控制權 ${lvl("高")}</h4><p>停止就是暫停，繼續不要多花一回合。第 20 批一個任務批准 39 次、25 分鐘在等人。◐ 部分滿足</p></div>
 <div class="box"><h4>3. 結果優先 ${lvl("高")}</h4><p>誰做完、交付物在哪、驗證過沒、下一步是誰；不是先看 token 表。◐ 部分滿足</p></div>
 <div class="box"><h4>4. 用量與成本透明 ${lvl("高")}</h4><p>不能捏造 0、估算要標示、批准前知道用哪個模型。✅ 主幹已滿足，「為什麼貴」的說明仍少</p></div>
 <div class="box"><h4>5. 日常順手與不打擾 ${lvl("中")}</h4><p>找得到、刪得掉、畫面留給對話；島嶼與浮窗不擋路。◐ 部分滿足</p></div>
</div>
${src("feedback.md「二、使用者最在意的前 5 件事」。第 1–4 名的級別取自對應主題；第 5 名原文未分級，本頁依主題 6 標為中")}

<h3>未被滿足或反覆提起的需求（${unmet.length} 項）</h3>
${tbl(["級別","編號","需求","目前狀態"],unmet.map(r=>[lvl(r[0]),r[1],esc(r[2]),esc(r[3])]))}
${src("feedback.md「三、未被滿足或反覆提起的需求」（高 4、中 9、低 4）。符號：✅ 已滿足、◐ 部分滿足、○ 未滿足、？未確認")}
</section>

<section id="optimize">
<h2><span class="no">5</span>優化建議</h2>
<p class="lead">分工 C 從程式與規格提出 9 項優化（O1–O9）。左上角是「影響大、成本低」的先做區。</p>
${matrix()}
<div class="legend"><b style="color:var(--ink)">優化優先級（藍色；和 bug 嚴重度是不同的尺）：</b>${SEV.map(p=>`<span><i class="sw pr-${p.toLowerCase()}" style="border-radius:50%"></i>${p}</span>`).join("")}</div>
${src("roadmap.md「二、總覽優先級矩陣」；沒有成本「高」的項目")}

<h3>依優先級排序</h3>
${tbl(["優先級","編號","項目","白話說明","影響／成本"],opts.map(o=>[`<span class="pri"><i class="pr-${o.p.toLowerCase()}"></i>${o.p}</span>`,o.id,`<b>${esc(o.t)}</b>`,esc(o.plain),`<span style="white-space:nowrap">影響 ${o.i}／成本 ${o.c}</span>`]))}
${src("roadmap.md「詳細項目分析」O1–O9；白話說明為本頁改寫")}

<h3>跨來源綜合：建議先做的 6 件事</h3>
<p style="font-size:14px;margin:0 0 6px">把 bug 調查、優化建議和使用者回饋放在一起看，三份來源都指到的排在前面。</p>
${tbl(["級別","建議","依據"],synth.map((s,i)=>[lvl(s[0]),`<b>${i+1}.</b> ${esc(s[1])}`,`<span class="src">${esc(s[2])}</span>`]))}
${src("本表排序為分工 D 的綜合判斷，不是任何單一來源的原文")}
<div class="callout"><b>來源之間的缺口</b><ul style="margin:6px 0 0;padding-left:20px">${gaps.map(g=>`<li>${esc(g)}</li>`).join("")}</ul></div>

<h3>原始規格完成度</h3>
${tbl(["階段","內容","狀態","缺口"],specs.map(r=>r.map(esc)))}
${src("roadmap.md「一、規格與現況功能對照表」")}
</section>

<section id="future">
<h2><span class="no">6</span>未來方向</h2>
<p class="lead">分工 C 提出 5 個演進方向。每一項都有前置條件，大多要先完成上面的優化。</p>
${dirs.map(d=>`<div class="dir"><h4>${esc(d[0])}</h4><dl><dt>要解決</dt><dd>${esc(d[1])}</dd><dt>前置條件</dt><dd>${esc(d[2])}</dd><dt>主要風險</dt><dd>${esc(d[3])}</dd></dl></div>`).join("")}
${src("roadmap.md「三、未來演進方向」，文字為本頁改寫")}
<h3>分工 C 建議的下一步</h3>
<ol class="takeaways">
 <li>先處理效能熱點（O1），並收掉同一對話累積多張完成卡（O4 前半）。</li>
 <li>補可靠性缺口：ACP 島「本串一般命令都允許」、雙軌卡住偵測、更新已驗證的 CLI 樣本（O8）。</li>
 <li>拆分兩個最大的程式檔、儲存層減少同步讀寫（O2、O3），再往上疊圓桌等大功能。</li>
 <li>重啟「圓桌＋丟棄式工作區」最小閉環（O6、29a）。</li>
 <li>縮小 macOS 預覽版的差距（O5），等有實機再決定要不要簽章。</li>
</ol>
${src("roadmap.md「四、建議下一步」。C 把效能排第一；本頁綜合清單把可靠性排在效能前，原因見「來源差異」")}
</section>

<section id="usage">
<h2><span class="no">7</span>本次 CoopLand 使用測試</h2>
<p class="lead">這份調查本身就是在碼嶼裡派工完成的：5 個分工、4 種代理。下面彙整 A、B、C、E 四份報告文末的觀察，加上本頁（分工 D）自己的觀察。</p>
<h3>誰做了什麼</h3>
${tbl(["分工","主題","執行的代理","產出"],workers.map(r=>r.map(esc)))}
${src("派工說明中的「前項分工的結果」")}
<h3>發現的問題（${usage.length} 項）</h3>
<div class="legend">${["高","中","低"].map(l=>`<span>${lvl(l)} ${({"高":"擋住工作，或讓結論無法驗證","中":"多花時間、容易出錯，但能繞過","低":"小摩擦"})[l]}</span>`).join("")}</div>
${tbl(["級別","#","問題","誰遇到","影響","出處"],usage.map((u,i)=>[lvl(u[0]),"U"+(i+1),`<b>${esc(u[1])}</b>`,esc(u[2]),esc(u[3]),`<span class="src">${esc(u[4])}</span>`]))}
${src("級別由本頁（分工 D）依影響判定；各分工原文多未分級")}
<h3>做得好的地方</h3>
${tbl(["觀察","出處"],positives.map(p=>[esc(p[0]),`<span class="src">${esc(p[1])}</span>`]))}
<h3>分工 D 這一步的觀察</h3>
<ul class="takeaways">
 <li>派工外框（任務說明、「只修改這些路徑」）是簡體字，任務本文是繁體；和分工 A 回報的情況相同（U3）。</li>
 <li>收到的前項結果是各分工的「最後回覆」，A 的回覆在中途被截斷，要彙整只能回頭讀檔（U6）。</li>
 <li>五份來源格式不一：只有 A、B 附 JSON；三份來源的重要級別用了三套標尺，要先對齊才能比較（U7）。</li>
 <li>專案規則檔寫「執行者是 GPT」，本步實際由 Claude Code 執行；寫入範圍寫的是主線資料夾，實際在 worktree（U4）。</li>
 <li>產生頁面的程式太長，無法直接交給 shell 執行，改存成暫存檔（.cache/survey-d/）再跑（U11）。在 docs/survey 執行命令後，主要工作目錄被改到 docs/survey（U13）；期間多次收到「使用者很久沒看到回應」的提示（U8）。</li>
 <li>本步有 shell 可用，所以另外核對了三件事：bugs.json 的統計和 121 筆明細一致；git 提交總數是 74；6 個發佈標籤的日期和 metrics.json 一致。其他數字照來源檔案，沒有另外驗證。</li>
 <li>沒有出現權限或批准提示；沒有啟動 Electron、沒有呼叫模型、沒有提交 git。</li>
</ul>
<div class="callout info"><b>對產品的意義：</b>碼嶼適合「檔案範圍明確」的閱讀與寫作分工，四種代理可以平行完成、互不覆蓋。但對「需要來回查證」的研究型任務，還缺一套唯讀、可自動批准的命令集或檔案索引；分工之間也缺共用的格式與交接摘要。<span class="src">來源：feedback.md 文末「對產品的意義」；roadmap.md 文末 #5；本頁彙整</span></div>
</section>

<section id="conflicts">
<h2><span class="no">8</span>來源之間的差異與矛盾</h2>
<p class="lead">以下是來源檔案說法不一致的地方。本頁沒有自己編數字，只說明採用哪一種說法、為什麼。</p>
${tbl(["議題","說法一","說法二","本頁的處理"],conflicts.map(r=>r.map((c,i)=>i===0?`<b>${esc(c)}</b>`:esc(c))))}
</section>

<section id="sources">
<h2><span class="no">9</span>資料來源與方法</h2>
${tbl(["檔案","分工","內容","本頁用在"],[
 ["bugs.md、bugs.json","A","121 個 bug、統計、12 組反覆問題、5 大風險","摘要、時間線、Bug 概況"],
 ["metrics.md、metrics.json","B","版本、提交、程式規模、派工修正輪數、試用用量","摘要、時間線"],
 ["roadmap.md","C","規格對照、O1–O9 優化、5 個未來方向","優化建議、未來方向"],
 ["feedback.md","E","26 份批註的 8 個主題、前 5 件事、17 項未滿足需求","使用者回饋"],
 ["各檔文末「本次使用測試觀察」","A、B、C、E","執行時的摩擦與工具邊界","使用測試專章"],
].map(r=>r.map(esc)))}
<ul class="takeaways" style="font-size:14px">
 <li>圖表數字直接從 bugs.json 與 metrics.json 讀出；Markdown 來源的內容由人工摘錄、改寫成白話。</li>
 <li>「最重要的下一步」「跨來源綜合清單」「使用測試的級別」是本頁的綜合判斷，旁邊都有註明。</li>
 <li>bug 嚴重度由分工 A 依實際後果重新判定，可能和原始文件不同（bugs.md「做的決定」）。</li>
 <li>本頁不含個人資訊；bug 的證據路徑請看 bugs.md 的清單。</li>
</ul>
</section>
<footer>碼嶼 CoopLand 迭代調查匯報・資料快照 2026-12-14・單一 HTML 檔，離線即可開啟</footer>
</main>
<div id="tip" role="tooltip"></div>
<script>
(function(){
 var root=document.documentElement, btn=document.getElementById("themeBtn");
 btn.addEventListener("click",function(){
  var cur=root.getAttribute("data-theme");
  var dark=cur?cur==="dark":window.matchMedia("(prefers-color-scheme: dark)").matches;
  root.setAttribute("data-theme",dark?"light":"dark");
 });
 var tip=document.getElementById("tip");
 function show(t,x,y){tip.textContent=t.split("｜").join("\\n");tip.style.opacity=1;var w=tip.offsetWidth,h=tip.offsetHeight;var nx=x+14,ny=y+14;if(nx+w>innerWidth-8)nx=x-w-14;if(ny+h>innerHeight-8)ny=y-h-14;tip.style.transform="translate("+Math.max(4,nx)+"px,"+Math.max(4,ny)+"px)";}
 function hide(){tip.style.opacity=0;}
 function host(e){return e.target&&e.target.closest?e.target.closest("[data-tip]"):null;}
 document.addEventListener("mousemove",function(e){var el=host(e);if(el)show(el.getAttribute("data-tip"),e.clientX,e.clientY);else hide();});
 document.addEventListener("focusin",function(e){var el=host(e);if(el){var r=el.getBoundingClientRect();show(el.getAttribute("data-tip"),r.left+r.width/2,r.bottom);}});
 document.addEventListener("focusout",hide);
 window.addEventListener("scroll",hide,{passive:true});
})();
</script>
</body>
</html>
`;
fs.writeFileSync(S("index.html"),html);
console.log("written",html.length);

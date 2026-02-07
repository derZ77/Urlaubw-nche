/* Urlaubsplaner (lokal/offline) — MVP
   - Seed aus data/seed.json (aus Ihrer Excel extrahiert)
   - Speicherung in IndexedDB (kein Server)
   - KW-Logik wie Excel: KW = Samstag bis Freitag
*/

const DB_NAME = "urlaubsplaner_db";
const DB_STORE = "kv";
const DB_KEY = "state_v2";
const DB_KEY_OLD = "state_v1";
const SEED_URL = "data/seed.json";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function pad2(n){ return String(n).padStart(2,"0"); }
function isoDate(d){ return `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`; }
function parseIntOrNull(v){
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

/** Excel WEEKDAY default: Sunday=1..Saturday=7 */
function excelWeekday(date){
  const js = date.getDay(); // Sunday=0..Saturday=6
  return js === 0 ? 1 : js + 1;
}

/** KW->(Sa..Fr) wie Excel-Formel:
 *  start: DATE(y,1,1)+(kw-1)*7-3-WEEKDAY(DATE(y,1,1)-3)
 *  end  : DATE(y,1,1)+(kw-1)*7+3-WEEKDAY(DATE(y,1,1)-3)
 */
function weekRangeSaFr(year, kw){
  const d0 = new Date(year, 0, 1);
  const d0m3 = new Date(year, 0, 1 - 3);
  const wd = excelWeekday(d0m3); // 1..7
  const start = new Date(d0);
  start.setDate(d0.getDate() + (kw-1)*7 - 3 - wd);
  const end = new Date(d0);
  end.setDate(d0.getDate() + (kw-1)*7 + 3 - wd);
  start.setHours(12,0,0,0);
  end.setHours(12,0,0,0);
  return { start, end };
}

// KW lookup (Sa–Fr) für Header/Übersicht
const _kwCache = new Map();
function getKwRanges(year){
  if (_kwCache.has(year)) return _kwCache.get(year);
  const arr = [];
  for (let kw=1; kw<=54; kw++){
    const r = weekRangeSaFr(year, kw);
    arr.push({ kw, start: r.start, end: r.end });
  }
  _kwCache.set(year, arr);
  return arr;
}

function kwForDateSaFr(kwRanges, date){
  for (const r of kwRanges){
    if (date >= r.start && date <= r.end) return r.kw;
  }
  return null;
}

function daterangeToDays(start, end){
  const days = [];
  const cur = new Date(start);
  cur.setHours(12,0,0,0);
  while (cur <= end){
    days.push(new Date(cur));
    cur.setDate(cur.getDate()+1);
  }
  return days;
}

function isWeekend(d){
  const day = d.getDay(); // 0 Sun .. 6 Sat
  return day === 0 || day === 6;
}

function countDaysInYear(ranges, year, mode){
  // mode: workdays (Mo-Fr) or alldays
  const set = new Set();
  for (const r of ranges){
    if (!r || r.fromKW==null || r.toKW==null) continue;
    const a = weekRangeSaFr(year, r.fromKW);
    const b = weekRangeSaFr(year, r.toKW);
    const start = a.start < b.start ? a.start : b.start;
    const end = a.end > b.end ? a.end : b.end;

    // constrain to the year window (still show across year borders, but count inside year)
    const yStart = new Date(year,0,1); yStart.setHours(12,0,0,0);
    const yEnd = new Date(year,11,31); yEnd.setHours(12,0,0,0);
    const s = start < yStart ? yStart : start;
    const e = end > yEnd ? yEnd : end;

    for (const d of daterangeToDays(s,e)){
      if (mode === "workdays" && isWeekend(d)) continue;
      set.add(isoDate(d));
    }
  }
  return set.size;
}

function buildMonthDays(year, monthIdx){
  const first = new Date(year, monthIdx, 1);
  const last = new Date(year, monthIdx+1, 0);
  first.setHours(12,0,0,0); last.setHours(12,0,0,0);
  return daterangeToDays(first,last);
}
function buildYearDays(year){
  const first = new Date(year,0,1); first.setHours(12,0,0,0);
  const last = new Date(year,11,31); last.setHours(12,0,0,0);
  return daterangeToDays(first,last);
}

/* ---------------- IndexedDB wrapper ---------------- */
function openDB(){
  return new Promise((resolve, reject)=>{
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = ()=>{
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)){
        db.createObjectStore(DB_STORE);
      }
    };
    req.onsuccess = ()=> resolve(req.result);
    req.onerror = ()=> reject(req.error);
  });
}
async function dbGet(key){
  const db = await openDB();
  return new Promise((resolve, reject)=>{
    const tx = db.transaction(DB_STORE, "readonly");
    const st = tx.objectStore(DB_STORE);
    const req = st.get(key);
    req.onsuccess = ()=> resolve(req.result ?? null);
    req.onerror = ()=> reject(req.error);
  });
}
async function dbSet(key, value){
  const db = await openDB();
  return new Promise((resolve, reject)=>{
    const tx = db.transaction(DB_STORE, "readwrite");
    const st = tx.objectStore(DB_STORE);
    const req = st.put(value, key);
    req.onsuccess = ()=> resolve(true);
    req.onerror = ()=> reject(req.error);
  });
}
async function dbDel(key){
  const db = await openDB();
  return new Promise((resolve, reject)=>{
    const tx = db.transaction(DB_STORE, "readwrite");
    const st = tx.objectStore(DB_STORE);
    const req = st.delete(key);
    req.onsuccess = ()=> resolve(true);
    req.onerror = ()=> reject(req.error);
  });
}

/* ---------------- State ---------------- */
let state = null;
let currentView = "plan";
let selectedEmpId = null;

// Hinweis: Ab v3 werden Genehmigungen auf Wochenebene (KW) abgebildet.
// Pro Zeitraum können einzelne Kalenderwochen genehmigt werden.

function weeksBetween(kw1, kw2){
  if (kw1 == null || kw2 == null) return [];
  const a = Math.min(kw1, kw2);
  const b = Math.max(kw1, kw2);
  const arr = [];
  for (let kw = a; kw <= b; kw++) arr.push(kw);
  return arr;
}

function normalizeApprovedWeeks(w){
  const raw = w?.approvedWeeks;
  const arr = Array.isArray(raw) ? raw.map(x=>parseIntOrNull(x)).filter(n=>n!=null) : [];
  // unique + sort
  return Array.from(new Set(arr)).sort((x,y)=>x-y);
}

function wishRowStatus(w){
  // Gesamtdarstellung (für Tabelle): offen / genehmigt / abgelehnt
  const locked = !!w.locked;
  const app = normalizeApprovedWeeks(w);
  if (!locked) return "open";
  return app.length ? "approved" : "rejected";
}

function weekStatusForWish(w, kw){
  if (!w || w.fromKW == null || w.toKW == null) return null;
  const min = Math.min(w.fromKW, w.toKW);
  const max = Math.max(w.fromKW, w.toKW);
  if (kw < min || kw > max) return null;
  const app = new Set(normalizeApprovedWeeks(w));
  if (app.has(kw)) return "approved";
  if (w.locked) return "rejected";
  return "open";
}

async function loadSeed(){
  const res = await fetch(SEED_URL, { cache: "no-store" });
  if (!res.ok) throw new Error("Seed konnte nicht geladen werden.");
  return await res.json();
}

function normalizeState(obj){
  const out = obj && typeof obj === "object" ? structuredClone(obj) : {};
  out.version = Number(out.version) || 1;
  out.year = Number(out.year) || (new Date()).getFullYear();
  out.maxOffPerDay = out.maxOffPerDay ?? null;
  out.countMode = out.countMode ?? "workdays";
  out.planCountScope = out.planCountScope ?? "open+approved";

  out.employees = (out.employees ?? []).map((e)=>{
    const emp = {
      id: e.id ?? crypto.randomUUID(),
      name: (e.name ?? "").trim(),
      social: e.social ?? "",
      entitlement: Number.isFinite(Number(e.entitlement)) ? Number(e.entitlement) : 30,
      fulfilled: e.fulfilled ?? "",
      comp: e.comp ?? "",
    };

    const raw = Array.isArray(e.wishes) ? e.wishes : (Array.isArray(e.periods) ? e.periods : []);
    const wishes = raw.map((w)=>{
      const kind = (w.kind ?? w.type ?? "urlaub");
      const fromKW = parseIntOrNull(w.fromKW);
      const toKW = parseIntOrNull(w.toKW);

      // Migration v2 -> v3:
      // - Früher: status="approved" bedeutete: kompletter Zeitraum genehmigt.
      // - Neu: einzelne Wochen können genehmigt werden (approvedWeeks).
      const prevStatus = (w.status ?? (w.approved ? "approved" : "open"));
      let locked = !!w.locked;
      let approvedWeeks = normalizeApprovedWeeks(w);

      if (!approvedWeeks.length && (prevStatus === "approved") && fromKW != null && toKW != null){
        approvedWeeks = weeksBetween(fromKW, toKW);
        locked = true;
      }
      if (prevStatus === "rejected"){
        locked = true;
        // keine genehmigten Wochen => vollständig abgelehnt
      }
      if (prevStatus === "open" && w.locked == null){
        locked = false;
      }

      return {
        id: w.id ?? crypto.randomUUID(),
        slot: w.slot ?? 1,
        kind,
        fromKW,
        toKW,
        locked,
        approvedWeeks,
      };
    }).filter(w=> (w.kind === "urlaub" || w.kind === "ausgleich"));

    // cap: 7 pro Kategorie (wie Excel)
    const vac = wishes.filter(w=>w.kind==="urlaub").slice(0,7);
    const comp = wishes.filter(w=>w.kind==="ausgleich").slice(0,7);
    const merged = [...vac, ...comp].map((w,i)=>({ ...w, slot: i+1 }));
    emp.wishes = merged;
    return emp;
  });

  out.version = 3;
  return out;
}


function createEmptyState(year){
  const y = Number(year) || (new Date()).getFullYear();
  return {
    version: 3,
    year: y,
    maxOffPerDay: null,
    countMode: "workdays",
    planCountScope: "open+approved",
    employees: []
  };
}

async function loadState(){
  // v3.3: Standard = leer starten (keine automatisch angelegten Mitarbeiter)
  const saved = await dbGet(DB_KEY);
  if (saved){
    const norm = normalizeState(saved);
    await dbSet(DB_KEY, norm);
    return norm;
  }

  // Falls ältere Daten existieren: Mitarbeiterliste leeren und als neue Version speichern.
  const old = await dbGet(DB_KEY_OLD);
  if (old){
    const norm = normalizeState(old);
    norm.employees = [];
    await dbSet(DB_KEY, norm);
    return norm;
  }

  const empty = createEmptyState((new Date()).getFullYear());
  await dbSet(DB_KEY, empty);
  return empty;
}

let saveTimer = null;
function scheduleSave(){
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(()=> dbSet(DB_KEY, state), 150);
}

/* ---------------- UI wiring ---------------- */
function initTopbar(){
  // Year select: allow +- 3 years around current
  const ys = $("#yearSelect");
  ys.innerHTML = "";
  const base = state.year ?? (new Date()).getFullYear();
  for (let y = base-2; y <= base+2; y++){
    const opt = document.createElement("option");
    opt.value = String(y);
    opt.textContent = String(y);
    if (y === state.year) opt.selected = true;
    ys.appendChild(opt);
  }
  ys.addEventListener("change", ()=>{
    state.year = Number(ys.value);
    scheduleSave();
    renderAll();
  });

  $("#btnExport").addEventListener("click", exportJSON);
  $("#fileImport").addEventListener("change", importJSON);

  $("#btnClearEmployees").addEventListener("click", async ()=>{
    if (!confirm("Wirklich alle Mitarbeiter löschen? (Eingetragene Zeiträume gehen dabei verloren)")) return;
    state.employees = [];
    selectedEmpId = null;
    await dbSet(DB_KEY, state);
    renderAll();
  });
  $("#btnReset").addEventListener("click", async ()=>{
    if (!confirm("Lokale Daten komplett löschen und leer starten?")) return;
    await dbDel(DB_KEY);
    await dbDel(DB_KEY_OLD);
    state = createEmptyState(state?.year ?? (new Date()).getFullYear());
    await dbSet(DB_KEY, state);
    selectedEmpId = null;
    renderAll();
  });
}

function initTabs(){
  $$(".tab").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      const v = btn.dataset.view;
      setView(v);
    });
  });
}

function setView(view){
  currentView = view;
  $$(".tab").forEach(t=> t.classList.toggle("is-active", t.dataset.view === view));
  $$(".view").forEach(v=> v.classList.toggle("is-hidden", v.dataset.view !== view));
  // render view specific
  if (view === "plan") renderPlan();
  if (view === "wuensche") renderWishes();
  if (view === "stamm") renderMaster();
}

/* ---------------- Export / Import ---------------- */
function downloadBlob(filename, blob){
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportJSON(){
  const payload = JSON.stringify(state, null, 2);
  const blob = new Blob([payload], { type: "application/json" });
  downloadBlob(`urlaubsplaner_${state.year}_backup.json`, blob);
}

async function importJSON(ev){
  const file = ev.target.files?.[0];
  ev.target.value = "";
  if (!file) return;
  const txt = await file.text();
  let obj;
  try { obj = JSON.parse(txt); }
  catch { alert("Import fehlgeschlagen: Datei ist kein gültiges JSON."); return; }

  // minimal validation
  if (!obj || !Array.isArray(obj.employees)) {
    alert("Import fehlgeschlagen: Format passt nicht.");
    return;
  }
  state = obj;
  state.year = Number(state.year) || (new Date()).getFullYear();
  state.countMode = state.countMode || "workdays";
  await dbSet(DB_KEY, state);
  selectedEmpId = null;
  renderAll();
}

/* ---------------- Plan ---------------- */
function initPlanControls(){
  const ms = $("#monthSelect");
  ms.innerHTML = "";
  const monthNames = ["Jan","Feb","Mär","Apr","Mai","Jun","Jul","Aug","Sep","Okt","Nov","Dez"];
  for (let i=0;i<12;i++){
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = monthNames[i];
    ms.appendChild(opt);
  }
  ms.value = String((new Date(state.year,0,1)).getMonth());

  $("#planSearch").addEventListener("input", renderPlan);
  $("#planScope").addEventListener("change", renderPlan);
  $("#monthSelect").addEventListener("change", renderPlan);

  const maxOff = $("#maxOff");
  maxOff.value = state.maxOffPerDay ?? "";
  maxOff.addEventListener("input", ()=>{
    const v = String(maxOff.value).trim();
    state.maxOffPerDay = v ? Number(v) : null;
    scheduleSave();
    renderPlan();
  });

  const cm = $("#countMode");
  cm.value = state.countMode || "workdays";
  cm.addEventListener("change", ()=>{
    state.countMode = cm.value;
    scheduleSave();
    renderPlan();
  });

  const pcs = $("#planCountScope");
  pcs.value = state.planCountScope || "open+approved";
  pcs.addEventListener("change", ()=>{
    state.planCountScope = pcs.value;
    scheduleSave();
    renderPlan();
  });
}

function filterEmployeesByName(q){
  const s = (q||"").trim().toLowerCase();
  if (!s) return state.employees;
  return state.employees.filter(e=> e.name.toLowerCase().includes(s));
}

function addWeekToSet(year, kw, set){
  const r = weekRangeSaFr(year, kw);
  const yStart = new Date(year,0,1); yStart.setHours(12,0,0,0);
  const yEnd = new Date(year,11,31); yEnd.setHours(12,0,0,0);
  const s = r.start < yStart ? yStart : r.start;
  const e = r.end > yEnd ? yEnd : r.end;
  for (const d of daterangeToDays(s,e)) set.add(isoDate(d));
}

function countSetByMode(dateSet, mode){
  if (!dateSet) return 0;
  if (mode === "alldays") return dateSet.size;
  let c = 0;
  for (const iso of dateSet){
    const [y,m,dd] = iso.split("-").map(Number);
    const dt = new Date(y, m-1, dd);
    if (!isWeekend(dt)) c++;
  }
  return c;
}

function unionCountByMode(sets, mode){
  const u = new Set();
  for (const s of (sets||[])) for (const iso of (s||[])) u.add(iso);
  return countSetByMode(u, mode);
}

function buildAbsenceSetsForEmp(emp, year){
  const approved = new Set();
  const approvedVac = new Set();
  const approvedComp = new Set();
  const openVac = new Set();
  const openComp = new Set();

  for (const w of emp.wishes ?? []){
    if (!w || w.fromKW==null || w.toKW==null) continue;
    const weeks = weeksBetween(w.fromKW, w.toKW);
    if (weeks.length === 0) continue;
    const approvedWeeks = new Set(normalizeApprovedWeeks(w));
    const isComp = (w.kind ?? "urlaub") === "ausgleich";

    for (const kw of weeks){
      const st = approvedWeeks.has(kw) ? "approved" : (w.locked ? "rejected" : "open");
      if (st === "rejected") continue;
      if (st === "approved"){
        addWeekToSet(year, kw, approved);
        addWeekToSet(year, kw, isComp ? approvedComp : approvedVac);
      } else {
        addWeekToSet(year, kw, isComp ? openComp : openVac);
      }
    }
  }
  return { approved, approvedVac, approvedComp, openVac, openComp };
}

function renderPlan(){
  const year = state.year;
  const scope = $("#planScope").value;
  const monthIdx = Number($("#monthSelect").value);
  $("#monthSelect").disabled = (scope !== "month");

  const days = scope === "year" ? buildYearDays(year) : buildMonthDays(year, monthIdx);

  const q = $("#planSearch").value;
  const emps = filterEmployeesByName(q);

  const maxOff = state.maxOffPerDay;

  // precompute day iso array
  const dayIso = days.map(isoDate);
  const dayIsWE = days.map(isWeekend);

  // sum counts per day
  const includeOpen = (state.planCountScope ?? "open+approved") !== "approved";
  const counts = new Array(days.length).fill(0);
  const empSets = new Map();

  for (const emp of emps){
    const sets = buildAbsenceSetsForEmp(emp, year);
    empSets.set(emp.id, sets);
    for (let i=0;i<dayIso.length;i++){
      const iso = dayIso[i];
      const isOff = includeOpen
        ? (sets.approved.has(iso) || sets.openVac.has(iso) || sets.openComp.has(iso))
        : sets.approved.has(iso);
      if (isOff) counts[i] += 1;
    }
  }

  const wrap = $("#planGrid");
  wrap.innerHTML = "";

  const grid = document.createElement("div");
  grid.className = "grid";
  wrap.appendChild(grid);

  // Header row
  const hdr = document.createElement("div");
  hdr.className = "grid__hdr";
  hdr.innerHTML = `
    <div class="grid__cell stickycol">
      <div class="empname"><b>Mitarbeiter</b><small>${emps.length} angezeigt</small></div>
    </div>
    <div class="grid__cell stickycol2">
      <div class="metrics"><b>Rest</b><span class="mini">Anspr./Genehm.</span></div>
    </div>
    <div class="grid__cell">
      <div class="daygridwrap">
        <div class="weekgrid"></div>
        <div class="dategrid"></div>
      </div>
    </div>
  `;
  const weekGrid = hdr.querySelector(".weekgrid");
  const dateGrid = hdr.querySelector(".dategrid");
  const cols = `repeat(${days.length}, 18px)`;
  weekGrid.style.gridTemplateColumns = cols;
  dateGrid.style.gridTemplateColumns = cols;

  const kwRanges = getKwRanges(year);
  const weekday = ["So","Mo","Di","Mi","Do","Fr","Sa"];
  for (let i=0;i<days.length;i++){
    const d = days[i];
    const iso = dayIso[i];
    const kw = kwForDateSaFr(kwRanges, d);
    const isStart = (d.getDay() === 6) || i === 0;
    const wcell = document.createElement("div");
    wcell.className = "weekhdr" + (isStart ? " is-start" : "");
    if (isStart) wcell.textContent = `KW ${String(kw).padStart(2,"0")}`;
    // Tooltip: KW + Range
    if (kw){
      const r = kwRanges.find(x=>x.kw===kw);
      const fmt = (dt)=>dt.toLocaleDateString("de-DE",{day:"2-digit",month:"2-digit"});
      wcell.title = `KW ${kw}: Sa ${fmt(r.start)} – Fr ${fmt(r.end)}`;
    }
    weekGrid.appendChild(wcell);

    const el = document.createElement("div");
    el.className = "dayhdr" + (dayIsWE[i] ? " is-weekend": "");
    el.title = `${weekday[d.getDay()]} ${d.toLocaleDateString("de-DE")}`;
    el.innerHTML = `<b>${d.getDate()}</b><span>${pad2(d.getMonth()+1)}<br>${weekday[d.getDay()]}</span>`;
    dateGrid.appendChild(el);
  }
  grid.appendChild(hdr);

  // Sum row
  const sum = document.createElement("div");
  sum.className = "grid__row sumrow";
  sum.innerHTML = `
    <div class="grid__cell stickycol">
      <div class="empname"><b>Summe</b><small class="muted">gleichzeitig abwesend</small></div>
    </div>
    <div class="grid__cell stickycol2">
      <div class="metrics"><b>${maxOff ? ("Max. " + maxOff) : "—"}</b><span class="mini">Grenzwert</span></div>
    </div>
    <div class="grid__cell"><div class="daygrid"></div></div>
  `;
  const sumGrid = sum.querySelector(".daygrid");
  sumGrid.style.gridTemplateColumns = cols;
  for (let i=0;i<counts.length;i++){
    const c = counts[i];
    const el = document.createElement("div");
    el.className = "sumcell" + (dayIsWE[i] ? " is-weekend": "") + (maxOff && c > maxOff ? " is-warn": "");
    el.textContent = c ? String(c) : "";
    sumGrid.appendChild(el);
  }
  grid.appendChild(sum);

  // Employee rows
  const frag = document.createDocumentFragment();
  for (const emp of emps){
    const sets = empSets.get(emp.id) || { approved: new Set(), approvedVac: new Set(), approvedComp: new Set(), openVac: new Set(), openComp: new Set() };
    const vacApprovedDays = countSetByMode(sets.approvedVac, state.countMode);
    const compApprovedDays = countSetByMode(sets.approvedComp, state.countMode);
    const openDays = includeOpen ? unionCountByMode([sets.openVac, sets.openComp], state.countMode) : 0;
    const ent = Number(emp.entitlement || 0);
    const rest = Math.max(ent - vacApprovedDays, 0);

    const row = document.createElement("div");
    row.className = "grid__row";
    row.dataset.empId = emp.id;

    const left = document.createElement("div");
    left.className = "grid__cell stickycol";
    left.innerHTML = `
      <div class="empname">
        <b>${escapeHtml(emp.name)}</b>
        <small>${emp.social ? "Sozial: " + escapeHtml(emp.social) : ""}</small>
      </div>
    `;
    left.addEventListener("click", ()=>{
      selectedEmpId = emp.id;
      setView("wuensche");
      // ensure selection
      renderWishes();
    });

    const mid = document.createElement("div");
    mid.className = "grid__cell stickycol2";
    const extra = [];
    if (compApprovedDays) extra.push(`A: ${compApprovedDays}`);
    if (openDays) extra.push(`offen: ${openDays}`);
    mid.innerHTML = `
      <div class="metrics">
        <b>${rest}</b>
        <span class="mini">${ent} / ${vacApprovedDays}</span>
        <span class="mini muted">${extra.join(" · ")}</span>
      </div>
    `;

    const right = document.createElement("div");
    right.className = "grid__cell";
    const daygrid = document.createElement("div");
    daygrid.className = "daygrid";
    daygrid.style.gridTemplateColumns = cols;
    // sets bereits oben ermittelt

    for (let i=0;i<dayIso.length;i++){
      const el = document.createElement("div");
      const iso = dayIso[i];
      const isApproved = sets.approved.has(iso);
      const isComp = !isApproved && includeOpen && sets.openComp.has(iso);
      const isVac = !isApproved && includeOpen && sets.openVac.has(iso);
      const isWE = dayIsWE[i];
      el.className = "day" + (isWE ? " is-weekend": "") + (isVac ? " is-vac": "") + (isComp ? " is-comp": "") + (isApproved ? " is-approved": "");
      const thisOff = includeOpen ? (isApproved || isVac || isComp) : isApproved;
      if (maxOff && counts[i] > maxOff && thisOff) el.className += " is-warn";
      daygrid.appendChild(el);
    }
    right.appendChild(daygrid);

    row.appendChild(left);
    row.appendChild(mid);
    row.appendChild(right);
    frag.appendChild(row);
  }
  grid.appendChild(frag);
}

/* ---------------- Wünsche ---------------- */
function initWishControls(){
  $("#wishSearch").addEventListener("input", renderWishList);

  $("#btnAddVacation").addEventListener("click", ()=>{
    const emp = getSelectedEmp();
    if (!emp) return;
    emp.wishes = emp.wishes ?? [];
    const vacCount = emp.wishes.filter(w=> (w.kind ?? "urlaub") === "urlaub").length;
    if (vacCount >= 7) return;
    emp.wishes.push({ id: crypto.randomUUID(), slot: emp.wishes.length+1, kind: "urlaub", fromKW: null, toKW: null, locked: false, approvedWeeks: [] });
    scheduleSave();
    renderWishes();
    renderPlan();
  });

  $("#btnAddCompPeriod").addEventListener("click", ()=>{
    const emp = getSelectedEmp();
    if (!emp) return;
    emp.wishes = emp.wishes ?? [];
    const cCount = emp.wishes.filter(w=> (w.kind ?? "urlaub") === "ausgleich").length;
    if (cCount >= 7) return;
    emp.wishes.push({ id: crypto.randomUUID(), slot: emp.wishes.length+1, kind: "ausgleich", fromKW: null, toKW: null, locked: false, approvedWeeks: [] });
    scheduleSave();
    renderWishes();
    renderPlan();
  });

  $("#btnConfirm").addEventListener("click", ()=>{
    const emp = getSelectedEmp();
    if (!emp) return;
    const filled = (emp.wishes ?? []).filter(w=>w.fromKW!=null && w.toKW!=null);
    if (filled.length === 0){
      alert("Bitte zuerst mindestens einen Zeitraum (von KW / bis KW) erfassen.");
      return;
    }
    const anyApprovedWeeks = filled.some(w=> Array.isArray(w.approvedWeeks) && w.approvedWeeks.length > 0);
    if (!anyApprovedWeeks){
      alert("Bitte zuerst mindestens eine Kalenderwoche innerhalb eines Zeitraums genehmigen (KW-Chips anklicken), dann bestätigen.");
      return;
    }
    if (!confirm("Bestätigung durchführen?\n\n• Genehmigte Wochen werden fixiert (grün).\n• Nicht genehmigte Wochen in befüllten Zeiträumen werden abgelehnt und zählen danach nicht mehr.")) return;

    for (const w of filled){
      w.locked = true;
      w.approvedWeeks = normalizeApprovedWeeks(w).filter(kw=>{
        const min = Math.min(w.fromKW, w.toKW);
        const max = Math.max(w.fromKW, w.toKW);
        return kw >= min && kw <= max;
      });
    }
    scheduleSave();
    renderWishes();
    renderPlan();
  });

  $("#btnReopen").addEventListener("click", ()=>{
    const emp = getSelectedEmp();
    if (!emp) return;
    if (!confirm("Zurücksetzen? Alle Zeiträume dieses Mitarbeiters werden wieder 'Offen' (Wochen können erneut genehmigt werden).")) return;
    for (const w of (emp.wishes ?? [])){
      w.locked = false;
      w.approvedWeeks = normalizeApprovedWeeks(w); // bleibt erhalten, kann aber wieder geändert werden
    }
    scheduleSave();
    renderWishes();
    renderPlan();
  });

  const bindSel = (id, key)=>{
    $(id).addEventListener("change", ()=>{
      const emp = getSelectedEmp();
      if (!emp) return;
      emp[key] = $(id).value;
      scheduleSave();
      renderPlan(); // counts might not change, but OK
      renderWishList(); // badges could change later
    });
  };
  bindSel("#wishSocial","social");
  bindSel("#wishFulfilled","fulfilled");
  bindSel("#wishComp","comp");
}

function renderWishes(){
  renderWishList();
  renderWishEditor();
}

function renderWishList(){
  const wrap = $("#wishList");
  const q = $("#wishSearch").value.trim().toLowerCase();
  const list = !q ? state.employees : state.employees.filter(e=> e.name.toLowerCase().includes(q));

  wrap.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const emp of list){
    const item = document.createElement("div");
    item.className = "list__item" + (emp.id === selectedEmpId ? " is-active": "");
    const all = (emp.wishes ?? []);
    const vac = all.filter(w=> (w.kind ?? "urlaub") === "urlaub");
    const comp = all.filter(w=> (w.kind ?? "urlaub") === "ausgleich");
    const hasAny = (w)=> w.fromKW!=null || w.toKW!=null;
    const hasRange = (w)=> w.fromKW!=null && w.toKW!=null;
    const vacFilled = vac.filter(hasAny).length;
    const compFilled = comp.filter(hasAny).length;
    const filledRanges = all.filter(hasRange);
    const approvedWeeksTotal = filledRanges.reduce((sum,w)=> sum + normalizeApprovedWeeks(w).length, 0);
    const badgeTxt = (vacFilled || compFilled)
      ? `${approvedWeeksTotal ? "✓ " + approvedWeeksTotal + "W · " : ""}U ${vacFilled}/7 · A ${compFilled}/7`
      : "—";
    item.innerHTML = `
      <div>${escapeHtml(emp.name)}</div>
      <div class="badge">${badgeTxt}</div>
    `;
    item.addEventListener("click", ()=>{
      selectedEmpId = emp.id;
      renderWishes();
    });
    frag.appendChild(item);
  }
  wrap.appendChild(frag);
}

function getSelectedEmp(){
  if (!selectedEmpId) return null;
  return state.employees.find(e=> e.id === selectedEmpId) ?? null;
}

function renderWishEditor(){
  const emp = getSelectedEmp();
  const title = $("#wishTitle");
  const editor = $("#wishEditor");
  const btnVac = $("#btnAddVacation");
  const btnComp = $("#btnAddCompPeriod");
  const btnConfirm = $("#btnConfirm");
  const btnReopen = $("#btnReopen");

  const disable = (on)=>{
    btnVac.disabled = on;
    btnComp.disabled = on;
    btnConfirm.disabled = on;
    btnReopen.disabled = on;
    $("#wishSocial").disabled = on;
    $("#wishFulfilled").disabled = on;
    $("#wishComp").disabled = on;
  };

  if (!emp){
    title.textContent = "Bitte links einen Mitarbeiter wählen";
    editor.innerHTML = "";
    disable(true);
    return;
  }

  disable(false);

  // ensure at least one row exists (Urlaub)
  emp.wishes = emp.wishes ?? [];
  if (emp.wishes.length === 0){
    emp.wishes.push({ id: crypto.randomUUID(), slot: 1, kind: "urlaub", fromKW: null, toKW: null, locked: false, approvedWeeks: [] });
    scheduleSave();
  }

  const all = emp.wishes;
  const vac = all.filter(w=> (w.kind ?? "urlaub") === "urlaub").slice(0,7);
  const comp = all.filter(w=> (w.kind ?? "urlaub") === "ausgleich").slice(0,7);
  btnVac.disabled = vac.length >= 7;
  btnComp.disabled = comp.length >= 7;
  btnConfirm.disabled = false;
  btnReopen.disabled = false;

  title.textContent = emp.name;
  $("#wishSocial").value = emp.social ?? "";
  $("#wishFulfilled").value = emp.fulfilled ?? "";
  $("#wishComp").value = emp.comp ?? "";

  const mkSection = (kind, label, rows)=>{
    const box = document.createElement("div");
    const head = document.createElement("div");
    head.className = "subhead";
    head.innerHTML = `<b>${label}</b><span class="muted">${rows.length}/7</span>`;
    box.appendChild(head);

    if (rows.length === 0){
      const empty = document.createElement("div");
      empty.className = "mini muted";
      empty.textContent = "Noch keine Zeiträume.";
      box.appendChild(empty);
      return box;
    }

    const table = document.createElement("table");
    table.innerHTML = `
      <thead>
        <tr>
          <th style="width:70px">Nr.</th>
          <th style="width:150px">von KW</th>
          <th style="width:150px">bis KW</th>
          <th>Wochen genehmigen (KW)</th>
          <th style="width:220px">Berechnet (Sa–Fr)</th>
          <th style="width:120px">Status</th>
          <th style="width:160px"></th>
        </tr>
      </thead>
      <tbody></tbody>
    `;

    const tb = table.querySelector("tbody");
    rows.forEach((w, idx)=>{
      const tr = document.createElement("tr");
      const rowSt = wishRowStatus(w);
      if (rowSt === "rejected") tr.className = "is-rejected";

      const rangeTxt = formatWishRange(state.year, w);
      const stTxt = rowSt === "approved" ? "Genehmigt" : (rowSt === "rejected" ? "Abgelehnt" : "Offen");
      const stCls = rowSt === "approved" ? "pill pill--approved" : (rowSt === "rejected" ? "pill pill--rejected" : "pill pill--open");

      const hasRange = (w.fromKW!=null && w.toKW!=null);
      const weeks = hasRange ? weeksBetween(w.fromKW, w.toKW) : [];
      const kwRanges = getKwRanges(state.year);
      const fmt = (dt)=>dt.toLocaleDateString("de-DE",{day:"2-digit",month:"2-digit"});

      const chips = document.createElement("div");
      chips.className = "weekchips";
      if (!hasRange){
        chips.innerHTML = `<span class="mini muted">—</span>`;
      } else {
        const approvedSet = new Set(normalizeApprovedWeeks(w));
        for (const kw of weeks){
          const st = weekStatusForWish(w, kw);
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "weekchip" +
            (st === "approved" ? " weekchip--approved" : (st === "rejected" ? " weekchip--rejected" : "")) +
            ((w.kind === "ausgleich" && st !== "approved" && st !== "rejected") ? " weekchip--comp" : " weekchip--vac") +
            (w.locked ? " is-locked" : "");
          chip.dataset.action = "toggleWeek";
          chip.dataset.wid = w.id;
          chip.dataset.kw = String(kw);
          chip.textContent = `KW ${String(kw).padStart(2,"0")}`;
          const r = kwRanges.find(x=>x.kw===kw);
          if (r) chip.title = `KW ${kw}: Sa ${fmt(r.start)} – Fr ${fmt(r.end)}\nKlick: Woche genehmigen/entfernen`;
          if (w.locked) chip.disabled = true;
          chips.appendChild(chip);
        }
      }

      tr.innerHTML = `
        <td>${idx+1}</td>
        <td><input class="input" inputmode="numeric" placeholder="z. B. 4" value="${w.fromKW ?? ""}" data-field="fromKW" data-wid="${w.id}"></td>
        <td><input class="input" inputmode="numeric" placeholder="z. B. 5" value="${w.toKW ?? ""}" data-field="toKW" data-wid="${w.id}"></td>
        <td class="weekcell"></td>
        <td><span class="mini">${escapeHtml(rangeTxt)}</span></td>
        <td><span class="${stCls}">${stTxt}</span></td>
        <td>
          <div class="rowactions">
            ${hasRange && !w.locked ? `<button class="iconbtn" title="Alle Wochen genehmigen" data-action="allweeks" data-wid="${w.id}">Alle</button>
            <button class="iconbtn" title="Genehmigungen entfernen" data-action="clearweeks" data-wid="${w.id}">Keine</button>` : (w.locked ? `<span class="pill pill--approved" title="Zeitraum ist bestätigt (fixiert)">🔒 Fix</span>` : ``)}
            <button class="iconbtn" title="Zeile löschen" data-action="del" data-wid="${w.id}">✕</button>
          </div>
        </td>
      `;
      tr.querySelector("td.weekcell").appendChild(chips);
      tb.appendChild(tr);
    });

    table.addEventListener("input", (ev)=>{
      const inp = ev.target;
      if (!(inp instanceof HTMLInputElement)) return;
      const wid = inp.dataset.wid;
      const field = inp.dataset.field;
      if (!wid || !field) return;
      const emp = getSelectedEmp();
      if (!emp) return;
      const w = (emp.wishes ?? []).find(x=>x.id === wid);
      if (!w) return;
      const v = parseIntOrNull(inp.value);
      w[field] = v;
      // Änderungen öffnen den Zeitraum wieder (fixierte Genehmigungen werden verworfen)
      w.locked = false;
      w.approvedWeeks = [];
      scheduleSave();
      renderWishEditor();
      renderPlan();
      renderWishList();
    });

    table.addEventListener("click", (ev)=>{
      const btn = ev.target;
      if (!(btn instanceof HTMLElement)) return;
      const action = btn.dataset.action;
      const wid = btn.dataset.wid;
      if (!action || !wid) return;
      const emp = getSelectedEmp();
      if (!emp) return;
      const w = (emp.wishes ?? []).find(x=>x.id === wid);
      if (action === "del"){
        emp.wishes = (emp.wishes ?? []).filter(x=>x.id !== wid);
        scheduleSave();
        renderWishes();
        renderPlan();
        return;
      }
      if (!w) return;
      if (action === "toggleWeek"){
        if (w.locked) return;
        const kw = parseIntOrNull(btn.dataset.kw);
        if (kw == null) return;
        const weeks = weeksBetween(w.fromKW, w.toKW);
        if (!weeks.includes(kw)) return;
        const set = new Set(normalizeApprovedWeeks(w));
        if (set.has(kw)) set.delete(kw); else set.add(kw);
        w.approvedWeeks = Array.from(set).sort((a,b)=>a-b);
        scheduleSave();
        renderWishEditor();
        renderPlan();
        renderWishList();
        return;
      }
      if (action === "allweeks"){
        if (w.locked) return;
        if (w.fromKW==null || w.toKW==null) return;
        w.approvedWeeks = weeksBetween(w.fromKW, w.toKW);
        scheduleSave();
        renderWishEditor();
        renderPlan();
        renderWishList();
        return;
      }
      if (action === "clearweeks"){
        if (w.locked) return;
        w.approvedWeeks = [];
        scheduleSave();
        renderWishEditor();
        renderPlan();
        renderWishList();
        return;
      }
    });

    box.appendChild(table);
    return box;
  };

  editor.innerHTML = "";
  editor.appendChild(mkSection("urlaub", "Urlaub", vac));
  editor.appendChild(mkSection("ausgleich", "Ausgleich", comp));
}

function formatWishRange(year, w){
  if (!w || w.fromKW==null || w.toKW==null) return "—";
  const a = weekRangeSaFr(year, w.fromKW);
  const b = weekRangeSaFr(year, w.toKW);
  const start = a.start < b.start ? a.start : b.start;
  const end = a.end > b.end ? a.end : b.end;
  const s = start.toLocaleDateString("de-DE");
  const e = end.toLocaleDateString("de-DE");
  return `${s} – ${e}`;
}

/* ---------------- Stammdaten ---------------- */
function initMasterControls(){
  $("#masterSearch").addEventListener("input", renderMaster);
  $("#btnAddEmp").addEventListener("click", ()=>{
    const name = prompt("Name des Mitarbeiters (Format: Nachname, Vorname):");
    if (!name) return;
    const emp = {
      id: crypto.randomUUID(),
      name: name.trim(),
      social: "",
      entitlement: 30,
      fulfilled: "",
      comp: "",
      wishes: []
    };
    state.employees.unshift(emp);
    selectedEmpId = emp.id;
    scheduleSave();
    renderAll();
    setView("wuensche");
  });
}

function renderMaster(){
  const q = $("#masterSearch").value.trim().toLowerCase();
  const list = !q ? state.employees : state.employees.filter(e=> e.name.toLowerCase().includes(q));

  const wrap = $("#masterTable");
  wrap.innerHTML = "";
  const table = document.createElement("table");
  table.innerHTML = `
    <thead>
      <tr>
        <th style="width:340px">Mitarbeiter</th>
        <th style="width:180px">Soziale Belange</th>
        <th style="width:180px">Urlaubsanspruch</th>
        <th>Hinweis</th>
        <th style="width:140px"></th>
      </tr>
    </thead>
    <tbody></tbody>
  `;
  const tb = table.querySelector("tbody");

  list.forEach((emp)=>{
    const tr = document.createElement("tr");
    tr.dataset.empId = emp.id;
    tr.innerHTML = `
      <td><input class="input" value="${escapeAttr(emp.name)}" data-field="name"></td>
      <td>
        <select class="input" data-field="social">
          <option value="">—</option>
          <option value="Ja"${emp.social==="Ja"?" selected":""}>Ja</option>
          <option value="Nein"${emp.social==="Nein"?" selected":""}>Nein</option>
        </select>
      </td>
      <td><input class="input" type="number" min="0" step="1" value="${Number(emp.entitlement||0)}" data-field="entitlement"></td>
      <td><span class="mini">Klick auf Name öffnet Wünsche.</span></td>
      <td>
        <div class="rowactions">
          <button class="iconbtn" data-action="open" title="Wünsche öffnen">↗</button>
          <button class="iconbtn" data-action="del" title="Mitarbeiter löschen">✕</button>
        </div>
      </td>
    `;
    tb.appendChild(tr);
  });

  table.addEventListener("click", (ev)=>{
    const btn = ev.target;
    if (!(btn instanceof HTMLElement)) return;
    const tr = btn.closest("tr");
    if (!tr) return;
    const empId = tr.dataset.empId;
    const emp = state.employees.find(e=> e.id === empId);
    if (!emp) return;

    if (btn.dataset.action === "open"){
      selectedEmpId = empId;
      setView("wuensche");
      renderWishes();
    }
    if (btn.dataset.action === "del"){
      if (!confirm(`Mitarbeiter löschen: ${emp.name}?`)) return;
      state.employees = state.employees.filter(e=> e.id !== empId);
      if (selectedEmpId === empId) selectedEmpId = null;
      scheduleSave();
      renderAll();
    }
  });

  table.addEventListener("input", (ev)=>{
    const el = ev.target;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return;
    const tr = el.closest("tr");
    if (!tr) return;
    const empId = tr.dataset.empId;
    const emp = state.employees.find(e=> e.id === empId);
    if (!emp) return;
    const field = el.dataset.field;
    if (!field) return;

    if (field === "entitlement"){
      emp.entitlement = Number(el.value) || 0;
    } else {
      emp[field] = el.value;
    }
    scheduleSave();
    renderPlan();
  });

  // open wishes by clicking name input
  table.addEventListener("dblclick", (ev)=>{
    const el = ev.target;
    if (!(el instanceof HTMLInputElement)) return;
    const tr = el.closest("tr");
    if (!tr) return;
    selectedEmpId = tr.dataset.empId;
    setView("wuensche");
    renderWishes();
  });

  wrap.appendChild(table);
}

/* ---------------- Helpers ---------------- */
function escapeHtml(s){
  return String(s ?? "")
    .replaceAll("&","&amp;")
    .replaceAll("<","&lt;")
    .replaceAll(">","&gt;")
    .replaceAll('"',"&quot;")
    .replaceAll("'","&#39;");
}
function escapeAttr(s){
  return escapeHtml(s).replaceAll("\n"," ").replaceAll("\r"," ");
}

function renderAll(){
  initTopbar(); // also refresh year list
  // keep controls in sync
  $("#countMode").value = state.countMode || "workdays";
  $("#planCountScope").value = state.planCountScope || "open+approved";
  $("#maxOff").value = state.maxOffPerDay ?? "";
  renderPlan();
  if (currentView === "wuensche") renderWishes();
  if (currentView === "stamm") renderMaster();
}

/* ---------------- Service Worker ---------------- */
async function registerSW(){
  if (!("serviceWorker" in navigator)) return;
  try{
    await navigator.serviceWorker.register("./sw.js");
  }catch(e){
    // still usable without sw
    console.warn("SW Registrierung fehlgeschlagen", e);
  }
}

/* ---------------- Boot ---------------- */
(async function(){
  state = await loadState();
  initTabs();
  initPlanControls();
  initWishControls();
  initMasterControls();
  initTopbar();
  setView("plan");
  renderAll();
  registerSW();
})();

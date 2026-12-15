// ---------- state ----------
let wageRows = [
  {uan:"101181233310", name:"Mr.Arun Kumar Mallik", gross:4516, epf:2258, ncp:0, refund:0},
  {uan:"100604907142", name:"Mr.Bishnu Charan Pradhan", gross:7742, epf:3871, ncp:0, refund:0},
  {uan:"100604933738", name:"Ms.Bijayini Pattnaik", gross:9678, epf:4839, ncp:0, refund:0},
];

let exitRows = [
  {uan:"100604936427", name:"Mr.Surendra Patra", date:"2026-08-14", code:"S"},
];

let pendingUploadFile = null; // held between the "needs_mapping" round trip and the confirmed import

const fmt = n => Math.round(Number(n)||0).toLocaleString('en-IN');

// Wage ceiling revised 15,000 -> 25,000 by S.O. 5109(E), w.e.f. 17.09.2026.
// September 2026 is split: days 1-16 at the old ceiling, 17-30 at the new
// one (EPFO FAQ Q7/Q9). Keep in sync with calc_row() in app.py.
const OLD_CEILING = 15000, NEW_CEILING = 25000, SPLIT_MONTH = '2026-09';
const SPLIT_BEFORE = 16/30, SPLIT_AFTER = 14/30;

const SEP_BASES = {
  cap:   'EPS member throughout',
  noeps: 'EPF only till 16th, joins EPS 17th',
  new:   'Newly covered from 17th',
};

const roundHalfUp = x => Math.floor(x + 0.5 + 1e-9);
const wageMonth = () => document.getElementById('wage-month').value;
// EPF contribution rate (employee and employer): 10% for IBC-plan, jute, beedi,
// brick, coir (non-spinning) and guar gum establishments, else 12%. EPS stays
// 8.33%. Keep in sync with CONTRIB_RATES in app.py.
const CONTRIB_RATES = {'12': 0.12, '10': 0.10};
const contribRate = () => document.getElementById('contri-rate').value;
// Wage ceiling by month, newest first: 5,000 from the start of EPS on
// 16.11.1995, 6,500 from 01.06.2001, 15,000 from 01.09.2014, 25,000 from
// 17.09.2026 (September 2026 is the split month). Keep in sync with CEILINGS
// in app.py.
const CEILINGS = [['2026-10', NEW_CEILING], ['2014-09', OLD_CEILING], ['2001-06', 6500], ['', 5000]];
const EPS_START_MONTH = '1995-11'; // EPS began 16.11.1995: 15 of November's 30 days
const ceilingFor = month => !month ? OLD_CEILING : CEILINGS.find(([start]) => month >= start)[1];
const epsFraction = month => month && month < EPS_START_MONTH ? 0 : month === EPS_START_MONTH ? 15/30 : 1;

function calc(row){
  const w = Number(row.epf)||0;
  const month = wageMonth();
  const epsMember = row.eps !== 'N';
  // Higher EPF (row.higher):
  //   Y = employee and employer both contribute on the actual wage above the
  //       ceiling; EPS/EDLI stay capped, so the excess employer share goes
  //       to the diff.
  //   E = employee only: employee 12% on the actual wage, employer 12%
  //       restricted to the ceiling wage (EPS 8.33% of it, rest as diff).
  //   N = EPF wages capped at the ceiling for both (the default).
  // Higher pension (row.hp = 'Y', EPS members only): joint option for
  // pension on higher wages accepted. EPF on the actual wage for both, EPS
  // wages = actual wage, EPS contribution = 8.33% of it + 1.16% of the part
  // above the ceiling, all from the employer's 12%. EDLI stays capped.
  const hp = hasHigherPension(row);
  const mode = hp ? 'Y' : higherMode(row);
  let cappedW, epsW, edliW, excess = 0;
  if(month === SPLIT_MONTH){
    const old = Math.min(w, OLD_CEILING), neu = Math.min(w, NEW_CEILING);
    const split = old*SPLIT_BEFORE + neu*SPLIT_AFTER;
    // Wage above the ceiling for each part of the month (higher pension)
    const overOld = Math.max(w - OLD_CEILING, 0), overNew = Math.max(w - NEW_CEILING, 0);
    edliW = split;
    if(epsMember && row.sep === 'new'){
      // Covered only from 17th: wages for 17-30 Sep only.
      cappedW = neu*SPLIT_AFTER;
      epsW = edliW = neu*SPLIT_AFTER;
      if(hp){ epsW = w*SPLIT_AFTER; excess = overNew*SPLIT_AFTER; }
    }else{
      cappedW = split;
      if(!epsMember) epsW = 0;
      else if(row.sep === 'noeps'){
        epsW = neu*SPLIT_AFTER;
        if(hp){ epsW = w*SPLIT_AFTER; excess = overNew*SPLIT_AFTER; }
      }else{
        epsW = split;
        if(hp){ epsW = w; excess = overOld*SPLIT_BEFORE + overNew*SPLIT_AFTER; }
      }
    }
  }else{
    const ceiling = ceilingFor(month), ef = epsFraction(month);
    cappedW = Math.min(w, ceiling);
    epsW = epsMember ? Math.min(w, ceiling)*ef : 0;
    edliW = Math.min(w, ceiling);
    if(hp){ epsW = w*ef; excess = Math.max(w - ceiling, 0)*ef; }
  }
  const fullW = (month === SPLIT_MONTH && epsMember && row.sep === 'new') ? w*SPLIT_AFTER : w;
  const epfW = mode === 'N' ? cappedW : fullW;
  const employerW = mode === 'Y' ? fullW : cappedW;
  // VPF is a voluntary employee contribution on top of the 12%. It is
  // remitted with the employee share (ECR "EPF contribution", A/c 1) and
  // does not change the employer's diff.
  const r = CONTRIB_RATES[contribRate()] ?? 0.12;
  const eeContri = roundHalfUp(epfW*r);
  const erContri = roundHalfUp(employerW*r);
  const vpf = vpfIssue(row.vpf) ? 0 : roundHalfUp(Number(row.vpf)||0);
  const epsContri = roundHalfUp(epsW*0.0833 + excess*0.0116);
  // Higher pension's 1.16% part of the EPS contribution (moved out of the
  // employer's diff); shown separately in the challan summary.
  const hp116 = epsContri - roundHalfUp(epsW*0.0833);
  return {
    epfW: roundHalfUp(epfW), eps: roundHalfUp(epsW), edli: roundHalfUp(edliW),
    vpf, epfContri: eeContri + vpf, epsContri, diff: erContri - epsContri, hp116,
  };
}

// Keep in sync with HIGHER_MODES / row_higher_epf() in app.py.
const HIGHER_MODES = {
  Y: 'Yes (both)',
  E: 'Employee only',
  N: 'No',
};
const higherMode = row => {
  const m = String(row.higher ?? 'N').trim().toUpperCase();
  return m in HIGHER_MODES ? m : 'N';
};

// "Higher EPF for all members" switch: sets every row at once, and new or
// uploaded rows follow the last choice.
let defaultHigher = 'N';

function renderBulkHigher(){
  const modes = new Set(wageRows.map(higherMode));
  const state = modes.size === 1 ? [...modes][0] : (modes.size ? 'mixed' : defaultHigher);
  document.querySelectorAll('[data-higher-all]').forEach(btn=>{
    const on = btn.dataset.higherAll === state;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on);
  });
  document.getElementById('bulk-higher-note').textContent = state === 'mixed' ? 'mixed' : '';
}

// Higher pension: EPS members only, and it puts EPF on the actual wage, so
// a higher-pension row's Higher EPF is "Yes (both)" and locked.
// Keep in sync with row_higher_pension() in app.py.
const hasHigherPension = row => row.eps !== 'N' && String(row.hp ?? 'N').trim().toUpperCase() === 'Y';
let defaultHp = 'N';

function setHigherPension(row, value){
  row.hp = value;
  if(value === 'Y') row.higher = 'Y';
}

function renderBulkHp(){
  const members = wageRows.filter(r => r.eps !== 'N');
  const flags = new Set(members.map(r => hasHigherPension(r) ? 'Y' : 'N'));
  const state = flags.size === 1 ? [...flags][0] : (flags.size ? 'mixed' : defaultHp);
  document.querySelectorAll('[data-hp-all]').forEach(btn=>{
    const on = btn.dataset.hpAll === state;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on);
  });
  document.getElementById('bulk-hp-note').textContent = state === 'mixed' ? 'mixed' : '';
}

function isValidUAN(uan){ return /^\d{12}$/.test(String(uan||'').trim()); }

// Editable cells can carry a small note under the value ("not 12 digits",
// "ECR: 9,333", ...). A click on the note would put the cursor inside it and
// typing would be lost, so keep the cursor just before the note instead.
const NOTE_SELECTOR = '.issue-note, .calc-note, .import-note';
document.addEventListener('selectionchange', ()=>{
  const s = window.getSelection();
  if(!s.rangeCount || !s.anchorNode) return;
  const el = s.anchorNode.nodeType === Node.ELEMENT_NODE ? s.anchorNode : s.anchorNode.parentElement;
  const note = el && el.closest(NOTE_SELECTOR);
  if(!note || !note.parentElement || !note.parentElement.isContentEditable) return;
  const cell = note.parentElement;
  const range = document.createRange();
  const text = note.previousSibling;
  if(text && text.nodeType === Node.TEXT_NODE) range.setStart(text, text.length);
  else range.setStartBefore(note);
  range.collapse(true);
  s.removeAllRanges();
  s.addRange(range);
  if(document.activeElement !== cell) cell.focus();
});

// Names and UANs come from uploaded files, so escape them before they go
// into innerHTML.
const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g,
  c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));

function daysInMonth(month){
  const m = /^(\d{4})-(\d{2})$/.exec(month || '');
  return m ? new Date(Number(m[1]), Number(m[2]), 0).getDate() : 31;
}

// NCP days: whole days, 0 up to the number of days in the wage month.
// Keep in sync with ncp_issue() in app.py.
function ncpIssue(ncp){
  const s = String(ncp ?? '').trim();
  if(s === '' || s === '0') return '';
  if(!/^\d+$/.test(s)) return 'whole days only';
  const max = daysInMonth(wageMonth());
  return Number(s) > max ? `max ${max} days` : '';
}

// VPF: rupee amount, zero or more. Keep in sync with vpf_issue() in app.py.
function vpfIssue(vpf){
  const s = String(vpf ?? '').trim();
  if(s === '' || s === '0') return '';
  return /^\d+(\.\d+)?$/.test(s) ? '' : 'not a valid amount';
}

// Other row numbers (1-based) in the wage register with the same UAN.
// Keep in sync with duplicate_uan_issue() in app.py.
function duplicateRows(row){
  const uan = String(row.uan ?? '').trim();
  if(!isValidUAN(uan)) return [];
  const others = [];
  wageRows.forEach((r, i)=>{
    if(r !== row && String(r.uan ?? '').trim() === uan) others.push(i+1);
  });
  return others;
}

const rowHasIssue = row => !isValidUAN(row.uan) || duplicateRows(row).length > 0
  || !!ncpIssue(row.ncp) || !!vpfIssue(row.vpf);

// ---------- wage table ----------
function renderWageTable(){
  const tbody = document.getElementById('wage-tbody');
  tbody.innerHTML = '';
  const isSplit = wageMonth() === SPLIT_MONTH;
  document.getElementById('wage-table').classList.toggle('split-month', isSplit);
  wageRows.forEach((row, i)=>{
    const c = calc(row);
    const dups = duplicateRows(row);
    const uanNote = !isValidUAN(row.uan) ? 'not 12 digits'
      : dups.length ? `duplicate — also row ${dups.join(', ')}` : '';
    const ncpBad = ncpIssue(row.ncp);
    const vpfBad = vpfIssue(row.vpf);
    const minW = wageRuleMin(row);
    const tr = document.createElement('tr');
    if(rowHasIssue(row)) tr.classList.add('issue-row');
    const epsOpts = [['Y','Yes'],['N','No']].map(([v,l])=>
      `<option value="${v}" ${(row.eps||'Y')===v?'selected':''}>${l}</option>`).join('');
    const hp = hasHigherPension(row);
    const higherOpts = Object.entries(HIGHER_MODES).map(([v,l])=>
      `<option value="${v}" ${(hp ? 'Y' : higherMode(row))===v?'selected':''}>${l}</option>`).join('');
    const hpOpts = [['N','No'],['Y','Yes']].map(([v,l])=>
      `<option value="${v}" ${(hp ? 'Y' : 'N')===v?'selected':''}>${l}</option>`).join('');
    const sepOpts = Object.entries(SEP_BASES).map(([v,l])=>
      `<option value="${v}" ${(row.sep||'cap')===v?'selected':''}>${l}</option>`).join('');
    // Exempted schemes show 0 here, as in the ECR file: no EPF EE/ER shares, no EDLI wages.
    const [epfEx, edliEx] = [exemptStatus()[0] === 'E', exemptStatus()[2] === 'E'];
    const epfNote = c.epfW !== Math.round(Number(row.epf)||0)
      ? `<span class="calc-note" contenteditable="false">ECR: ${fmt(c.epfW)}</span>` : '';
    tr.innerHTML = `
      <td class="rownum">${i+1}</td>
      <td class="left editable" contenteditable="true" data-field="uan" data-i="${i}" data-note="${escapeHtml(uanNote)}">${escapeHtml(row.uan)}</td>
      <td class="left editable" contenteditable="true" data-field="name" data-i="${i}">${escapeHtml(row.name)}${row.importNote ? `<span class="import-note" contenteditable="false" title="This line of the imported ECR file does not match this tool's calculation. Generating the ECR will use the recalculated figures.">${escapeHtml(row.importNote)}</span>` : ''}</td>
      <td class="editable input-box" contenteditable="true" inputmode="decimal" data-field="gross" data-i="${i}">${row.gross}</td>
      <td class="editable input-box" contenteditable="true" inputmode="decimal" data-field="epf" data-i="${i}" data-warn="${minW ? `below 50% of gross: at least ${fmt(minW)}` : ''}"${minW ? ` title="Code on Social Security, s. 2(88): allowances above half of the total pay count as wages, so EPF wages should be at least ${fmt(minW)}. Check the gross figure (it may include items such as overtime) before changing it."` : ''}>${row.epf}${epfNote}</td>
      <td class="editable input-box" contenteditable="true" inputmode="numeric" data-field="ncp" data-i="${i}">${row.ncp ?? 0}${ncpBad ? `<span class="issue-note" contenteditable="false">${ncpBad}</span>` : ''}</td>
      <td class="editable input-box" contenteditable="true" inputmode="decimal" data-field="vpf" data-i="${i}">${row.vpf ?? 0}${vpfBad ? `<span class="issue-note" contenteditable="false">${vpfBad}</span>` : ''}</td>
      <td><select class="cell-select" data-sfield="higher" data-i="${i}" ${hp ? 'disabled title="Set by Higher pension"' : ''}>${higherOpts}</select></td>
      <td><select class="cell-select" data-sfield="eps" data-i="${i}">${epsOpts}</select></td>
      <td><select class="cell-select" data-sfield="hp" data-i="${i}" ${row.eps==='N' ? 'disabled title="EPS members only"' : ''}>${hpOpts}</select></td>
      <td class="split-col"><select class="cell-select" data-sfield="sep" data-i="${i}" ${row.eps==='N'?'disabled':''}>${sepOpts}</select></td>
      <td class="calc">${fmt(c.eps)}</td>
      <td class="calc">${fmt(edliEx ? 0 : c.edli)}</td>
      <td class="calc">${fmt(epfEx ? 0 : c.epfContri)}</td>
      <td class="calc">${fmt(c.epsContri)}</td>
      <td class="calc">${fmt(epfEx ? 0 : c.diff)}</td>
      <td class="editable input-box" contenteditable="true" inputmode="decimal" data-field="refund" data-i="${i}">${row.refund}</td>
      <td class="delete-cell"><button class="del-btn" data-del="${i}">×</button></td>
    `;
    tbody.appendChild(tr);
  });
  const short = wageRows.filter(wageRuleMin).length;
  document.getElementById('wage-count').textContent =
    `${wageRows.length} entries${short ? ` · ${short} below the 50% wage rule` : ''}`;
  renderBulkHigher();
  renderBulkHp();

  tbody.querySelectorAll('.editable').forEach(cell=>{
    cell.addEventListener('blur', onWageEdit);
  });
  tbody.querySelectorAll('.editable').forEach(cell=>{
    // Amount/day cells open blank for typing; leaving one blank keeps the
    // old value (see onWageEdit).
    if(BLANK_ON_FOCUS.includes(cell.dataset.field)){
      cell.addEventListener('focus', ()=>{ cell.textContent = ''; });
    }
  });
  tbody.querySelectorAll('.cell-select').forEach(sel=>{
    sel.addEventListener('change', ()=>{
      const row = wageRows[Number(sel.dataset.i)];
      if(sel.dataset.sfield === 'hp') setHigherPension(row, sel.value);
      else row[sel.dataset.sfield] = sel.value;
      delete row.importNote;
      rerenderKeepingFocus(sel);
    });
  });
  tbody.querySelectorAll('.del-btn').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      wageRows.splice(Number(btn.dataset.del),1);
      renderWageTable();
      renderStub();
    });
  });
}

const BLANK_ON_FOCUS = ['gross','epf','ncp','vpf','refund'];

// Code on Social Security, s. 2(88): allowances above half of the total pay
// count as wages. Returns the EPF wage the rule asks for when the row's EPF
// wages fall short of it in a way that changes the ECR (a capped member is
// only short up to the ceiling), else 0. A warning only: it never blocks.
function wageRuleMin(row){
  const gross = Number(row.gross)||0, epf = Number(row.epf)||0;
  const month = wageMonth();
  const capped = higherMode(row) === 'N' && !hasHigherPension(row);
  const cap = !capped ? Infinity : month === SPLIT_MONTH ? NEW_CEILING : ceilingFor(month);
  const min = Math.min(Math.ceil(gross/2), cap);
  return min > epf ? min : 0;
}

function onWageEdit(e){
  const i = Number(e.target.dataset.i);
  const field = e.target.dataset.field;
  const note = e.target.querySelector('.issue-note, .calc-note, .import-note');
  let val = e.target.textContent.replace(note ? note.textContent : '', '').trim();
  // A cell cleared on focus and left blank keeps its previous value.
  const keepOld = val === '' && BLANK_ON_FOCUS.includes(field);
  if(['gross','epf','refund'].includes(field)){ val = Number(val)||0; }
  // Keep a non-numeric NCP/VPF entry as typed so the row is flagged instead
  // of silently becoming 0.
  if(['ncp','vpf'].includes(field)){ val = val === '' ? 0 : (isNaN(Number(val)) ? val : Number(val)); }
  if(!keepOld && wageRows[i][field] !== val){
    wageRows[i][field] = val;
    // Edited by hand: the import's "recalculated" note no longer applies.
    delete wageRows[i].importNote;
  }
  // Tab/Shift+Tab/click has already moved focus to e.relatedTarget, which
  // the re-render is about to replace.
  rerenderKeepingFocus(e.relatedTarget);
}

// Re-rendering rebuilds every row, so the element that had (or was about
// to get) focus is destroyed. Find its replacement and focus that instead.
function cellSelector(el){
  if(!el || !el.dataset || el.dataset.i === undefined) return null;
  if(el.dataset.field) return `[data-field="${el.dataset.field}"][data-i="${el.dataset.i}"]`;
  if(el.dataset.sfield) return `[data-sfield="${el.dataset.sfield}"][data-i="${el.dataset.i}"]`;
  return null;
}

function rerenderKeepingFocus(target){
  const tbody = document.getElementById('wage-tbody');
  const sel = target && tbody.contains(target) ? cellSelector(target) : null;
  renderWageTable();
  renderStub();
  const next = sel && tbody.querySelector(sel);
  if(!next) return;
  next.focus();
  if(next.isContentEditable){
    // Select the value (not the red/grey note under it) so typing replaces it.
    const text = next.firstChild;
    const range = document.createRange();
    if(text && text.nodeType === Node.TEXT_NODE) range.selectNodeContents(text);
    else range.selectNodeContents(next);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(range);
  }
}

// ---------- exit table ----------
function renderExitTable(){
  const tbody = document.getElementById('exit-tbody');
  tbody.innerHTML = '';
  exitRows.forEach((row,i)=>{
    const tr = document.createElement('tr');
    const [y,m,d] = (row.date||'').split('-');
    tr.innerHTML = `
      <td class="rownum">${i+1}</td>
      <td class="left editable" contenteditable="true" data-efield="uan" data-i="${i}">${row.uan}</td>
      <td class="left editable" contenteditable="true" data-efield="name" data-i="${i}">${row.name}</td>
      <td class="editable" contenteditable="true" data-efield="date" data-i="${i}">${d?`${d}-${m}-${y}`:''}</td>
      <td class="editable" contenteditable="true" data-efield="code" data-i="${i}">${row.code}</td>
      <td class="delete-cell"><button class="del-btn" data-edel="${i}">×</button></td>
    `;
    tbody.appendChild(tr);
  });
  document.getElementById('exit-count').textContent = `${exitRows.length} entries`;

  tbody.querySelectorAll('.editable').forEach(cell=>{
    cell.addEventListener('blur', onExitEdit);
  });
  tbody.querySelectorAll('.del-btn').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      exitRows.splice(Number(btn.dataset.edel),1);
      renderExitTable();
    });
  });
}

function onExitEdit(e){
  const i = Number(e.target.dataset.i);
  const field = e.target.dataset.efield;
  let val = e.target.textContent.trim();
  if(field === 'date'){
    const m = val.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if(m) val = `${m[3]}-${m[2]}-${m[1]}`;
  }
  exitRows[i][field] = val;
}

// ---------- challan stub ----------
// The summary follows the open tab: wage/exit register, Arrear Register or
// POHW Arrear.
let currentTab = 'wage';

const monthLabel = m => new Date(m + '-01').toLocaleString('en-IN', {month:'long', year:'numeric'});

function renderStub(){
  if(currentTab === 'arrear') return renderArrearStub();
  if(currentTab === 'pohw') return renderPohwStub();
  if(currentTab === 'part') return renderPartStub();
  let gross=0, epfw=0, epsw=0, edliw=0, ac1ee=0, ac1er=0, ac10=0, vpf=0, hp116=0;
  wageRows.forEach(row=>{
    const c = calc(row);
    gross += Number(row.gross)||0;
    vpf += c.vpf;
    hp116 += c.hp116;
    epfw += c.epfW;
    epsw += c.eps;
    edliw += c.edli;
    ac1ee += c.epfContri;
    ac1er += c.diff;
    ac10 += c.epsContri;
  });
  const monthVal = document.getElementById('wage-month').value; // yyyy-mm
  fillStub({
    title: monthVal ? monthLabel(monthVal) : '',
    note: (monthVal === SPLIT_MONTH
      ? 'Wage ceiling: ₹15,000 for 1–16 Sep, ₹25,000 from 17 Sep (S.O. 5109(E))'
      : `Wage ceiling: ₹${fmt(ceilingFor(monthVal))}`)
      + (monthVal === EPS_START_MONTH ? ' · EPS from 16 Nov 1995 (15 of 30 days)'
        : monthVal && monthVal < EPS_START_MONTH ? ' · no EPS before 16 Nov 1995' : '')
      + (contribRate() === '10' ? ' · contribution rate 10%' : ''),
    gross, epfw, epsw, edliw, ac1ee, vpf, ac1er, hp116, ac10,
    ac2: epfw < 1 ? 75 : Math.max(Math.round(epfw*0.005), 500),
    ac21: Math.round(edliw*0.005),
    wageLabels: '',
    inspMonth: monthVal,
  });
}

// Arrear challan: contributions from the arrear register; admin charges
// 0.5% of arrear EPF wages and EDLI 0.5% of arrear EDLI wages, with no
// minimum (the ₹500 monthly minimum is not applied to an arrear).
function renderArrearStub(){
  const months = arrearMonths();
  const rate = document.getElementById('arrear-rate').value;
  let epfw=0, epsw=0, edliw=0, ac1ee=0, ac1er=0, ac10=0;
  arrearRows.forEach(row=>{
    const c = calcArrear(row, months, rate);
    epfw += c.epfW; epsw += c.epsW; edliw += c.edliW;
    ac1ee += c.ee; ac1er += c.er; ac10 += c.eps;
  });
  const [f, t] = [document.getElementById('arrear-from').value, document.getElementById('arrear-till').value];
  fillStub({
    title: months.length ? (f === t ? `Arrear — ${monthLabel(f)}` : `Arrear — ${monthLabel(f)} to ${monthLabel(t)}`) : 'Arrear',
    note: `${months.length} month${months.length === 1 ? '' : 's'} · contribution rate ${rate}% · admin and EDLI at 0.5% of arrear wages`,
    gross: null, epfw, epsw, edliw, ac1ee, vpf: 0, ac1er, hp116: 0, ac10,
    ac2: Math.round(epfw*0.005),
    ac21: Math.round(edliw*0.005),
    wageLabels: 'Arrear ',
  });
}

// POHW arrear challan: only the EPS share (A/c No. 10); every other field
// in the POHW file is 0.
function renderPohwStub(){
  const ac10 = pohwRows.reduce((s, r)=> s + (Number(String(r.eps_share ?? '').replace(/,/g, '')) || 0), 0);
  const monthVal = wageMonth();
  fillStub({
    title: monthVal ? `POHW arrear — ${monthLabel(monthVal)}` : 'POHW arrear',
    note: 'Pension on higher wages: only the arrear EPS share is paid (A/c No. 10)',
    gross: null, epfw: 0, epsw: 0, edliw: 0, ac1ee: 0, vpf: 0, ac1er: 0, hp116: 0, ac10,
    ac2: 0, ac21: 0,
    wageLabels: 'Arrear ',
  });
}

// Part payment challan: the A/c No. 1 and A/c No. 10 amounts in the
// contribution file. Admin and EDLI charges are not in the file.
function renderPartStub(){
  const t = partTotals();
  const monthVal = wageMonth();
  fillStub({
    title: monthVal ? `Part payment — ${monthLabel(monthVal)}` : 'Part payment',
    note: 'Contribution file amounts only: admin charges and EDLI are not part of this file'
      + (t.refund ? ` · refund of advances ₹${fmt(t.refund)}` : ''),
    gross: null, epfw: 0, epsw: 0, edliw: 0, ac1ee: t.ee, vpf: 0, ac1er: t.er, hp116: 0, ac10: t.eps,
    ac2: 0, ac21: 0,
    wageLabels: '',
    noExempt: true,
  });
}

// Exemption status: three letters for EPF / EPS / EDLI, U = paid to EPFO,
// E = exempted. EPF exempted: A/c 1 goes to the own PF trust, and A/c 2
// carries inspection charges instead of admin charges. EDLI exempted: no
// A/c 21; A/c 22 carries EDLI inspection charges. EPS (A/c 10) is never exempted.
const exemptStatus = () => document.getElementById('exempt-status').value;
const inspRate = id => (Number(document.getElementById(id).value) || 0) / 100;
// Monthly minimum inspection charge: S.O. 2701(E) of 29-05-2026 (published 30-05-2026)
// sets ₹8,750 PF / ₹1,250 EDLI; the 1998 notifications set ₹5 / ₹1. Only the
// monthly challan passes inspMonth; arrear and POHW challans get no minimum.
const inspMin = (month, now, old) => !month ? 0 : month >= '2026-06' ? now : old;

function applyExemption(v){
  const ex = exemptStatus();
  const epfEx = ex[0] === 'E', edliEx = ex[2] === 'E';
  const out = {...v, ac22: 0, epfEx, edliEx};
  // Part payment: amounts are shown exactly as entered for the file.
  if(v.noExempt) return {...out, epfEx: false, edliEx: false};
  if(epfEx){
    out.ac1ee = out.ac1er = out.vpf = out.hp116Er = 0;
    out.ac2 = Math.max(Math.round(v.epfw * inspRate('insp-pf')), inspMin(v.inspMonth, 8750, 5));
  }
  if(edliEx){
    out.ac21 = 0;
    out.ac22 = Math.max(Math.round(v.edliw * inspRate('insp-edli')), inspMin(v.inspMonth, 1250, 1));
  }
  return out;
}

function fillStub(raw){
  const v = applyExemption({hp116Er: raw.hp116, ...raw});
  const ac22 = v.ac22;
  const ac1t = v.ac1ee + v.ac1er;
  const grand = ac1t + v.ac10 + v.ac2 + v.ac21 + ac22;
  const gross = v.gross ?? 0;
  const {epfw, epsw, edliw, ac1ee, vpf, ac1er, hp116, ac10, ac2, ac21} = v;
  document.getElementById('s-ac1-title').textContent = v.epfEx
    ? 'A/c No. 1 — EPF (paid to own PF trust)' : 'A/c No. 1 — EPF contribution';
  document.getElementById('s-ac2-title').textContent = v.epfEx
    ? 'A/c No. 2 — Inspection charges' : 'A/c No. 2 — Admin charges';
  document.getElementById('s-ac22-lbl').textContent = v.edliEx ? 'Inspection charges' : 'Admin charges';
  document.getElementById('s-gross-row').hidden = v.gross === null;
  document.getElementById('s-epfw-lbl').textContent = `${v.wageLabels}EPF wages`;
  document.getElementById('s-epsw-lbl').textContent = `${v.wageLabels}EPS wages`;
  document.getElementById('s-edliw-lbl').textContent = `${v.wageLabels}EDLI wages`;
  document.querySelector('.stub-top h3').textContent = v.title;
  document.getElementById('stub-ceiling').textContent = v.note;

  document.getElementById('s-gross').textContent = fmt(gross);
  document.getElementById('s-epfw').textContent = fmt(epfw);
  document.getElementById('s-epsw').textContent = fmt(epsw);
  document.getElementById('s-edliw').textContent = fmt(edliw);
  document.getElementById('s-ac1ee').textContent = fmt(ac1ee);
  document.getElementById('s-vpf').textContent = fmt(vpf);
  document.getElementById('s-vpf-row').hidden = vpf === 0;
  document.getElementById('s-ac1er').textContent = fmt(ac1er);
  [['s-er116', v.hp116Er], ['s-eps116', hp116]].forEach(([id, amt])=>{
    document.getElementById(id).textContent = fmt(amt);
    document.getElementById(`${id}-row`).hidden = amt === 0;
  });
  document.getElementById('s-ac1t').textContent = fmt(ac1t);
  document.getElementById('s-ac10').textContent = fmt(ac10);
  document.getElementById('s-ac2').textContent = fmt(ac2);
  document.getElementById('s-ac21').textContent = fmt(ac21);
  document.getElementById('s-ac22').textContent = fmt(ac22);
  document.getElementById('s-grand').textContent = '₹' + fmt(grand);

  const code = document.getElementById('estab-code').value.trim() || 'ESTABCODE';
  const monthVal = document.getElementById('wage-month').value; // yyyy-mm
  const [yy,mm] = monthVal.split('-');
  document.getElementById('stub-estab').textContent = code;
  document.getElementById('fname-ecr').textContent = `${code}${yy}${mm}.txt`;
  document.getElementById('fname-exit').textContent = `${code}${yy}${mm}exit.txt`;
}

// ---------- registration gate ----------
// Server refuses uploads / file generation (403) until the visitor registers.
function showRegistrationGate(){
  document.body.classList.add('gated');
  document.getElementById('reg-name').focus();
}

function handleNeedsRegistration(resp){
  if(resp.status !== 403) return false;
  showRegistrationGate();
  return true;
}

document.getElementById('reg-form').addEventListener('submit', async e=>{
  e.preventDefault();
  const form = e.target;
  form.querySelectorAll('.reg-err').forEach(el=>{ el.textContent = ''; });
  const btn = document.getElementById('reg-submit');
  btn.disabled = true;
  const payload = {
    name: document.getElementById('reg-name').value,
    mobile: document.getElementById('reg-mobile').value,
    email: document.getElementById('reg-email').value,
    website: form.elements.namedItem('website').value,
    consent: document.getElementById('reg-consent').checked,
  };
  let resp, data;
  try{
    resp = await fetch('/api/register', {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify(payload),
    });
    data = await resp.json().catch(()=>({}));
  }catch(err){
    document.getElementById('reg-error').textContent = 'Could not reach the server — please try again';
    btn.disabled = false;
    return;
  }
  btn.disabled = false;
  if(!resp.ok){
    Object.entries(data.fields || {}).forEach(([field, msg])=>{
      const el = form.querySelector(`[data-err="${field}"]`);
      if(el) el.textContent = msg;
    });
    document.getElementById('reg-error').textContent = data.error || 'Registration failed';
    return;
  }
  document.body.classList.remove('gated');
  document.getElementById('user-name').textContent = data.name;
  document.getElementById('user-email').textContent = data.email || '';
  document.getElementById('user-bar').hidden = false;
  showToast(`Welcome, ${data.name}!`);
});

// Log out forgets the registration on this device and reloads, which also
// clears the wage data entered in this browser tab.
document.getElementById('signout-btn').addEventListener('click', async ()=>{
  if(!confirm('Log out? Any wage data entered on this page will be cleared.')) return;
  try{
    await fetch('/api/signout', {method: 'POST'});
  }catch(err){
    showToast('Could not reach the server — please try again');
    return;
  }
  window.location.reload();
});

let toastTimer = null;
function showToast(msg, ms = 2600){
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=>t.classList.remove('show'), ms);
}

// ---------- tabs ----------
document.querySelectorAll('.tab-btn').forEach(btn=>{
  btn.addEventListener('click', ()=>{
    document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
    btn.classList.add('active');
    const tab = btn.dataset.tab;
    document.getElementById('panel-wage').classList.toggle('active', tab==='wage');
    document.getElementById('panel-exit').classList.toggle('active', tab==='exit');
    document.getElementById('panel-arrear').classList.toggle('active', tab==='arrear');
    document.getElementById('panel-pohw').classList.toggle('active', tab==='pohw');
    document.getElementById('panel-part').classList.toggle('active', tab==='part');
    document.getElementById('panel-history').classList.toggle('active', tab==='history');
    document.body.classList.toggle('arrear-mode', tab==='arrear');
    document.body.classList.toggle('pohw-mode', tab==='pohw');
    document.body.classList.toggle('part-mode', tab==='part');
    document.body.classList.toggle('history-mode', tab==='history');
    currentTab = tab;
    renderStub();
  });
});

document.getElementById('add-row-btn').addEventListener('click', ()=>{
  wageRows.push({uan:"", name:"New employee", gross:0, epf:0, ncp:0, vpf:0, refund:0, ...newRowFlags()});
  renderWageTable();
  renderStub();
});
// Higher EPF / higher pension for new and uploaded rows: the last choice
// made with the all-members switches.
function newRowFlags(){
  const row = {higher: defaultHigher, eps: 'Y', sep: 'cap'};
  setHigherPension(row, defaultHp);
  return row;
}
document.querySelectorAll('[data-higher-all]').forEach(btn=>{
  btn.addEventListener('click', ()=>{
    defaultHigher = btn.dataset.higherAll;
    // Higher-pension rows keep "Yes (both)"
    wageRows.forEach(r => { if(!hasHigherPension(r)) r.higher = defaultHigher; });
    renderWageTable();
    renderStub();
  });
});
document.querySelectorAll('[data-hp-all]').forEach(btn=>{
  btn.addEventListener('click', ()=>{
    defaultHp = btn.dataset.hpAll;
    wageRows.forEach(r => { if(r.eps !== 'N') setHigherPension(r, defaultHp); });
    renderWageTable();
    renderStub();
  });
});
// Clear all: empties the wage and exit registers (entered or imported).
// Establishment code and wage month are kept.
document.getElementById('clear-all-btn').addEventListener('click', ()=>{
  if(!wageRows.length && !exitRows.length){
    showToast('Nothing to clear');
    return;
  }
  const what = `${wageRows.length} wage row${wageRows.length === 1 ? '' : 's'} and ${exitRows.length} exit row${exitRows.length === 1 ? '' : 's'}`;
  if(!confirm(`Clear all ${what}? This cannot be undone.`)) return;
  wageRows = [];
  exitRows = [];
  pendingUploadFile = null;
  defaultHigher = 'N';
  defaultHp = 'N';
  renderWageTable();
  renderExitTable();
  renderStub();
  showToast('Cleared — register is empty');
});
document.getElementById('add-exit-btn').addEventListener('click', ()=>{
  const today = new Date().toISOString().slice(0,10);
  exitRows.push({uan:"", name:"New exit", date: today, code:"S"});
  renderExitTable();
});
document.getElementById('estab-code').addEventListener('input', renderStub);
// The exemption choice is remembered in this browser only (localStorage can
// be blocked, e.g. private windows, so every access is guarded).
const EXEMPT_KEY = 'ecr-exempt-status';
function showInspFields(){
  const ex = exemptStatus();
  document.getElementById('insp-pf-field').hidden = ex[0] !== 'E';
  document.getElementById('insp-edli-field').hidden = ex[2] !== 'E';
}
document.getElementById('exempt-status').addEventListener('change', e=>{
  try { localStorage.setItem(EXEMPT_KEY, e.target.value); } catch(err) {}
  showInspFields();
  renderWageTable();
  renderArrearTable();
  renderStub();
});
{
  let saved = null;
  try { saved = localStorage.getItem(EXEMPT_KEY); } catch(err) {}
  if(['UUU', 'EUU', 'UUE', 'EUE'].includes(saved)) document.getElementById('exempt-status').value = saved;
  showInspFields();
}
// The contribution rate is remembered the same way.
const RATE_KEY = 'ecr-contri-rate';
document.getElementById('contri-rate').addEventListener('change', e=>{
  try { localStorage.setItem(RATE_KEY, e.target.value); } catch(err) {}
  renderWageTable();
  renderStub();
});
{
  let saved = null;
  try { saved = localStorage.getItem(RATE_KEY); } catch(err) {}
  if(saved in CONTRIB_RATES) document.getElementById('contri-rate').value = saved;
}
['insp-pf', 'insp-edli'].forEach(id=> document.getElementById(id).addEventListener('input', renderStub));
document.getElementById('wage-month').addEventListener('input', ()=>{
  renderWageTable();
  renderStub();
});

// ---------- month picker fallback ----------
// Firefox/Safari desktop render <input type="month"> as a plain text box,
// so give them a picker like Chrome's. Value stays "YYYY-MM" either way.
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function setupMonthPicker(input){
  input.type = 'text';
  input.readOnly = true;
  input.classList.add('month-fallback');
  const wrap = document.createElement('div');
  wrap.className = 'month-picker-wrap';
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);
  const icon = document.createElement('button');
  icon.type = 'button';
  icon.className = 'month-picker-icon';
  icon.setAttribute('aria-label', 'Choose month');
  icon.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="1" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M2 6.5h12M5 1.5v3M11 1.5v3" stroke="currentColor" stroke-width="1.5"/></svg>';
  wrap.appendChild(icon);
  const pop = document.createElement('div');
  pop.className = 'month-picker';
  wrap.appendChild(pop);

  let viewYear;
  const current = () => {
    const m = /^(\d{4})-(\d{2})$/.exec(input.value);
    return m ? {y: Number(m[1]), m: Number(m[2])} : null;
  };
  const setValue = val => {
    input.value = val;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    close();
  };
  function render(){
    const cur = current();
    pop.innerHTML = `
      <div class="mp-head">
        <button type="button" class="mp-nav" data-step="-1" aria-label="Previous year">‹</button>
        <span class="mp-year">${viewYear}</span>
        <button type="button" class="mp-nav" data-step="1" aria-label="Next year">›</button>
      </div>
      <div class="mp-grid">${MONTHS.map((name, i)=>{
        const sel = cur && cur.y === viewYear && cur.m === i+1 ? ' selected' : '';
        return `<button type="button" class="mp-month${sel}" data-m="${i+1}">${name}</button>`;
      }).join('')}</div>
      <div class="mp-foot">
        <button type="button" class="mp-link" data-act="clear">Clear</button>
        <button type="button" class="mp-link" data-act="today">This month</button>
      </div>`;
  }
  function open(){
    const cur = current();
    viewYear = cur ? cur.y : new Date().getFullYear();
    render();
    pop.classList.add('show');
  }
  function close(){ pop.classList.remove('show'); }

  input.addEventListener('click', ()=> pop.classList.contains('show') ? close() : open());
  icon.addEventListener('click', ()=> pop.classList.contains('show') ? close() : open());
  pop.addEventListener('click', e=>{
    // render() replaces the clicked button, so the document "click outside"
    // check would no longer find it inside wrap and close the picker.
    e.stopPropagation();
    const btn = e.target.closest('button');
    if(!btn) return;
    if(btn.dataset.step){ viewYear += Number(btn.dataset.step); render(); }
    else if(btn.dataset.m){ setValue(`${viewYear}-${String(btn.dataset.m).padStart(2,'0')}`); }
    else if(btn.dataset.act === 'clear'){ setValue(''); }
    else if(btn.dataset.act === 'today'){
      const d = new Date();
      setValue(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`);
    }
  });
  document.addEventListener('click', e=>{ if(!wrap.contains(e.target)) close(); });
  document.addEventListener('keydown', e=>{ if(e.key === 'Escape') close(); });
}

['wage-month', 'arrear-from', 'arrear-till'].forEach(id=>{
  const monthInput = document.getElementById(id);
  if(monthInput.type !== 'month') setupMonthPicker(monthInput);
});

// ---------- file upload ----------
const uploadInput = document.getElementById('upload-input');
document.getElementById('upload-btn').addEventListener('click', ()=> uploadInput.click());
uploadInput.addEventListener('change', async ()=>{
  const file = uploadInput.files[0];
  if(!file) return;
  pendingUploadFile = file;
  await attemptUpload(file, null);
  uploadInput.value = '';
});

async function attemptUpload(file, mapping){
  const formData = new FormData();
  formData.append('file', file);
  if(mapping) formData.append('mapping', JSON.stringify(mapping));

  let resp;
  try{
    resp = await fetch('/api/upload', { method:'POST', body: formData });
  }catch(err){
    showToast('Upload failed — could not reach the server');
    return;
  }
  if(handleNeedsRegistration(resp)) return;
  if(!resp.ok){
    const err = await resp.json().catch(()=>({error:'Upload failed'}));
    showToast(err.error || 'Upload failed');
    return;
  }
  const data = await resp.json();
  if(data.status === 'needs_mapping'){
    openMappingModal(data);
  } else if(data.status === 'ok'){
    importRows(data.rows, data.issues);
  }
}

function importRows(rows, issues){
  const added = rows.map(r=>({
    uan: r.uan, name: r.name,
    gross: Number(r.gross)||0, epf: Number(r.epf)||0,
    ncp: isNaN(Number(r.ncp)) ? r.ncp : Number(r.ncp),
    vpf: isNaN(Number(r.vpf)) ? r.vpf : Number(r.vpf),
    refund: Number(r.refund)||0,
    ...newRowFlags(),
  }));
  wageRows.push(...added);
  // Checked after all rows are in, so duplicates within the file and
  // against rows already on the page are both caught.
  const badRows = added.filter((row, i)=>
    (issues && issues[i] && issues[i].length) || rowHasIssue(row));
  const dupCount = added.filter(row=>duplicateRows(row).length).length;
  renderWageTable();
  renderStub();
  if(badRows.length){
    const dupText = dupCount ? `, ${dupCount} with a duplicate UAN` : '';
    showToast(`Imported ${rows.length} rows — ${badRows.length} need a look${dupText} (highlighted in red)`);
  }else{
    showToast(`Imported ${rows.length} rows`);
  }
}

// ---------- ECR text file import ----------
// The server works each ECR line back to the full-month EPF wage and the
// member's options, so the register reproduces the file exactly. Lines it
// can't reproduce come back with a note saying which figures will change.
const importEcrInput = document.getElementById('import-ecr-input');
document.getElementById('import-ecr-btn').addEventListener('click', ()=> importEcrInput.click());
importEcrInput.addEventListener('change', async ()=>{
  const file = importEcrInput.files[0];
  importEcrInput.value = '';
  if(!file) return;

  let replace = false;
  if(wageRows.length){
    replace = confirm(`The wage register already has ${wageRows.length} row${wageRows.length === 1 ? '' : 's'}.\n\n`
      + 'OK — replace them with the rows from this ECR file\n'
      + 'Cancel — add the ECR rows below them');
  }

  const formData = new FormData();
  formData.append('file', file);
  formData.append('wage_month', wageMonth());
  formData.append('rate', contribRate());
  let resp;
  try{
    resp = await fetch('/api/import-ecr', { method:'POST', body: formData });
  }catch(err){
    showToast('Import failed — could not reach the server');
    return;
  }
  if(handleNeedsRegistration(resp)) return;
  const data = await resp.json().catch(()=>({error:'Import failed'}));
  if(!resp.ok){
    showToast(data.error || 'Import failed');
    return;
  }

  const changed = [];
  if(data.estab_code && data.estab_code !== document.getElementById('estab-code').value.trim()){
    document.getElementById('estab-code').value = data.estab_code;
    changed.push(`establishment ${data.estab_code}`);
  }
  const monthName = m => new Date(m + '-01').toLocaleString('en-IN', {month:'long', year:'numeric'});
  if(data.wage_month !== wageMonth()){
    // Assigned directly so the fallback month picker shows it too.
    document.getElementById('wage-month').value = data.wage_month;
    changed.push(`wage month ${monthName(data.wage_month)}`);
  }

  const added = data.rows.map(r=>{
    const row = {
      uan: r.uan, name: r.name, gross: r.gross, epf: r.epf,
      ncp: r.ncp, vpf: r.vpf, refund: r.refund,
      eps: r.eps, sep: r.sep, higher: r.higher, hp: r.hp,
    };
    if(r.note) row.importNote = r.note;
    return row;
  });
  if(replace) wageRows = added;
  else wageRows.push(...added);
  renderWageTable();
  renderStub();

  const parts = [`Imported ${added.length} row${added.length === 1 ? '' : 's'}`];
  const noted = added.filter(r=>r.importNote).length;
  if(noted) parts.push(`${noted} recalculated (see note under the name)`);
  if(data.skipped.length) parts.push(`${data.skipped.length} line${data.skipped.length === 1 ? '' : 's'} skipped — ${data.skipped[0]}`);
  if(changed.length) parts.push(`set ${changed.join(' and ')} from the file name`);
  else if(!data.month_from_file) parts.push(`read as ${monthName(data.wage_month)} wages — if that's wrong, change the wage month and import again`);
  showToast(parts.join('; '), 7000);
});

// ---------- mapping modal ----------
const FIELD_LABELS = {
  uan: 'UAN', name: 'Member name', gross: 'Gross wages', epf: 'EPF wages',
  ncp: 'NCP days (optional)', vpf: 'VPF amount (optional)',
  refund: 'Refund of advances (optional)',
};

function openMappingModal(data){
  const container = document.getElementById('mapping-fields');
  container.innerHTML = '';
  const allFields = [...data.required_fields, ...data.optional_fields];
  allFields.forEach(field=>{
    const row = document.createElement('div');
    row.className = 'mapping-row';
    const options = ['<option value="">— not in file —</option>']
      .concat(data.headers.map(h=>{
        const sel = (data.guessed_mapping[field] === h) ? 'selected' : '';
        return `<option value="${h}" ${sel}>${h}</option>`;
      }));
    row.innerHTML = `
      <label>${FIELD_LABELS[field]}</label>
      <select data-map-field="${field}">${options.join('')}</select>
    `;
    container.appendChild(row);
  });

  const table = document.getElementById('mapping-preview-table');
  const headRow = data.headers.map(h=>`<th class="left">${h}</th>`).join('');
  const bodyRows = data.sample_rows.map(r=>
    `<tr>${data.headers.map(h=>`<td class="left">${r[h] ?? ''}</td>`).join('')}</tr>`
  ).join('');
  table.innerHTML = `<thead><tr>${headRow}</tr></thead><tbody>${bodyRows}</tbody>`;

  document.getElementById('mapping-modal').classList.add('show');
}

document.getElementById('mapping-cancel').addEventListener('click', ()=>{
  document.getElementById('mapping-modal').classList.remove('show');
  pendingUploadFile = null;
});

document.getElementById('mapping-confirm').addEventListener('click', async ()=>{
  const mapping = {};
  document.querySelectorAll('#mapping-fields select').forEach(sel=>{
    mapping[sel.dataset.mapField] = sel.value || null;
  });
  if(!mapping.uan || !mapping.name || !mapping.gross || !mapping.epf){
    showToast('UAN, Name, Gross wages and EPF wages must all be mapped');
    return;
  }
  document.getElementById('mapping-modal').classList.remove('show');
  if(pendingUploadFile){
    await attemptUpload(pendingUploadFile, mapping);
    pendingUploadFile = null;
  }
});

// ---------- generate files ----------
async function downloadGenerated(url, payload, fallbackName){
  let resp;
  try{
    resp = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify(payload),
    });
  }catch(err){
    showToast('Could not reach the server');
    return;
  }
  if(handleNeedsRegistration(resp)) return;
  if(!resp.ok){
    const err = await resp.json().catch(()=>({error:'Generation failed'}));
    showToast(err.error || 'Generation failed');
    return;
  }
  const blob = await resp.blob();
  const disposition = resp.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/);
  const filename = match ? match[1] : fallbackName;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast(`Downloaded ${filename}`);
}

document.getElementById('gen-ecr-btn').addEventListener('click', ()=>{
  const estab_code = document.getElementById('estab-code').value.trim();
  const wage_month = document.getElementById('wage-month').value;
  if(!estab_code || !wage_month){
    showToast('Enter establishment code and wage month first');
    return;
  }
  const badRow = wageRows.find(rowHasIssue);
  if(badRow){
    showToast('Fix the rows highlighted in red (invalid or duplicate UAN, NCP days or VPF) before generating');
    return;
  }
  downloadGenerated('/api/ecr/generate', {estab_code, wage_month, exempt: exemptStatus(), rate: contribRate(), rows: wageRows}, 'ecr.txt');
});

document.getElementById('gen-exit-btn').addEventListener('click', ()=>{
  const estab_code = document.getElementById('estab-code').value.trim();
  const wage_month = document.getElementById('wage-month').value;
  if(!estab_code || !wage_month){
    showToast('Enter establishment code and wage month first');
    return;
  }
  downloadGenerated('/api/exit/generate', {estab_code, wage_month, rows: exitRows}, 'exit.txt');
});

// ---------- arrear register ----------
// File for the portal's "Arrear File Upload": UAN, name, arrear EPF / EPS /
// EDLI wages, EPF (employee), EPS and ER contributions due. Each member's
// arrear is worked out month by month from the wage already paid and the
// revised wage; EPS and EDLI (and EPF when Higher EPF is "No") only count up
// to each month's ceiling. Keep calcArrear() in sync with calc_arrear() in
// app.py.
let arrearRows = [];
const ARREAR_OVR_FIELDS = ['epf', 'eps', 'edli'];

function arrearMonths(){
  const from = document.getElementById('arrear-from').value;
  const till = document.getElementById('arrear-till').value;
  const re = /^(\d{4})-(\d{2})$/;
  const a = re.exec(from || ''), b = re.exec(till || '');
  if(!a || !b || from < EPS_START_MONTH) return [];
  let y = Number(a[1]), m = Number(a[2]);
  const ty = Number(b[1]), tm = Number(b[2]);
  const out = [];
  while((y < ty || (y === ty && m <= tm)) && out.length <= 120){
    out.push(`${y}-${String(m).padStart(2,'0')}`);
    if(m === 12){ y++; m = 1; } else m++;
  }
  return out;
}

function cappedMonthWage(w, month){
  if(month === SPLIT_MONTH){
    return Math.min(w, OLD_CEILING)*SPLIT_BEFORE + Math.min(w, NEW_CEILING)*SPLIT_AFTER;
  }
  return Math.min(w, ceilingFor(month));
}

const overrideValue = v => {
  const s = String(v ?? '').trim();
  return /^\d+(\.\d+)?$/.test(s) ? Math.trunc(Number(s)) : null;
};

function calcArrear(row, months, rate){
  const paid = Number(row.paid)||0, revised = Number(row.revised)||0;
  const mode = higherMode(row);
  const full = (revised - paid) * months.length;
  const perMonth = months.map(m => [m, cappedMonthWage(revised, m) - cappedMonthWage(paid, m)]);
  const capped = perMonth.reduce((s, [, c])=> s + c, 0);
  const epsCapped = perMonth.reduce((s, [m, c])=> s + c*epsFraction(m), 0);
  const w = {
    epf: roundHalfUp(mode === 'N' ? capped : full),
    eps: row.eps === 'N' ? 0 : roundHalfUp(epsCapped),
    edli: roundHalfUp(capped),
  };
  ARREAR_OVR_FIELDS.forEach(k=>{
    const v = overrideValue((row.ovr || {})[k]);
    if(v !== null) w[k] = v;
  });
  const employerW = mode === 'E' ? Math.min(w.epf, roundHalfUp(capped)) : w.epf;
  const r = CONTRIB_RATES[rate] ?? 0.12;
  const ee = roundHalfUp(w.epf * r);
  const eps = roundHalfUp(w.eps * 0.0833);
  return {epfW: w.epf, epsW: w.eps, edliW: w.edli, ee, eps, er: roundHalfUp(employerW * r) - eps};
}

// Keep in sync with arrear_row_issue() in app.py.
function arrearRowIssue(row){
  const paid = Number(row.paid), revised = Number(row.revised);
  if(!isValidUAN(row.uan)) return 'not 12 digits';
  if(isNaN(paid) || isNaN(revised)) return 'wages must be numbers';
  if(paid < 0 || revised < 0) return 'wages cannot be negative';
  if(revised < paid) return 'revised wage is less than the wage paid';
  for(const k of ARREAR_OVR_FIELDS){
    const v = (row.ovr || {})[k];
    if(v !== undefined && v !== '' && overrideValue(v) === null) return `arrear ${k.toUpperCase()} wages must be a whole number`;
  }
  const uan = String(row.uan).trim();
  const dupes = arrearRows.filter(r => r !== row && String(r.uan).trim() === uan).length;
  return dupes ? 'duplicate UAN' : '';
}

function renderArrearTable(){
  const tbody = document.getElementById('arrear-tbody');
  const months = arrearMonths();
  const rate = document.getElementById('arrear-rate').value;
  const tot = {epfW:0, epsW:0, edliW:0, ee:0, eps:0, er:0};
  // Exempted schemes show 0, as in the arrear file: no EPF EE/ER shares, no EDLI wages.
  const [epfEx, edliEx] = [exemptStatus()[0] === 'E', exemptStatus()[2] === 'E'];
  const z = (ex, v) => fmt(ex ? 0 : v);
  tbody.innerHTML = '';
  arrearRows.forEach((row, i)=>{
    const c = calcArrear(row, months, rate);
    Object.keys(tot).forEach(k => tot[k] += c[k]);
    const issue = arrearRowIssue(row);
    const ovr = row.ovr || {};
    const yn = (val, opts) => opts.map(([v,l])=>`<option value="${v}" ${val===v?'selected':''}>${l}</option>`).join('');
    const ovrCell = (k, val) => `<td class="editable input-box${overrideValue(ovr[k]) !== null ? ' override' : ''}" contenteditable="true" inputmode="numeric" data-afield="ovr-${k}" data-i="${i}">${fmt(val)}</td>`;
    const tr = document.createElement('tr');
    if(issue) tr.classList.add('issue-row');
    tr.innerHTML = `
      <td class="rownum">${i+1}</td>
      <td class="left editable" contenteditable="true" data-afield="uan" data-i="${i}" data-note="${escapeHtml(issue)}">${escapeHtml(row.uan)}</td>
      <td class="left editable" contenteditable="true" data-afield="name" data-i="${i}">${escapeHtml(row.name)}</td>
      <td class="editable input-box" contenteditable="true" inputmode="decimal" data-afield="paid" data-i="${i}">${escapeHtml(row.paid)}</td>
      <td class="editable input-box" contenteditable="true" inputmode="decimal" data-afield="revised" data-i="${i}">${escapeHtml(row.revised)}</td>
      <td><select class="cell-select" data-asel="eps" data-i="${i}">${yn(row.eps || 'Y', [['Y','Yes'],['N','No']])}</select></td>
      <td><select class="cell-select" data-asel="higher" data-i="${i}">${yn(higherMode(row), Object.entries(HIGHER_MODES))}</select></td>
      ${ovrCell('epf', c.epfW)}
      ${ovrCell('eps', c.epsW)}
      ${edliEx ? '<td class="calc">0</td>' : ovrCell('edli', c.edliW)}
      <td class="calc">${z(epfEx, c.ee)}</td>
      <td class="calc">${fmt(c.eps)}</td>
      <td class="calc">${z(epfEx, c.er)}</td>
      <td class="delete-cell"><button class="del-btn" data-adel="${i}">×</button></td>
    `;
    tbody.appendChild(tr);
  });
  document.getElementById('arrear-tfoot').innerHTML = arrearRows.length ? `
    <tr><td></td><td class="left" colspan="6">Total (${arrearRows.length} member${arrearRows.length === 1 ? '' : 's'})</td>
    <td>${fmt(tot.epfW)}</td><td>${fmt(tot.epsW)}</td><td>${z(edliEx, tot.edliW)}</td>
    <td>${z(epfEx, tot.ee)}</td><td>${fmt(tot.eps)}</td><td>${z(epfEx, tot.er)}</td><td></td></tr>` : '';
  document.getElementById('arrear-count').textContent = `${arrearRows.length} entries`;
  document.getElementById('arrear-months').textContent = months.length
    ? `${months.length} month${months.length === 1 ? '' : 's'}` : 'choose From and Till';
  const code = (document.getElementById('estab-code').value.trim() || 'ESTABCODE').replace(/[^A-Za-z0-9]/g, '').slice(0, 15);
  const [f, t] = [document.getElementById('arrear-from').value, document.getElementById('arrear-till').value];
  document.getElementById('fname-arrear').textContent =
    f && t ? `${code}ARR${f.replace('-','')}${t.replace('-','')}.txt` : '';
  if(currentTab === 'arrear') renderStub();

  tbody.querySelectorAll('[data-afield]').forEach(cell=>{
    cell.addEventListener('focus', ()=>{
      // Amount cells open blank for typing, as in the wage register.
      if(['paid','revised'].includes(cell.dataset.afield) || cell.dataset.afield.startsWith('ovr-')) cell.textContent = '';
    });
    cell.addEventListener('blur', onArrearEdit);
  });
  tbody.querySelectorAll('[data-asel]').forEach(sel=>{
    sel.addEventListener('change', ()=>{
      arrearRows[Number(sel.dataset.i)][sel.dataset.asel] = sel.value;
      renderArrearTable();
    });
  });
  tbody.querySelectorAll('[data-adel]').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      arrearRows.splice(Number(btn.dataset.adel), 1);
      renderArrearTable();
    });
  });
}

function onArrearEdit(e){
  const row = arrearRows[Number(e.target.dataset.i)];
  const field = e.target.dataset.afield;
  const note = e.target.querySelector('.issue-note');
  const val = e.target.textContent.replace(note ? note.textContent : '', '').trim().replace(/,/g, '');
  if(field.startsWith('ovr-')){
    const k = field.slice(4);
    row.ovr = row.ovr || {};
    // A cleared cell goes back to the calculated figure; a typed figure
    // overrides it only if it differs from the calculation.
    delete row.ovr[k];
    if(val !== ''){
      const calcVal = calcArrear(row, arrearMonths(), document.getElementById('arrear-rate').value)[`${k}W`];
      if(overrideValue(val) !== calcVal) row.ovr[k] = val;
    }
  }else if(['paid','revised'].includes(field)){
    if(val !== '') row[field] = isNaN(Number(val)) ? val : Number(val);
  }else{
    row[field] = val;
  }
  // Re-rendering replaces every cell; put focus back on the cell that
  // Tab / click was moving to.
  const next = e.relatedTarget;
  const sel = next && next.dataset && next.dataset.i !== undefined
    ? (next.dataset.afield ? `[data-afield="${next.dataset.afield}"][data-i="${next.dataset.i}"]`
      : next.dataset.asel ? `[data-asel="${next.dataset.asel}"][data-i="${next.dataset.i}"]` : null)
    : null;
  renderArrearTable();
  const target = sel && document.querySelector(`#arrear-tbody ${sel}`);
  if(target) target.focus();
}

['arrear-from', 'arrear-till', 'arrear-rate'].forEach(id=>{
  document.getElementById(id).addEventListener('input', renderArrearTable);
  document.getElementById(id).addEventListener('change', renderArrearTable);
});
document.getElementById('estab-code').addEventListener('input', renderArrearTable);
document.getElementById('add-arrear-btn').addEventListener('click', ()=>{
  arrearRows.push({uan:'', name:'New member', paid:0, revised:0, eps:'Y', higher:'N', ovr:{}});
  renderArrearTable();
});
document.getElementById('arrear-clear-btn').addEventListener('click', ()=>{
  if(!arrearRows.length){ showToast('Nothing to clear'); return; }
  if(!confirm(`Clear all ${arrearRows.length} arrear row${arrearRows.length === 1 ? '' : 's'}? This cannot be undone.`)) return;
  arrearRows = [];
  renderArrearTable();
});

const arrearUploadInput = document.getElementById('arrear-upload-input');
document.getElementById('arrear-upload-btn').addEventListener('click', ()=> arrearUploadInput.click());
arrearUploadInput.addEventListener('change', async ()=>{
  const file = arrearUploadInput.files[0];
  arrearUploadInput.value = '';
  if(!file) return;
  const formData = new FormData();
  formData.append('file', file);
  let resp;
  try{
    resp = await fetch('/api/arrear/upload', {method:'POST', body: formData});
  }catch(err){
    showToast('Upload failed — could not reach the server');
    return;
  }
  if(handleNeedsRegistration(resp)) return;
  const data = await resp.json().catch(()=>({error:'Upload failed'}));
  if(!resp.ok){ showToast(data.error || 'Upload failed', 6000); return; }
  arrearRows.push(...data.rows.map(r=>({
    uan: r.uan, name: r.name,
    paid: isNaN(Number(r.paid)) ? r.paid : Number(r.paid),
    revised: isNaN(Number(r.revised)) ? r.revised : Number(r.revised),
    eps: r.eps, higher: r.higher, ovr: r.ovr || {},
  })));
  renderArrearTable();
  const bad = arrearRows.filter(arrearRowIssue).length;
  showToast(`Imported ${data.rows.length} row${data.rows.length === 1 ? '' : 's'}` + (bad ? ` — ${bad} need a look (highlighted in red)` : ''), 4000);
});

document.getElementById('gen-arrear-btn').addEventListener('click', ()=>{
  const estab_code = document.getElementById('estab-code').value.trim();
  const from_month = document.getElementById('arrear-from').value;
  const till_month = document.getElementById('arrear-till').value;
  if(!estab_code){ showToast('Enter the establishment code first'); return; }
  if(!arrearMonths().length){ showToast('Choose the arrear From and Till months (From must not be after Till)'); return; }
  if(!arrearRows.length){ showToast('Add at least one member to the arrear register'); return; }
  if(arrearRows.some(arrearRowIssue)){ showToast('Fix the rows highlighted in red before generating'); return; }
  downloadGenerated('/api/arrear/generate', {
    estab_code, from_month, till_month,
    rate: document.getElementById('arrear-rate').value,
    exempt: exemptStatus(),
    rows: arrearRows,
  }, 'arrear.txt');
});

// ---------- POHW arrear register ----------
// Pension on higher wages: file for the portal's POHW Arrear File Upload.
// Per the POHW help file every field is 0 except the arrear EPS share,
// which must be more than 0. Keep pohwIssue() in sync with
// pohw_amount_issue() in app.py.
let pohwRows = [];

function pohwIssue(row){
  if(!isValidUAN(row.uan)) return 'not 12 digits';
  const s = String(row.eps_share ?? '').trim().replace(/,/g, '');
  if(!/^\d+(\.0+)?$/.test(s)) return 'EPS share must be a whole number of rupees';
  if(Number(s) <= 0) return 'EPS share must be more than 0';
  const uan = String(row.uan).trim();
  return pohwRows.some(r => r !== row && String(r.uan).trim() === uan) ? 'duplicate UAN' : '';
}

function renderPohwTable(){
  const tbody = document.getElementById('pohw-tbody');
  tbody.innerHTML = '';
  let total = 0;
  pohwRows.forEach((row, i)=>{
    const issue = pohwIssue(row);
    total += Number(String(row.eps_share).replace(/,/g, '')) || 0;
    const tr = document.createElement('tr');
    if(issue) tr.classList.add('issue-row');
    tr.innerHTML = `
      <td class="rownum">${i+1}</td>
      <td class="left editable" contenteditable="true" data-pfield="uan" data-i="${i}" data-note="${escapeHtml(issue)}">${escapeHtml(row.uan)}</td>
      <td class="left editable" contenteditable="true" data-pfield="name" data-i="${i}">${escapeHtml(row.name)}</td>
      <td class="editable input-box" contenteditable="true" inputmode="numeric" data-pfield="eps_share" data-i="${i}">${escapeHtml(row.eps_share)}</td>
      <td class="delete-cell"><button class="del-btn" data-pdel="${i}">×</button></td>
    `;
    tbody.appendChild(tr);
  });
  document.getElementById('pohw-tfoot').innerHTML = pohwRows.length
    ? `<tr><td></td><td class="left" colspan="2">Total (${pohwRows.length} member${pohwRows.length === 1 ? '' : 's'})</td><td>${fmt(total)}</td><td></td></tr>` : '';
  document.getElementById('pohw-count').textContent = `${pohwRows.length} entries`;
  const code = (document.getElementById('estab-code').value.trim() || 'ESTABCODE').replace(/[^A-Za-z0-9]/g, '').slice(0, 15);
  const month = wageMonth();
  document.getElementById('fname-pohw').textContent = month ? `${code}POHW${month.replace('-','')}.txt` : '';
  if(currentTab === 'pohw') renderStub();

  tbody.querySelectorAll('[data-pfield]').forEach(cell=>{
    if(cell.dataset.pfield === 'eps_share') cell.addEventListener('focus', ()=>{ cell.textContent = ''; });
    cell.addEventListener('blur', e=>{
      const row = pohwRows[Number(cell.dataset.i)];
      const note = cell.querySelector('.issue-note');
      const val = cell.textContent.replace(note ? note.textContent : '', '').trim();
      // An amount cell left blank keeps its previous value.
      if(!(cell.dataset.pfield === 'eps_share' && val === '')) row[cell.dataset.pfield] = val.replace(/,/g, cell.dataset.pfield === 'eps_share' ? '' : ',');
      const next = e.relatedTarget;
      const sel = next && next.dataset && next.dataset.pfield ? `[data-pfield="${next.dataset.pfield}"][data-i="${next.dataset.i}"]` : null;
      renderPohwTable();
      const target = sel && document.querySelector(`#pohw-tbody ${sel}`);
      if(target) target.focus();
    });
  });
  tbody.querySelectorAll('[data-pdel]').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      pohwRows.splice(Number(btn.dataset.pdel), 1);
      renderPohwTable();
    });
  });
}

document.getElementById('estab-code').addEventListener('input', renderPohwTable);
document.getElementById('wage-month').addEventListener('input', renderPohwTable);
document.getElementById('add-pohw-btn').addEventListener('click', ()=>{
  pohwRows.push({uan:'', name:'New member', eps_share:''});
  renderPohwTable();
});
document.getElementById('pohw-clear-btn').addEventListener('click', ()=>{
  if(!pohwRows.length){ showToast('Nothing to clear'); return; }
  if(!confirm(`Clear all ${pohwRows.length} POHW row${pohwRows.length === 1 ? '' : 's'}? This cannot be undone.`)) return;
  pohwRows = [];
  renderPohwTable();
});

const pohwUploadInput = document.getElementById('pohw-upload-input');
document.getElementById('pohw-upload-btn').addEventListener('click', ()=> pohwUploadInput.click());
pohwUploadInput.addEventListener('change', async ()=>{
  const file = pohwUploadInput.files[0];
  pohwUploadInput.value = '';
  if(!file) return;
  const formData = new FormData();
  formData.append('file', file);
  let resp;
  try{
    resp = await fetch('/api/pohw/upload', {method:'POST', body: formData});
  }catch(err){
    showToast('Upload failed — could not reach the server');
    return;
  }
  if(handleNeedsRegistration(resp)) return;
  const data = await resp.json().catch(()=>({error:'Upload failed'}));
  if(!resp.ok){ showToast(data.error || 'Upload failed', 6000); return; }
  pohwRows.push(...data.rows.map(r=>({uan: r.uan, name: r.name, eps_share: r.eps_share})));
  renderPohwTable();
  const bad = pohwRows.filter(pohwIssue).length;
  showToast(`Imported ${data.rows.length} row${data.rows.length === 1 ? '' : 's'}` + (bad ? ` — ${bad} need a look (highlighted in red)` : ''), 4000);
});

document.getElementById('gen-pohw-btn').addEventListener('click', ()=>{
  const estab_code = document.getElementById('estab-code').value.trim();
  const wage_month = wageMonth();
  if(!estab_code || !wage_month){ showToast('Enter establishment code and wage month first'); return; }
  if(!pohwRows.length){ showToast('Add at least one member to the POHW arrear register'); return; }
  if(pohwRows.some(pohwIssue)){ showToast('Fix the rows highlighted in red before generating'); return; }
  downloadGenerated('/api/pohw/generate', {estab_code, wage_month, rows: pohwRows}, 'pohw.txt');
});

// ---------- part payment register ----------
// Contribution file for a part payment (portal Contribution help file):
// UAN#~#NAME#~#EE EPF#~#ER EPS#~#ER EPF#~#REFUND. Amounts are what is being
// paid now, in whole rupees. Keep partAmountIssue() in sync with
// part_amount_issue() in app.py.
let partRows = [];
const PART_AMOUNTS = ['ee', 'eps', 'er', 'refund'];
const PART_LABELS = {ee: 'Employee EPF', eps: 'Employer EPS', er: 'Employer EPF', refund: 'Refund'};
const partNum = v => Number(String(v ?? '').trim().replace(/,/g, '')) || 0;

function partAmountIssue(v){
  const s = String(v ?? '').trim().replace(/,/g, '');
  return s === '' || /^\d+(\.0+)?$/.test(s) ? '' : 'whole rupees, 0 or more';
}

function partRowIssue(row){
  if(!isValidUAN(row.uan)) return 'not 12 digits';
  if(!String(row.name ?? '').trim()) return 'name missing';
  for(const k of PART_AMOUNTS){
    if(partAmountIssue(row[k])) return `${PART_LABELS[k]}: whole rupees, 0 or more`;
  }
  if(PART_AMOUNTS.every(k => partNum(row[k]) === 0)) return 'every amount is 0';
  const uan = String(row.uan).trim();
  return partRows.some(r => r !== row && String(r.uan).trim() === uan) ? 'duplicate UAN' : '';
}

function partTotals(){
  const t = {ee:0, eps:0, er:0, refund:0};
  partRows.forEach(r => PART_AMOUNTS.forEach(k => { t[k] += partNum(r[k]); }));
  return t;
}

function renderPartTable(){
  const tbody = document.getElementById('part-tbody');
  tbody.innerHTML = '';
  partRows.forEach((row, i)=>{
    const issue = partRowIssue(row);
    const tr = document.createElement('tr');
    if(issue) tr.classList.add('issue-row');
    const amt = k => `<td class="editable input-box" contenteditable="true" inputmode="numeric" data-tfield="${k}" data-i="${i}">${escapeHtml(row[k] ?? 0)}</td>`;
    tr.innerHTML = `
      <td class="rownum">${i+1}</td>
      <td class="left editable" contenteditable="true" data-tfield="uan" data-i="${i}" data-note="${escapeHtml(issue)}">${escapeHtml(row.uan)}</td>
      <td class="left editable" contenteditable="true" data-tfield="name" data-i="${i}">${escapeHtml(row.name)}</td>
      ${PART_AMOUNTS.map(amt).join('')}
      <td class="delete-cell"><button class="del-btn" data-tdel="${i}">×</button></td>
    `;
    tbody.appendChild(tr);
  });
  const t = partTotals();
  document.getElementById('part-tfoot').innerHTML = partRows.length
    ? `<tr><td></td><td class="left" colspan="2">Total (${partRows.length} member${partRows.length === 1 ? '' : 's'})</td>${PART_AMOUNTS.map(k=>`<td>${fmt(t[k])}</td>`).join('')}<td></td></tr>` : '';
  document.getElementById('part-count').textContent = `${partRows.length} entries`;
  const code = (document.getElementById('estab-code').value.trim() || 'ESTABCODE').replace(/[^A-Za-z0-9]/g, '').slice(0, 15);
  const month = wageMonth();
  document.getElementById('fname-part').textContent = month ? `${code}PART${month.replace('-','')}.txt` : '';
  if(currentTab === 'part') renderStub();

  tbody.querySelectorAll('[data-tfield]').forEach(cell=>{
    const isAmt = PART_AMOUNTS.includes(cell.dataset.tfield);
    if(isAmt) cell.addEventListener('focus', ()=>{ cell.textContent = ''; });
    cell.addEventListener('blur', e=>{
      const row = partRows[Number(cell.dataset.i)];
      const note = cell.querySelector('.issue-note');
      const val = cell.textContent.replace(note ? note.textContent : '', '').trim();
      // An amount cell left blank keeps its previous value.
      if(!(isAmt && val === '')) row[cell.dataset.tfield] = isAmt ? val.replace(/,/g, '') : val;
      const next = e.relatedTarget;
      const sel = next && next.dataset && next.dataset.tfield ? `[data-tfield="${next.dataset.tfield}"][data-i="${next.dataset.i}"]` : null;
      renderPartTable();
      const target = sel && document.querySelector(`#part-tbody ${sel}`);
      if(target) target.focus();
    });
  });
  tbody.querySelectorAll('[data-tdel]').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      partRows.splice(Number(btn.dataset.tdel), 1);
      renderPartTable();
    });
  });
}

document.getElementById('estab-code').addEventListener('input', renderPartTable);
document.getElementById('wage-month').addEventListener('input', renderPartTable);
document.getElementById('add-part-btn').addEventListener('click', ()=>{
  partRows.push({uan:'', name:'New member', ee:0, eps:0, er:0, refund:0});
  renderPartTable();
});
document.getElementById('part-clear-btn').addEventListener('click', ()=>{
  if(!partRows.length){ showToast('Nothing to clear'); return; }
  if(!confirm(`Clear all ${partRows.length} part payment row${partRows.length === 1 ? '' : 's'}? This cannot be undone.`)) return;
  partRows = [];
  renderPartTable();
});
// Copies the full month's figures from the Wage Register (as in the ECR,
// so an exempted EPF gives 0 EE / ER shares). Replaces the part payment rows.
document.getElementById('part-fill-btn').addEventListener('click', ()=>{
  if(!wageRows.length){ showToast('The Wage Register is empty'); return; }
  if(partRows.length && !confirm(`Replace the ${partRows.length} part payment row${partRows.length === 1 ? '' : 's'} with the ${wageRows.length} member${wageRows.length === 1 ? '' : 's'} from the Wage Register?`)) return;
  const epfEx = exemptStatus()[0] === 'E';
  partRows = wageRows.map(r=>{
    const c = calc(r);
    return {uan: String(r.uan ?? '').trim(), name: String(r.name ?? '').trim(),
      ee: epfEx ? 0 : c.epfContri, eps: c.epsContri, er: epfEx ? 0 : c.diff, refund: roundHalfUp(Number(r.refund)||0)};
  });
  renderPartTable();
  showToast(`Copied ${partRows.length} member${partRows.length === 1 ? '' : 's'} — change the amounts to the part being paid`, 4000);
});

const partUploadInput = document.getElementById('part-upload-input');
document.getElementById('part-upload-btn').addEventListener('click', ()=> partUploadInput.click());
partUploadInput.addEventListener('change', async ()=>{
  const file = partUploadInput.files[0];
  partUploadInput.value = '';
  if(!file) return;
  const formData = new FormData();
  formData.append('file', file);
  let resp;
  try{
    resp = await fetch('/api/part/upload', {method:'POST', body: formData});
  }catch(err){
    showToast('Upload failed — could not reach the server');
    return;
  }
  if(handleNeedsRegistration(resp)) return;
  const data = await resp.json().catch(()=>({error:'Upload failed'}));
  if(!resp.ok){ showToast(data.error || 'Upload failed', 6000); return; }
  partRows.push(...data.rows.map(r=>({uan: r.uan, name: r.name, ee: r.ee, eps: r.eps, er: r.er, refund: r.refund})));
  renderPartTable();
  const bad = partRows.filter(partRowIssue).length;
  showToast(`Imported ${data.rows.length} row${data.rows.length === 1 ? '' : 's'}` + (bad ? ` — ${bad} need a look (highlighted in red)` : ''), 4000);
});

document.getElementById('gen-part-btn').addEventListener('click', ()=>{
  const estab_code = document.getElementById('estab-code').value.trim();
  const wage_month = wageMonth();
  if(!estab_code || !wage_month){ showToast('Enter establishment code and wage month first'); return; }
  if(!partRows.length){ showToast('Add at least one member to the part payment register'); return; }
  if(partRows.some(partRowIssue)){ showToast('Fix the rows highlighted in red before generating'); return; }
  downloadGenerated('/api/part/generate', {estab_code, wage_month, rows: partRows}, 'part.txt');
});

// ---------- member history ----------
// Past ECR text files combined into one record per member (POST /api/history,
// nothing stored). Figures are as filed. Flags look only at the months loaded.
let hist = null;          // last /api/history result
let histUan = null;       // member shown in the ledger, or null for the list
let histFiles = [];       // files kept for the "which month?" round trip
const HIST_SUM = ['epf_wages', 'eps_wages', 'edli_wages', 'epf_contri', 'eps_contri', 'diff', 'ncp'];
const histFy = m => { const [y, mo] = m.split('-').map(Number); const s = mo >= 4 ? y : y - 1; return `FY ${s}-${String(s + 1).slice(2)}`; };
const histMon = m => new Date(m + '-01').toLocaleString('en-IN', {month: 'short', year: 'numeric'});
const histSum = es => Object.fromEntries(HIST_SUM.map(k => [k, es.reduce((s, e)=> s + (Number(e[k]) || 0), 0)]));

// Per-member checks, limited to the months actually loaded.
function histInfo(m){
  const es = m.entries, filed = new Set(es.map(e=>e.month));
  const first = es[0].month, last = es[es.length - 1].month;
  const gaps = hist.months.filter(x => x > first && x < last && !filed.has(x));
  // A wage change counts only between months with no NCP days, so absence is not mistaken for a revision.
  const changes = es.filter((e, i)=> i && e.month !== es[i-1].month && e.ncp === 0 && es[i-1].ncp === 0
    && e.epf_wages !== es[i-1].epf_wages).length;
  const epsEs = es.filter(e => e.eps_contri > 0);
  const epsMonths = Math.max(epsEs.length - histSum(epsEs).ncp / 30, 0);
  return {first, last, gaps, changes, epsMonths, tot: histSum(es)};
}

const histServiceText = months => {
  const whole = Math.floor(months + 1e-9);
  return `${Math.floor(whole / 12)} yr ${whole % 12} mo`;
};

function renderHistory(){
  const thead = document.getElementById('hist-thead'), tbody = document.getElementById('hist-tbody'),
        tfoot = document.getElementById('hist-tfoot');
  const loaded = !!hist;
  document.getElementById('hist-csv-btn').disabled = !loaded;
  document.getElementById('hist-clear-btn').disabled = !loaded;
  document.getElementById('hist-search').hidden = !loaded || !!histUan;
  document.getElementById('hist-member-head').hidden = !histUan;
  thead.innerHTML = tbody.innerHTML = tfoot.innerHTML = '';
  if(!loaded){
    document.getElementById('hist-title').textContent = 'Member History';
    document.getElementById('hist-count').textContent = 'No files loaded';
    return;
  }
  const span = `${histMon(hist.months[0])} to ${histMon(hist.months[hist.months.length - 1])}`;
  document.getElementById('hist-count').textContent =
    `${hist.members.length} member${hist.members.length === 1 ? '' : 's'} · ${hist.files.length} file${hist.files.length === 1 ? '' : 's'} · ${span}`;
  if(histUan) return renderHistoryMember(hist.members.find(m => m.uan === histUan));

  document.getElementById('hist-title').textContent = 'Member History';
  thead.innerHTML = `<tr><th class="left">#</th><th class="left">UAN</th><th class="left">Member name</th>
    <th>From</th><th>To</th><th>Months</th><th>EPF wages</th><th>EE share</th><th>EPS</th><th>ER diff</th>
    <th>NCP days</th><th title="Approximate EPS service in the loaded months: months with EPS, less NCP days">EPS service</th><th class="left">Checks</th></tr>`;
  const q = document.getElementById('hist-search').value.trim().toUpperCase();
  const shown = hist.members.filter(m => !q || m.uan.includes(q) || m.name.toUpperCase().includes(q));
  shown.forEach((m, i)=>{
    const h = histInfo(m);
    const checks = [h.gaps.length ? `${h.gaps.length} month${h.gaps.length === 1 ? '' : 's'} missing` : '',
                    h.changes ? `${h.changes} wage change${h.changes === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    const tr = document.createElement('tr');
    tr.className = 'hist-member-row';
    tr.tabIndex = 0;
    tr.title = 'Show this member month by month';
    tr.innerHTML = `<td class="rownum">${i + 1}</td><td class="left">${escapeHtml(m.uan)}</td><td class="left">${escapeHtml(m.name)}</td>
      <td>${histMon(h.first)}</td><td>${histMon(h.last)}</td><td>${m.entries.length}</td>
      <td>${fmt(h.tot.epf_wages)}</td><td>${fmt(h.tot.epf_contri)}</td><td>${fmt(h.tot.eps_contri)}</td><td>${fmt(h.tot.diff)}</td>
      <td>${fmt(h.tot.ncp)}</td><td>${h.epsMonths ? histServiceText(h.epsMonths) : '—'}</td>
      <td class="left hist-flag">${checks}</td>`;
    const open = ()=>{ histUan = m.uan; renderHistory(); };
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', e => { if(e.key === 'Enter') open(); });
    tbody.appendChild(tr);
  });
  const t = histSum(shown.flatMap(m => m.entries));
  tfoot.innerHTML = shown.length ? `<tr class="hist-total"><td></td><td class="left" colspan="5">Total (${shown.length} member${shown.length === 1 ? '' : 's'})</td>
    <td>${fmt(t.epf_wages)}</td><td>${fmt(t.epf_contri)}</td><td>${fmt(t.eps_contri)}</td><td>${fmt(t.diff)}</td><td>${fmt(t.ncp)}</td><td></td><td></td></tr>` : '';
}

const histCells = (label, s, cls = '') => `<tr class="${cls}"><td class="left">${label}</td><td>${fmt(s.epf_wages)}</td><td>${fmt(s.eps_wages)}</td>
  <td>${fmt(s.edli_wages)}</td><td>${fmt(s.epf_contri)}</td><td>${fmt(s.eps_contri)}</td><td>${fmt(s.diff)}</td><td>${fmt(s.ncp)}</td></tr>`;

// One member: every loaded month from first to last, with gaps shown, a subtotal per
// financial year (April-March) and a grand total.
function histLedgerRows(m){
  const h = histInfo(m), rows = [];
  const months = hist.months.filter(x => x >= h.first && x <= h.last);
  let fy = null, fyEntries = [], prev = null;
  const closeFy = ()=>{ if(fy) rows.push({sub: `${fy} total`, s: histSum(fyEntries)}); };
  months.forEach(month=>{
    if(histFy(month) !== fy){ closeFy(); fy = histFy(month); fyEntries = []; }
    const es = m.entries.filter(e => e.month === month);
    if(!es.length) rows.push({gap: month});
    es.forEach(e=>{
      const change = prev && prev.month !== e.month && e.ncp === 0 && prev.ncp === 0 && e.epf_wages !== prev.epf_wages
        ? (e.epf_wages > prev.epf_wages ? 'up' : 'down') : '';
      rows.push({e, change});
      fyEntries.push(e);
      prev = e;
    });
  });
  closeFy();
  return {h, rows};
}

function renderHistoryMember(m){
  if(!m){ histUan = null; return renderHistory(); }
  const {h, rows} = histLedgerRows(m);
  document.getElementById('hist-title').textContent = `${m.name} · UAN ${m.uan}`;
  document.getElementById('hist-flags').innerHTML = [
    `${histMon(h.first)} to ${histMon(h.last)}: ${m.entries.length} month${m.entries.length === 1 ? '' : 's'} filed`,
    `NCP days ${fmt(h.tot.ncp)}`,
    h.epsMonths ? `EPS service about ${histServiceText(h.epsMonths)} in these months (10 years needed for pension)` : 'No EPS contribution in these months',
    h.gaps.length ? `<span class="hist-flag">Not in the ECR for ${h.gaps.map(histMon).join(', ')}</span>` : '',
  ].filter(Boolean).join(' · ');
  document.getElementById('hist-thead').innerHTML = `<tr><th class="left">Month</th><th>EPF wages</th><th>EPS wages</th>
    <th>EDLI wages</th><th>EE share</th><th>EPS</th><th>ER diff</th><th>NCP days</th></tr>`;
  document.getElementById('hist-tbody').innerHTML = rows.map(r=>{
    if(r.gap) return `<tr class="hist-gap"><td class="left">${histMon(r.gap)}</td><td colspan="7" class="left">not in the ECR for this month</td></tr>`;
    if(r.sub) return histCells(r.sub, r.s, 'hist-sub');
    const e = r.e, mark = r.change === 'up' ? ' <span class="hist-up" title="EPF wages rose">▲</span>'
      : r.change === 'down' ? ' <span class="hist-down" title="EPF wages fell">▼</span>' : '';
    return `<tr><td class="left">${histMon(e.month)}</td><td>${fmt(e.epf_wages)}${mark}</td><td>${fmt(e.eps_wages)}</td>
      <td>${fmt(e.edli_wages)}</td><td>${fmt(e.epf_contri)}</td><td>${fmt(e.eps_contri)}</td><td>${fmt(e.diff)}</td><td>${fmt(e.ncp)}</td></tr>`;
  }).join('');
  document.getElementById('hist-tfoot').innerHTML = histCells('Total, all months', h.tot, 'hist-total');
}

async function loadHistory(files, months = {}){
  const formData = new FormData();
  files.forEach(f => formData.append('files', f));
  formData.append('months', JSON.stringify(months));
  let resp;
  try{
    resp = await fetch('/api/history', {method: 'POST', body: formData});
  }catch(err){
    showToast('Could not reach the server');
    return;
  }
  if(handleNeedsRegistration(resp)) return;
  if(resp.status === 413){ showToast('Too much data in one go: choose fewer files', 4000); return; }
  const data = await resp.json().catch(()=>({error: 'Could not read the files'}));
  if(!resp.ok){ showToast(data.error || 'Could not read the files', 4000); return; }
  const box = document.getElementById('hist-months');
  if(data.status === 'needs_months'){
    histFiles = files;
    document.getElementById('hist-months-list').innerHTML = data.need_month.map((name, i)=>
      `<label>${escapeHtml(name)} <input type="month" data-hist-file="${i}" value="${escapeHtml(months[name] || '')}" /></label>`).join('');
    document.querySelectorAll('[data-hist-file]').forEach(inp => { inp.dataset.name = data.need_month[Number(inp.dataset.histFile)]; });
    box.hidden = false;
    return;
  }
  box.hidden = true;
  histFiles = [];
  hist = data;
  histUan = null;
  renderHistory();
  if(data.problems.length) showToast(`Loaded, but ${data.problems.length} line${data.problems.length === 1 ? ' was' : 's were'} skipped: ${data.problems[0]}`, 5000);
  else showToast(`Loaded ${data.files.length} file${data.files.length === 1 ? '' : 's'}`);
}

const histInput = document.getElementById('hist-input');
document.getElementById('hist-load-btn').addEventListener('click', ()=> histInput.click());
histInput.addEventListener('change', ()=>{
  const files = [...histInput.files];
  histInput.value = '';
  if(files.length) loadHistory(files);
});
document.getElementById('hist-months-btn').addEventListener('click', ()=>{
  const months = {};
  document.querySelectorAll('[data-hist-file]').forEach(inp => { if(inp.value) months[inp.dataset.name] = inp.value; });
  loadHistory(histFiles, months);
});
document.getElementById('hist-search').addEventListener('input', renderHistory);
document.getElementById('hist-back-btn').addEventListener('click', ()=>{ histUan = null; renderHistory(); });
document.getElementById('hist-clear-btn').addEventListener('click', ()=>{
  hist = null; histUan = null; histFiles = [];
  document.getElementById('hist-search').value = '';
  document.getElementById('hist-months').hidden = true;
  renderHistory();
});

// CSV (opens in Excel): the member list, or the open member's ledger.
const csvCell = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
document.getElementById('hist-csv-btn').addEventListener('click', ()=>{
  if(!hist) return;
  let lines, name;
  if(histUan){
    const m = hist.members.find(x => x.uan === histUan);
    const {rows} = histLedgerRows(m);
    lines = [['Month', 'EPF wages', 'EPS wages', 'EDLI wages', 'EE share', 'EPS', 'ER diff', 'NCP days']];
    rows.forEach(r=>{
      if(r.gap) lines.push([histMon(r.gap), 'not in the ECR', '', '', '', '', '', '']);
      else{
        const s = r.sub ? r.s : r.e;
        lines.push([r.sub || histMon(r.e.month), ...HIST_SUM.map(k => s[k])]);
      }
    });
    lines.push(['Total, all months', ...HIST_SUM.map(k => histInfo(m).tot[k])]);
    name = `member_history_${m.uan}.csv`;
  }else{
    lines = [['UAN', 'Member name', 'From', 'To', 'Months', 'EPF wages', 'EE share', 'EPS', 'ER diff', 'NCP days', 'Months missing', 'Wage changes']];
    hist.members.forEach(m=>{
      const h = histInfo(m);
      lines.push([m.uan, m.name, h.first, h.last, m.entries.length, h.tot.epf_wages, h.tot.epf_contri,
                  h.tot.eps_contri, h.tot.diff, h.tot.ncp, h.gaps.join(' '), h.changes]);
    });
    name = 'member_history.csv';
  }
  const blob = new Blob(['﻿' + lines.map(r => r.map(csvCell).join(',')).join('\r\n')], {type: 'text/csv'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast(`Downloaded ${name}`);
});

// ---------- init ----------
// Default wage month: the month before the current one (ECRs are filed for
// the previous month's wages).
{
  const d = new Date();
  const prev = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  const prevMonth = `${prev.getFullYear()}-${String(prev.getMonth()+1).padStart(2,'0')}`;
  document.getElementById('wage-month').value = prevMonth;
  // Arrear period defaults to that month too; change both as needed.
  document.getElementById('arrear-from').value = prevMonth;
  document.getElementById('arrear-till').value = prevMonth;
}
renderWageTable();
renderExitTable();
renderStub();
renderArrearTable();
renderPohwTable();
renderPartTable();
renderHistory();

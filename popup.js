const $ = id => document.getElementById(id);
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const store = {
  get: k => new Promise(r => chrome.storage.local.get([k], d => r(d[k]))),
  set: (k, v) => new Promise(r => chrome.storage.local.set({ [k]: v }, r))
};
const DEFAULT_KW = [
  'subject name',
  'subject name photo',
  'subject name meme',
  'subject name funny edit',
  'subject name photoshop edit',
  'subject name ai edit',
  'subject name reaction meme'
].join('\n');

const h = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let kept = [];            // [{id, url, kw, desc}]
let run = null;           // chal rahe run ka state
let running = false, stopped = false, curWin = null;

function setStatus(t) { $('status').textContent = t; }
async function refreshInfo() {
  const hist = (await store.get('pin_hist')) || [];
  $('info').textContent = 'Total saved links: ' + hist.length;
}
function render() {
  $('cnt').textContent = kept.length;
  $('list').innerHTML = kept.map((k, i) =>
    `<div class="item"><button class="x" data-id="${k.id}" title="Ye link hatao">✕</button>` +
    `<div class="txt"><span class="n">${i + 1}.</span> <a href="${k.url}" target="_blank">${k.url}</a>` +
    `<div class="meta">${h(k.kw)}${k.desc ? ' · ' + h(k.desc.slice(0, 80)) : ''}</div></div></div>`).join('');
  $('dl').disabled = !kept.length;
}
async function removeById(id) {
  kept = kept.filter(k => k.id !== id);
  render();
  const hist = (await store.get('pin_hist')) || [];
  await store.set('pin_hist', hist.filter(x => x.id !== id));
  refreshInfo();
}

// ----- Pinterest page me inject hota hai: scroll karke saare /pin/ links nikalta hai -----
async function collectPins(scrolls, kw) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const seen = new Map();
  const grab = () => {
    const fresh = [];
    document.querySelectorAll('a[href*="/pin/"]').forEach(a => {
      const m = (a.getAttribute('href') || '').match(/\/pin\/(?:[^\/?#]*--)?(\d{6,})/);
      if (!m || seen.has(m[1])) return;
      const img = a.querySelector('img');
      const alt = ((img && img.alt) || a.getAttribute('aria-label') || '').trim();
      seen.set(m[1], alt);
      fresh.push([m[1], alt]);
    });
    if (fresh.length) { try { chrome.runtime.sendMessage({ type: 'pins', kw: kw, pins: fresh }); } catch (e) {} }
  };
  let last = -1, still = 0;
  for (let i = 0; i < scrolls; i++) {
    grab();
    window.scrollBy(0, Math.round(window.innerHeight * 0.85));
    await sleep(1100);
    if (seen.size === last) { if (++still >= 8) break; } else still = 0;
    last = seen.size;
  }
  grab();
  return seen.size;
}

// alag chhoti window me page kholta hai (background tab me Pinterest lazy-load nahi hota)
function inWindow(url, func, args, hardMs) {
  return new Promise(resolve => {
    chrome.windows.create({ url, focused: false, width: 1000, height: 800, type: 'normal' }, win => {
      if (chrome.runtime.lastError || !win) { resolve(null); return; }
      const winId = win.id;
      curWin = winId;
      let done = false, started = false, pending = null, hard = null, tabId = null;
      const finish = r => {
        if (done) return; done = true;
        clearTimeout(pending); clearTimeout(hard);
        chrome.tabs.onUpdated.removeListener(onUp);
        chrome.windows.onRemoved.removeListener(onRem);
        try { chrome.windows.remove(winId, () => void chrome.runtime.lastError); } catch (e) {}
        if (curWin === winId) curWin = null;
        resolve(r);
      };
      function onRem(id) { if (id === winId) finish(null); }
      function onUp(id, info) {
        if (id !== tabId || info.status !== 'complete' || started) return;
        clearTimeout(pending);
        pending = setTimeout(() => {
          started = true;
          chrome.scripting.executeScript({ target: { tabId }, func, args: args || [] }, res => {
            if (chrome.runtime.lastError) { finish(null); return; }
            finish(res && res[0] ? res[0].result : null);
          });
        }, 3000);
      }
      chrome.windows.onRemoved.addListener(onRem);
      chrome.tabs.query({ windowId: winId }, tabs => {
        if (!tabs || !tabs[0]) { finish(null); return; }
        tabId = tabs[0].id;
        chrome.tabs.onUpdated.addListener(onUp);
        if (tabs[0].status === 'complete') onUp(tabId, { status: 'complete' });
      });
      hard = setTimeout(() => finish(null), hardMs || 300000);
    });
  });
}

// scroll karte waqt har nayi link yahan live aati hai
chrome.runtime.onMessage.addListener(msg => {
  if (!run || !msg || msg.type !== 'pins') return;
  let added = 0;
  for (const [id, alt] of msg.pins) {
    if (kept.length >= run.limit) break;
    if (run.seen.has(id)) continue;
    if (run.must.length && !run.must.some(w => alt.toLowerCase().includes(w))) continue;
    run.seen.add(id);
    kept.push({ id, url: 'https://www.pinterest.com/pin/' + id + '/', kw: msg.kw, desc: alt });
    added++;
  }
  if (added) {
    render();
    saveProgress();
    setStatus('"' + msg.kw + '" · ' + kept.length + '/' + run.limit + ' links mili');
  }
  if (kept.length >= run.limit && curWin) { stopped = true; chrome.windows.remove(curWin, () => void chrome.runtime.lastError); }
});

let saveChain = Promise.resolve();
function saveProgress() {
  saveChain = saveChain.then(async () => {
    const hist = (await store.get('pin_hist')) || [];
    const have = new Set(hist.map(x => x.id));
    const add = kept.filter(k => !have.has(k.id)).map(k => ({ id: k.id, url: k.url, date: today() }));
    if (add.length) await store.set('pin_hist', hist.concat(add));
  });
  return saveChain;
}

async function start() {
  if (running) return;
  const kws = $('kw').value.split('\n').map(x => x.trim()).filter(Boolean);
  if (!kws.length) { setStatus('⚠ Pehle keywords daalo.'); return; }
  const limit = Math.max(1, Math.min(5000, parseInt($('limit').value) || 1000));
  const scrolls = Math.max(1, Math.min(500, parseInt($('scrolls').value) || 80));
  const must = $('must').value.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const seen = new Set();
  if ($('skipOld').checked) ((await store.get('pin_hist')) || []).forEach(x => seen.add(x.id));

  run = { limit, must, seen };
  running = true; stopped = false; kept = []; render();
  $('go').disabled = true; $('stop').classList.add('show');

  for (let k = 0; k < kws.length && !stopped && kept.length < limit; k++) {
    setStatus('Search ' + (k + 1) + '/' + kws.length + ': "' + kws[k] + '" ...');
    const url = 'https://www.pinterest.com/search/pins/?q=' + encodeURIComponent(kws[k]) + '&rs=typed';
    await inWindow(url, collectPins, [scrolls, kws[k]], scrolls * 1800 + 60000);
  }

  await saveProgress();
  render();
  running = false; run = null;
  $('go').disabled = false; $('stop').classList.remove('show');
  setStatus((stopped ? '⏹ Stopped. ' : '✓ Done. ') + kept.length + ' links mili.' +
    (kept.length < limit && !stopped ? ' Aur keywords ya scroll badhao.' : '') +
    (kept.length ? ' Ab ✕ se jo nahi chahiye hata do, phir Excel Download dabao.' : ' Agar 0 aayi toh Pinterest me login check karo.'));
  refreshInfo();
}

function download() {
  if (!kept.length) return;
  const header = ['S No', 'Pin Link', 'Keyword', 'Description'];
  const data = [header].concat(kept.map((k, i) => [i + 1, k.url, k.kw, k.desc || '']));
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws['!cols'] = [{ wch: 8 }, { wch: 50 }, { wch: 25 }, { wch: 60 }];
  for (let r = 1; r < data.length; r++) { const c = ws['B' + (r + 1)]; if (c) c.l = { Target: data[r][1] }; }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Pins');
  const b64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
  chrome.downloads.download({
    url: 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + b64,
    filename: 'pinterest_pins_' + today() + '.xlsx', saveAs: false
  });
}

// ---------- backup / restore ----------
const BACKUP_KEYS = ['pin_hist', 'pin_kw', 'pin_must'];
function exportData() {
  chrome.storage.local.get(BACKUP_KEYS, d => {
    const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(d))));
    chrome.downloads.download({ url: 'data:application/json;base64,' + b64, filename: 'pinterest_backup_' + today() + '.json', saveAs: false });
    setStatus('💾 Backup download ho gaya (' + ((d.pin_hist || []).length) + ' saved links).');
  });
}
function importData(file) {
  if (!file) return;
  const rd = new FileReader();
  rd.onload = () => {
    try {
      const inc = JSON.parse(rd.result);
      chrome.storage.local.get(BACKUP_KEYS, cur => {
        const have = new Set((cur.pin_hist || []).map(x => x.id));
        const hist = (cur.pin_hist || []).concat((inc.pin_hist || []).filter(x => x && x.id && !have.has(x.id)));
        const out = { pin_hist: hist };
        if (inc.pin_kw !== undefined) out.pin_kw = inc.pin_kw;
        if (inc.pin_must !== undefined) out.pin_must = inc.pin_must;
        chrome.storage.local.set(out, () => { setStatus('✓ Backup restore ho gaya (' + hist.length + ' links).'); refreshInfo(); loadFields(); });
      });
    } catch (e) { setStatus('⚠ Backup file sahi nahi hai.'); }
  };
  rd.readAsText(file);
}

function loadFields() {
  chrome.storage.local.get(['pin_kw', 'pin_must'], d => {
    $('kw').value = d.pin_kw || DEFAULT_KW;
    $('must').value = d.pin_must || '';
  });
}

document.addEventListener('DOMContentLoaded', () => {
  $('go').addEventListener('click', start);
  $('stop').addEventListener('click', () => {
    stopped = true; setStatus('Stopping...');
    if (curWin) chrome.windows.remove(curWin, () => void chrome.runtime.lastError);
  });
  $('dl').addEventListener('click', download);
  $('list').addEventListener('click', e => {
    const b = e.target.closest('button[data-id]');
    if (b) removeById(b.dataset.id);
  });
  $('backup').addEventListener('click', exportData);
  $('restore').addEventListener('click', () => $('restoreFile').click());
  $('restoreFile').addEventListener('change', e => importData(e.target.files[0]));
  refreshInfo();
  loadFields();
  ['kw', 'must'].forEach(id => $(id).addEventListener('input', () => chrome.storage.local.set({ ['pin_' + id]: $(id).value })));
});

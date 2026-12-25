/* Trung chuyển tới Job Register (Apps Script web app trong sheet, xem apps-script/MagentX_BoardSync.gs).
   Token nằm ở biến môi trường của nơi chạy (Cloudflare › board › Settings › Variables and secrets; trước đây Vercel),
   không lộ ra trình duyệt hay repo:
   - REGISTER_URL: URL web app (https://script.google.com/macros/s/…/exec)
   - REGISTER_TOKEN: chuỗi trùng với Script property BOARD_TOKEN
   GET  /api/register         → {configured, ok, jobs, clients}
   POST /api/register {op:'add', job:{…}} → {ok, id, row} hoặc {ok:false, error}
   POST /api/register {op:'credit', items:[{id, n}]} → {ok, updated, missing}: ghi tổng credit đã log vào cột Credits Higgsfield
   POST /api/register {op:'folder', id} → {ok, url, created}: tạo (hoặc tìm lại) folder job trên Drive, ghi link vào cột Folder của sheet
   Tải file lên Drive (chỉ khi biết chắc ai đang gọi, xem callerOf):
   POST /api/register {op:'up', id, step, sub, name, size, mime} → {ok, u, jobUrl}: mở phiên tải lên cho một file vào <job>/<step>/<sub>/ (sub = V01, V02…)
   PUT  /api/register  (header x-up-url = u, content-range = bytes a-b/tổng, thân = khúc file) → {ok, next} hoặc {ok, done, file}
        content-range "bytes *\/tổng" không có thân: hỏi Drive đã nhận tới đâu (để tải tiếp sau khi rớt mạng)
   POST /api/register {op:'done', id, file} hoặc {op:'done', id, step, sub} → {ok, link, name}: bật xem theo link, trả link để nộp
   Dữ liệu file đi qua hàm này từng khúc rồi sang thẳng Drive, không lưu lại ở đâu. File thuộc về tài khoản Google chạy Apps Script.
   Đã đặt GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GDRIVE_REFRESH_TOKEN, GDRIVE_ROOT thì mọi việc trên chạy thẳng bằng Drive API và Sheets API
   (tài khoản Google của công ty, xem khối "Google Drive API trực tiếp" bên dưới và docs/drive-api.md), REGISTER_URL/REGISTER_TOKEN không cần nữa.
   POST /api/register {op:'setup', from, clients} (chỉ Hào, chỉ khi nối API) → {ok, made, sheet, sheetUrl, rootUrl}: dựng khung Drive và sheet Job Register mới.
   Chưa đặt biến môi trường thì trả {configured:false, missing:[tên biến]} để bảng chạy chế độ nhập tay và báo thiếu gì
   (chỉ tên biến, không trả giá trị). */
export const config = { runtime: 'edge' };

const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const TYPES = ['TVC', 'Social', 'MV', 'Show intro', 'Brand film', 'Pitch', 'Internal'];
const STATUS = ['Lead', 'Quoting', 'Confirmed', 'Pre-pro', 'Production', 'Review', 'Delivered', 'Invoiced', 'Paid', 'Cancelled'];
const JOB = /^\d{4}_[A-Z0-9]{2,5}_[A-Za-z0-9-]+$/;
const FOLDERS = ['01_Brief', '02_Treatment', '03_Board', '04_Asset', '04B_Shoot', '05_Gen', '06_Comp', '07_Edit', '08_QC', '09_Finish', '10_Giao', '99_Admin'];
const UP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,149}$/, UP_SUB = /^V\d{2,3}$/;
const UP_MAX_FILE = 50 * 1024 * 1024 * 1024, UP_MAX_CHUNK = 32 * 1024 * 1024;
const OLD = 'Apps Script trong Job Register là bản cũ, chưa làm được việc này. Dán lại apps-script/MagentX_BoardSync.gs và deploy bản mới (xem docs/register-sync.md).';

/* Ai đang gọi (cho phần tải file lên Drive). Board cũ không có phiên đăng nhập phía máy chủ nên không cho tải lên;
   app công ty thay hai dòng dưới bằng kiểm phiên ở kho (tools/board-dung.mjs của magentx-ai-production). */
const UP_AUTH = false;
const callerOf = async req => null;
/* được tải lên: tài khoản còn dùng và có quyền sửa (cùng quy tắc với can(id, 'edit') trên bảng: cờ 'edit-cr' là chỉ được ghi account credit) */
const mayUp = w => !!w && w.active !== false && (w.id === 'hao' || !(w.perm && w.perm['edit-cr'] === true) && ((w.perm && w.perm.edit === true) || (w.kind !== 'req' && !(w.perm && w.perm.edit === false))));
/* Mỗi khúc file là một lượt gọi: nhớ người được phép theo phiên trong 60 giây để không hỏi kho lại mỗi khúc
   (đỡ chờ giữa các khúc, và một lần kho trả lời chậm không làm đứt cả lượt tải). Chỉ nhớ kết quả "được". */
const UP_OK = new Map();
async function mayUpReq(req) {
  const k = (req.headers.get('x-mx-phien') || '') + '|' + (req.headers.get('x-mx-ai') || '') + '|' + new URL(req.url).hostname;
  const t = UP_OK.get(k);
  if (t && Date.now() - t < 60000) return true;
  const ok = mayUp(await callerOf(req));
  if (ok) { if (UP_OK.size > 500) UP_OK.clear(); UP_OK.set(k, Date.now()); }
  return ok;
}
/* địa chỉ phiên tải lên phải đúng là của Drive: hàm này không chuyển dữ liệu tới nơi nào khác (BOARD_UP_ORIGIN chỉ dùng khi chạy thử trên máy) */
function upUrlOk(u) {
  try {
    const x = new URL(u), o = process.env.BOARD_UP_ORIGIN || 'https://www.googleapis.com';
    return x.origin === o && x.pathname === '/upload/drive/v3/files' && /^[\w-]{10,}$/.test(x.searchParams.get('upload_id') || '');
  } catch (e) { return false; }
}

async function call(url, init) {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, Object.assign({ redirect: 'follow' }, init));
      const t = await r.text();
      try { return JSON.parse(t); } catch (e) { return { ok: false, error: 'Job Register trả về dữ liệu lạ (' + r.status + '). Kiểm tra lại bản deploy web app.' }; }
    } catch (e) { if (i) return { ok: false, error: 'Không kết nối được Job Register.' }; }
  }
}

/* ---------- Google Drive API trực tiếp (thay Apps Script khi đã đặt GDRIVE_*) ----------
   Bảng gọi thẳng Drive API và Sheets API bằng tài khoản Google của công ty (đăng nhập OAuth một lần, xem docs/drive-api.md):
   - GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET: OAuth client (Web application) trong Google Cloud của tài khoản công ty
   - GDRIVE_REFRESH_TOKEN: refresh token của tài khoản công ty (scope drive)
   - GDRIVE_ROOT: link hoặc ID folder MAGENTX_PRODUCTION
   - GDRIVE_SHEET (tuỳ chọn): link hoặc ID sheet Job Register; không đặt thì tìm "[MagentX] Job Register" trong 00_ADMIN
   - GDRIVE_SHARE=off (tuỳ chọn): không tự bật "ai có link đều xem được" cho file vừa tải lên
   Mọi folder, file, sheet do bảng tạo đứng tên tài khoản đó và tính vào dung lượng của tài khoản đó.
   Trả về đúng dạng như Apps Script (MagentX_BoardSync.gs) nên trình duyệt không cần biết đang chạy cách nào. */
const GD_FOLDER = 'application/vnd.google-apps.folder', GD_SHEET = 'application/vnd.google-apps.spreadsheet';
const GD_NAME = '[MagentX] Job Register';
const GD_ROOT_DIRS = ['00_ADMIN', '01_CLIENTS', '02_INTERNAL', '99_ARCHIVE'];
const idOf = s => { s = String(s || '').trim(); const m = /(?:folders|d)\/([\w-]{10,})/.exec(s) || /[?&]id=([\w-]{10,})/.exec(s); return m ? m[1] : /^[\w-]{10,}$/.test(s) ? s : ''; };
const gdEnv = () => {
  const e = process.env || {};
  return { id: e.GDRIVE_CLIENT_ID || '', secret: e.GDRIVE_CLIENT_SECRET || '', refresh: e.GDRIVE_REFRESH_TOKEN || '', root: idOf(e.GDRIVE_ROOT), sheet: idOf(e.GDRIVE_SHEET),
    share: String(e.GDRIVE_SHARE || '').toLowerCase() !== 'off',
    /* chỉ dùng khi chạy thử trên máy với Google giả */
    api: e.GDRIVE_API_BASE || 'https://www.googleapis.com', sheets: e.GDRIVE_SHEETS_BASE || 'https://sheets.googleapis.com', oauth: e.GDRIVE_OAUTH_BASE || 'https://oauth2.googleapis.com' };
};
const gdOn = () => { const g = gdEnv(); return !!(g.id || g.secret || g.refresh); };
function gdMissing() {
  const g = gdEnv(), m = [];
  if (!g.id) m.push('GDRIVE_CLIENT_ID'); if (!g.secret) m.push('GDRIVE_CLIENT_SECRET'); if (!g.refresh) m.push('GDRIVE_REFRESH_TOKEN');
  if (!g.root) m.push(process.env.GDRIVE_ROOT ? 'GDRIVE_ROOT (không phải link folder)' : 'GDRIVE_ROOT');
  return m;
}
class GdErr extends Error { constructor(msg, x) { super(msg); Object.assign(this, x || {}); } }

let gdTok = null, gdSheetMemo = null;
async function gdToken() {
  if (gdTok && gdTok.exp > Date.now() + 60000) return gdTok.t;
  const g = gdEnv();
  let r, o = {};
  try {
    r = await fetch(g.oauth + '/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: g.id, client_secret: g.secret, refresh_token: g.refresh, grant_type: 'refresh_token' }).toString() });
    o = await r.json().catch(() => ({}));
  } catch (e) { throw new GdErr('Không kết nối được Google.', { retry: true }); }
  if (!r.ok || !o.access_token) {
    throw new GdErr(o.error === 'invalid_grant'
      ? 'Google đã thu hồi quyền của bảng (refresh token hết hạn hoặc bị gỡ). Lấy lại GDRIVE_REFRESH_TOKEN theo docs/drive-api.md.'
      : o.error === 'invalid_client' ? 'GDRIVE_CLIENT_ID hoặc GDRIVE_CLIENT_SECRET không đúng.' : 'Không lấy được quyền Google (' + (o.error || r.status) + ').', { gauth: true });
  }
  gdTok = { t: o.access_token, exp: Date.now() + (+o.expires_in || 3600) * 1000 };
  return gdTok.t;
}
/* gọi Google: base = 'api' (Drive) hoặc 'sheets'. Trả JSON, hoặc Response khi raw. Lỗi thì ném GdErr có lời dễ hiểu. */
async function gd(method, path, opt) {
  opt = opt || {};
  const g = gdEnv(), base = opt.base === 'sheets' ? g.sheets : g.api;
  const q = opt.query ? '?' + new URLSearchParams(opt.query).toString() : '';
  const head = Object.assign({ authorization: 'Bearer ' + await gdToken() }, opt.body !== undefined ? { 'content-type': 'application/json; charset=utf-8' } : {}, opt.headers || {});
  let r;
  /* 429 = vượt hạn mức theo phút của Google (Sheets: 60 lượt đọc / phút / tài khoản): chờ lâu dần 2, 4, 8, 16 giây rồi thử lại */
  for (let i = 0; i < 5; i++) {
    try { r = await fetch(base + path + q, { method, headers: head, body: opt.body !== undefined ? JSON.stringify(opt.body) : undefined }); }
    catch (e) { if (i >= 2) throw new GdErr('Không kết nối được Google.', { retry: true }); continue; }
    if (r.status !== 429 && r.status < 500) break;
    if (r.status !== 429 && i >= 2) break;
    if (i < 4) await new Promise(ok => setTimeout(ok, r.status === 429 ? 2000 * Math.pow(2, i) + Math.floor(Math.random() * 500) : 400 * (i + 1)));
  }
  if (opt.raw) return r;
  const t = await r.text();
  let o = {}; try { o = t ? JSON.parse(t) : {}; } catch (e) {}
  if (!r.ok) {
    const why = (o.error && o.error.errors && o.error.errors[0] && o.error.errors[0].reason) || (o.error && o.error.status) || '';
    if (r.status === 401) { gdTok = null; throw new GdErr('Google từ chối quyền của bảng (401). Kiểm tra GDRIVE_REFRESH_TOKEN.', { gauth: true }); }
    if (/storageQuotaExceeded/i.test(why)) throw new GdErr('Drive của tài khoản công ty đã hết dung lượng.', { full: true });
    if (r.status === 404) throw new GdErr('Không thấy trên Drive (404). Tài khoản công ty có quyền với folder hoặc file đó không?', { notFound: true });
    throw new GdErr('Google báo lỗi ' + r.status + (why ? ' (' + why + ')' : '') + '.', { retry: r.status >= 500 || r.status === 429 });
  }
  return o;
}
const esc = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const dirUrl = id => 'https://drive.google.com/drive/folders/' + id;
async function gdFind(parent, name, mime) {
  const o = await gd('GET', '/drive/v3/files', { query: { q: "'" + esc(parent) + "' in parents and name = '" + esc(name) + "' and trashed = false" + (mime ? " and mimeType = '" + mime + "'" : ''),
    fields: 'files(id,name,mimeType)', pageSize: '10', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' } });
  return (o.files || [])[0] || null;
}
async function gdDir(parent, name, create) {
  const f = await gdFind(parent, name, GD_FOLDER);
  if (f || !create) return f ? f.id : '';
  const n = await gd('POST', '/drive/v3/files', { query: { fields: 'id', supportsAllDrives: 'true' }, body: { name, mimeType: GD_FOLDER, parents: [parent] } });
  return n.id;
}
async function gdKids(parent, mime) {
  const out = []; let page = '';
  do {
    const o = await gd('GET', '/drive/v3/files', { query: Object.assign({ q: "'" + esc(parent) + "' in parents and trashed = false" + (mime ? " and mimeType = '" + mime + "'" : ''), fields: 'nextPageToken,files(id,name,mimeType)', pageSize: '200', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' }, page ? { pageToken: page } : {}) });
    out.push.apply(out, o.files || []); page = o.nextPageToken || '';
  } while (page && out.length < 2000);
  return out;
}
async function gdRoot(loose) {
  const g = gdEnv();
  if (!g.root) throw new GdErr('Chưa đặt GDRIVE_ROOT (link folder MAGENTX_PRODUCTION).');
  if (!loose && !(await gdDir(g.root, '01_CLIENTS', false)) && !(await gdDir(g.root, '02_INTERNAL', false)))
    throw new GdErr('Folder gốc chưa có 01_CLIENTS, 02_INTERNAL. Vào Cài đặt › Khách hàng và Job Register, bấm "Dựng khung Drive" trước.', { noSkeleton: true });
  return g.root;
}
async function gdSheet(need) {
  const g = gdEnv();
  if (g.sheet) return g.sheet;
  if (gdSheetMemo && gdSheetMemo.at > Date.now() - 600000) return gdSheetMemo.id;
  const admin = g.root ? await gdDir(g.root, '00_ADMIN', false) : '';
  const f = admin ? await gdFind(admin, GD_NAME, GD_SHEET) : null;
  if (!f) { if (need === false) return ''; throw new GdErr('Chưa có sheet "' + GD_NAME + '" trong 00_ADMIN. Bấm "Dựng khung Drive" ở Cài đặt để bảng tạo.', { noSheet: true }); }
  gdSheetMemo = { id: f.id, at: Date.now() };
  return f.id;
}
const A1 = r => encodeURIComponent(r);
async function gdGet(sid, range, render) {
  const o = await gd('GET', '/v4/spreadsheets/' + sid + '/values/' + A1(range), { base: 'sheets', query: { valueRenderOption: render || 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' } });
  return o.values || [];
}
async function gdPut(sid, data, input) {
  return gd('POST', '/v4/spreadsheets/' + sid + '/values:batchUpdate', { base: 'sheets', body: { valueInputOption: input || 'RAW', data } });
}
/* ngày trong sheet (số serial, 0 = 30/12/1899) sang yyyy-mm-dd */
const serialDay = v => typeof v === 'number' && v > 20000 && v < 80000 ? new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000).toISOString().slice(0, 10) : /^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '';
/* đọc nhiều vùng trong MỘT lượt gọi (đỡ tốn hạn mức đọc của Google) */
async function gdGetMany(sid, ranges) {
  const q = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' });
  ranges.forEach(r => q.append('ranges', r));
  const o = await gd('GET', '/v4/spreadsheets/' + sid + '/values:batchGet?' + q.toString(), { base: 'sheets' });
  return (o.valueRanges || []).map(x => x.values || []);
}
const gdClientRows = v => v.filter(r => String(r[0] || '')).map(r => ({ code: String(r[0]), name: String(r[1] || ''), note: String(r[2] || '') }));
function gdRowsOf(v) {
  let last = 1; v.forEach((r, i) => { if (String(r[1] == null ? '' : r[1]) !== '') last = i + 2; });
  return { v, last, ids: v.map(r => String(r[0] == null ? '' : r[0])) };
}
/* Jobs và Clients cùng một lượt */
async function gdJobsClients(sid) {
  const [j, c] = await gdGetMany(sid, ['Jobs!A2:P', 'Clients!A2:C']);
  return { R: gdRowsOf(j), clients: gdClientRows(c) };
}
async function gdRows(sid) {
  const v = await gdGet(sid, 'Jobs!A2:P');
  let last = 1; v.forEach((r, i) => { if (String(r[1] == null ? '' : r[1]) !== '') last = i + 2; });
  return { v, last, ids: v.map(r => String(r[0] == null ? '' : r[0])) };
}
async function gdClients(sid) {
  return (await gdGet(sid, 'Clients!A2:C')).filter(r => String(r[0] || '')).map(r => ({ code: String(r[0]), name: String(r[1] || ''), note: String(r[2] || '') }));
}

async function gdList() {
  const sid = await gdSheet(), { R, clients } = await gdJobsClients(sid);
  const jobs = [];
  R.v.forEach((r, i) => {
    const s = k => String(r[k] == null ? '' : r[k]);
    if (!s(0)) return;
    jobs.push({ id: s(0), kickoff: s(1), cc: s(2), client: s(3), project: s(4), type: s(5), parent: s(6), status: s(7), pic: s(8),
      deadline: serialDay(r[9]), delivered: serialDay(r[10]), folder: s(14), row: i + 2 });
  });
  let drive = null;
  try { const a = await gd('GET', '/drive/v3/about', { query: { fields: 'user(emailAddress),storageQuota(limit,usage)' } }); drive = { user: (a.user && a.user.emailAddress) || '', used: +(a.storageQuota && a.storageQuota.usage) || 0, limit: +(a.storageQuota && a.storageQuota.limit) || 0 }; } catch (e) {}
  return { ok: true, jobs, clients, caps: { folder: true, up: true, api: true }, drive, sheetUrl: 'https://docs.google.com/spreadsheets/d/' + sid + '/edit', rootUrl: dirUrl(gdEnv().root), at: Date.now() };
}

async function gdAdd(j) {
  const sid = await gdSheet(), { R, clients } = await gdJobsClients(sid);
  const kick = String(j.kickoff || ''), cc = String(j.cc || ''), pr = String(j.project || '');
  if (!/^\d{4}$/.test(kick)) return { ok: false, error: 'Kick-off cần 4 chữ số YYMM' };
  if (!/^[A-Za-z0-9-]+$/.test(pr)) return { ok: false, error: 'Project chỉ gồm chữ không dấu, số và gạch ngang' };
  if (!clients.some(c => c.code === cc)) return { ok: false, error: 'Client code ' + cc + ' chưa có trong tab Clients' };
  const id = kick + '_' + cc + '_' + pr;
  if (R.ids.indexOf(id) >= 0) return { ok: false, error: 'Job ID ' + id + ' đã có trong Job Register', id, exists: true };
  const type = TYPES.indexOf(j.type) >= 0 ? j.type : (cc === 'MX' ? 'Internal' : '');
  const status = STATUS.indexOf(j.status) >= 0 ? j.status : 'Quoting';
  const parent = j.parent && R.ids.indexOf(String(j.parent)) >= 0 ? String(j.parent) : '';
  const row = R.last + 1;
  /* chỉ ghi các cột nhập tay B, C, E–J, P: A, D, N là ARRAYFORMULA */
  const data = [{ range: 'Jobs!B' + row + ':C' + row, values: [[kick, cc]] }, { range: 'Jobs!E' + row + ':I' + row, values: [[pr, type, parent, status, String(j.pic || '')]] }];
  if (j.notes) data.push({ range: 'Jobs!P' + row, values: [[String(j.notes).slice(0, 500)]] });
  await gdPut(sid, data, 'RAW');
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(j.deadline || ''))) await gdPut(sid, [{ range: 'Jobs!J' + row, values: [[String(j.deadline)]] }], 'USER_ENTERED');
  const a = await gdGet(sid, 'Jobs!A' + row, 'FORMATTED_VALUE');
  return { ok: true, id: String((a[0] && a[0][0]) || id), row };
}

async function gdCredit(items) {
  const sid = await gdSheet(), head = ((await gdGet(sid, 'Jobs!1:1'))[0] || []).map(h => String(h).trim().toLowerCase());
  let col = head.indexOf('credits higgsfield');
  if (col < 0) col = head.findIndex(h => /credit/.test(h));
  if (col < 0) return { ok: false, error: 'Không thấy cột Credits Higgsfield ở dòng tiêu đề tab Jobs' };
  const L = String.fromCharCode(65 + col), R = await gdRows(sid), updated = [], missing = [], data = [];
  items.forEach(x => { const i = R.ids.indexOf(x.id); if (i < 0) { missing.push(x.id); return; } data.push({ range: 'Jobs!' + L + (i + 2), values: [[x.n]] }); updated.push(x.id); });
  if (data.length) await gdPut(sid, data, 'RAW');
  return { ok: true, updated, missing, col: col + 1 };
}

/* chép cây folder của _TEMPLATE_JOB (chỉ folder, sâu tối đa 3 cấp), rồi bảo đảm đủ 12 folder chuẩn và 05_Gen/_SELECTS */
async function gdMirror(src, dst, depth) {
  if (depth > 2) return;
  for (const f of await gdKids(src, GD_FOLDER)) await gdMirror(f.id, await gdDir(dst, f.name, true), depth + 1);
}
async function gdFill(job, root) {
  const adm = await gdDir(root, '00_ADMIN', false), tpl = adm ? await gdDir(adm, '_TEMPLATE_JOB', false) : '';
  if (tpl) await gdMirror(tpl, job, 0);
  const have = {}; (await gdKids(job, GD_FOLDER)).forEach(f => { have[f.name] = f.id; });
  for (const n of FOLDERS) if (!have[n]) have[n] = await gdDir(job, n, true);
  await gdDir(have['05_Gen'], '_SELECTS', true);
}
/* folder của một job: link ở cột Folder (O), rồi folder trùng tên Job ID đúng chỗ; chưa có và create thì tạo */
async function gdJobFolder(id, create) {
  const m = /^(\d{4})_([A-Z0-9]{2,5})_([A-Za-z0-9-]+)$/.exec(id);
  if (!m) return { ok: false, error: 'Job ID chưa đúng dạng YYMM_CLIENTCODE_Project-Name' };
  const sid = await gdSheet(), R = await gdRows(sid), i = R.ids.indexOf(id);
  if (i < 0) return { ok: false, missing: true, error: 'Job ID ' + id + ' chưa có trong Job Register' };
  const link = String((R.v[i] || [])[14] || ''), fm = /folders\/([\w-]{10,})/.exec(link);
  let f = '', created = false;
  if (fm) { try { const o = await gd('GET', '/drive/v3/files/' + fm[1], { query: { fields: 'id,trashed,mimeType', supportsAllDrives: 'true' } }); if (!o.trashed && o.mimeType === GD_FOLDER) f = o.id; } catch (e) { if (!e.notFound) throw e; } }
  if (!f) {
    const root = await gdRoot();
    let parent;
    if (m[2] === 'MX') parent = await gdDir(root, '02_INTERNAL', true);
    else {
      const cl = (await gdClients(sid)).find(c => c.code === m[2]), cname = cl ? cl.name.trim() : '';
      if (!cname) return { ok: false, error: 'Client code ' + m[2] + ' chưa có tên folder trong tab Clients' };
      const clients = await gdDir(root, '01_CLIENTS', true);
      parent = await gdDir(clients, cname, false);
      if (!parent) {
        if (!create) return { ok: false, none: true, error: 'Job này chưa có folder trên Drive' };
        parent = await gdDir(clients, cname, true);
        await gdDir(parent, '_BRAND_ASSETS', true);
      }
    }
    f = await gdDir(parent, id, false);
    if (!f) {
      if (!create) return { ok: false, none: true, error: 'Job này chưa có folder trên Drive' };
      f = await gdDir(parent, id, true); created = true;
      await gdFill(f, root);
    }
  }
  const url = dirUrl(f);
  if (!fm || fm[1] !== f) await gdPut(sid, [{ range: 'Jobs!O' + (i + 2), values: [[url]] }], 'RAW');
  return { ok: true, folder: f, url, created };
}

async function gdUp(b) {
  const step = String(b.step || ''), sub = String(b.sub || ''), name = String(b.name || ''), size = Math.round(+b.size);
  const mime = /^[\w.+-]+\/[\w.+-]+$/.test(String(b.mime || '')) ? String(b.mime) : 'application/octet-stream';
  const jf = await gdJobFolder(b.id, true);
  if (!jf.ok) return jf;
  const dest = await gdDir(await gdDir(jf.folder, step, true), sub, true);
  /* tải lại file trùng tên trong cùng folder bản nộp: bản cũ chuyển vào _to_delete/ (không xoá file) */
  const olds = (await gdKids(dest)).filter(x => x.name === name && x.mimeType !== GD_FOLDER);
  if (olds.length) { const bin = await gdDir(dest, '_to_delete', true); for (const x of olds) await gd('PATCH', '/drive/v3/files/' + x.id, { query: { addParents: bin, removeParents: dest, fields: 'id', supportsAllDrives: 'true' }, body: {} }); }
  const head = { 'x-upload-content-type': mime, 'x-upload-content-length': String(size) };
  if (/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(String(b.origin || ''))) head.origin = String(b.origin);
  const r = await gd('POST', '/upload/drive/v3/files', { raw: true, query: { uploadType: 'resumable', supportsAllDrives: 'true', fields: 'id,name,size' }, headers: head, body: { name, parents: [dest] } });
  if (r.status !== 200) {
    const t = await r.text();
    if (/storageQuotaExceeded/i.test(t)) return { ok: false, full: true, error: 'Drive của tài khoản công ty đã hết dung lượng' };
    return { ok: false, error: 'Drive không mở được phiên tải lên (' + r.status + ')' };
  }
  const loc = r.headers.get('location');
  if (!loc) return { ok: false, error: 'Drive không trả địa chỉ tải lên' };
  return { ok: true, url: loc, jobUrl: jf.url };
}

async function gdInside(id, job) {
  let cur = id;
  for (let d = 0; d < 4; d++) {
    const o = await gd('GET', '/drive/v3/files/' + cur, { query: { fields: 'parents', supportsAllDrives: 'true' } });
    cur = (o.parents || [])[0];
    if (!cur) return false;
    if (cur === job) return true;
  }
  return false;
}
async function gdDone(b) {
  const jf = await gdJobFolder(b.id, false);
  if (!jf.ok) return jf;
  let item, name, isDir = !b.file;
  if (isDir) {
    const st = await gdDir(jf.folder, String(b.step), false);
    item = st ? await gdDir(st, String(b.sub), false) : '';
    if (!item) return { ok: false, error: 'Không thấy folder vừa tải lên' };
    name = String(b.sub);
  } else {
    item = String(b.file);
    if (!(await gdInside(item, jf.folder))) return { ok: false, error: 'File không nằm trong folder của job này' };
    name = (await gd('GET', '/drive/v3/files/' + item, { query: { fields: 'name', supportsAllDrives: 'true' } })).name || '';
  }
  let shared = false;
  if (gdEnv().share) { try { await gd('POST', '/drive/v3/files/' + item + '/permissions', { query: { supportsAllDrives: 'true' }, body: { type: 'anyone', role: 'reader' } }); shared = true; } catch (e) { shared = false; } }
  return { ok: true, kind: isDir ? 'folder' : 'file', name, shared, link: isDir ? dirUrl(item) : 'https://drive.google.com/file/d/' + item + '/view' };
}

/* ---------- Dựng khung Drive (chỉ Hào, một lần): 4 folder gốc, _TEMPLATE_JOB, sheet Job Register mới ----------
   Sheet: có link sheet cũ (from) mà tài khoản công ty đọc được thì chép nguyên sheet đó (giữ định dạng, dropdown, tab Monthly, Hướng dẫn)
   rồi xoá các dòng job (chỉ cột nhập tay, giữ công thức ở hàng 2); không thì tạo sheet mới cùng cấu trúc và ghi danh sách khách (clients). */
const GD_HEAD = ['Job ID (auto)', 'Kick-off (YYMM)', 'Client code', 'Client (auto)', 'Project', 'Type', 'Parent job', 'Status', 'PIC', 'Deadline', 'Delivered', 'Quote (VND)', 'Credits Higgsfield', 'Month (auto)', 'Folder', 'Notes'];
const GD_F = {
  A: '=ARRAYFORMULA(IF((B2:B="")+(C2:C="")+(E2:E="");;B2:B&"_"&C2:C&"_"&E2:E))',
  D: '=ARRAYFORMULA(IF(C2:C="";;IFERROR(VLOOKUP(C2:C;Clients!A:B;2;FALSE);"Code chưa có trong Clients")))',
  N: '=ARRAYFORMULA(IF(LEN(B2:B)<>4;;"20"&LEFT(B2:B;2)&"-"&RIGHT(B2:B;2)))',
};
const GD_MONTH = ['Month', 'Job confirmed', 'Đang báo giá', 'Lead', 'Giá trị confirmed (VND)', 'Giá trị đang báo giá (VND)', 'Credits Higgsfield'];
const GD_MONTH_F = [
  '=IFERROR(SORT(UNIQUE(FILTER(Jobs!N2:N;Jobs!N2:N<>""));1;FALSE);)',
  '=MAP(A2:A;LAMBDA(m;IF(m="";;COUNTIFS(Jobs!N2:N;m;Jobs!H2:H;"<>Lead";Jobs!H2:H;"<>Quoting";Jobs!H2:H;"<>Cancelled"))))',
  '=MAP(A2:A;LAMBDA(m;IF(m="";;COUNTIFS(Jobs!N2:N;m;Jobs!H2:H;"Quoting"))))',
  '=MAP(A2:A;LAMBDA(m;IF(m="";;COUNTIFS(Jobs!N2:N;m;Jobs!H2:H;"Lead"))))',
  '=MAP(A2:A;LAMBDA(m;IF(m="";;SUMIFS(Jobs!L2:L;Jobs!N2:N;m;Jobs!H2:H;"<>Lead";Jobs!H2:H;"<>Quoting";Jobs!H2:H;"<>Cancelled"))))',
  '=MAP(A2:A;LAMBDA(m;IF(m="";;SUMIFS(Jobs!L2:L;Jobs!N2:N;m;Jobs!H2:H;"Quoting"))))',
  '=MAP(A2:A;LAMBDA(m;IF(m="";;SUMIFS(Jobs!M2:M;Jobs!N2:N;m))))',
];
const GD_GUIDE = [['Quy tắc', 'Chi tiết'],
  ['Thứ tự tạo job', 'Tạo dự án trên board (tự thêm dòng và tạo folder), hoặc thêm dòng vào tab Jobs trước, lấy Job ID ở cột A.'],
  ['Format Job ID', 'YYMM_CLIENTCODE_Project-Name. Cột A tự ghép từ cột B, C, E.'],
  ['Kick-off (YYMM)', 'Tháng ký quote hoặc confirm job, 4 chữ số. Không lấy tháng giao.'],
  ['Client code', 'Chọn từ dropdown. Khách mới: thêm vào tab Clients trước (code + tên folder đầy đủ).'],
  ['Cột tự động', 'Không gõ vào cột A, D, N (công thức). Board ghi cột Folder và Credits Higgsfield.']];
async function gdNewSheet(admin, clients) {
  const tab = (title, i, rows, cols, frozen) => ({ properties: { sheetId: i, title, index: i, gridProperties: { rowCount: rows, columnCount: cols, frozenRowCount: 1, frozenColumnCount: frozen || 0 } } });
  const s = await gd('POST', '/v4/spreadsheets', { base: 'sheets', body: { properties: { title: GD_NAME, locale: 'vi_VN', timeZone: 'Asia/Ho_Chi_Minh' },
    sheets: [tab('Jobs', 0, 2000, 16, 1), tab('Monthly', 1, 100, 7), tab('Clients', 2, 200, 3), tab('Hướng dẫn', 3, 40, 2)] } });
  const sid = s.spreadsheetId;
  await gdPut(sid, [
    { range: 'Jobs!A1:P1', values: [GD_HEAD] }, { range: 'Jobs!A2', values: [[GD_F.A]] }, { range: 'Jobs!D2', values: [[GD_F.D]] }, { range: 'Jobs!N2', values: [[GD_F.N]] },
    { range: 'Monthly!A1:G1', values: [GD_MONTH] }, { range: 'Monthly!A2:G2', values: [GD_MONTH_F] },
    { range: 'Clients!A1:C1', values: [['Code', 'Client (tên folder)', 'Ghi chú']] },
    { range: "'Hướng dẫn'!A1:B" + GD_GUIDE.length, values: GD_GUIDE },
  ], 'USER_ENTERED');
  const cl = (clients || []).filter(c => /^[A-Z0-9]{2,5}$/.test(c.code) && c.code !== 'MX' && c.name).slice(0, 190);
  await gdPut(sid, [{ range: 'Clients!A2:C' + (cl.length + 2), values: [['MX', 'MagentX', 'Job nội bộ']].concat(cl.map(c => [c.code, c.name, c.note || ''])) }], 'RAW');
  const rng = (c0, c1) => ({ sheetId: 0, startRowIndex: 1, endRowIndex: 2000, startColumnIndex: c0, endColumnIndex: c1 });
  const list = vals => ({ type: 'ONE_OF_LIST', values: vals.map(v => ({ userEnteredValue: v })) });
  const val = (c, cond, strict) => ({ setDataValidation: { range: rng(c, c + 1), rule: { condition: cond, strict: !!strict, showCustomUi: cond.type !== 'CUSTOM_FORMULA' && cond.type !== 'DATE_IS_VALID' } } });
  await gd('POST', '/v4/spreadsheets/' + sid + ':batchUpdate', { base: 'sheets', body: { requests: [
    val(1, { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=REGEXMATCH(TO_TEXT(B2);"^\\d{4}$")' }] }),
    val(2, { type: 'ONE_OF_RANGE', values: [{ userEnteredValue: '=Clients!$A$2:$A' }] }),
    val(5, list(TYPES)), val(6, { type: 'ONE_OF_RANGE', values: [{ userEnteredValue: '=Jobs!$A$2:$A' }] }), val(7, list(STATUS)),
    val(9, { type: 'DATE_IS_VALID' }), val(10, { type: 'DATE_IS_VALID' }),
    { repeatCell: { range: { sheetId: 0, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat.bold' } },
  ] } });
  const meta = await gd('GET', '/drive/v3/files/' + sid, { query: { fields: 'parents' } });
  await gd('PATCH', '/drive/v3/files/' + sid, { query: { addParents: admin, removeParents: (meta.parents || []).join(','), fields: 'id' }, body: {} });
  return sid;
}
async function gdCopySheet(from, admin) {
  const c = await gd('POST', '/drive/v3/files/' + from + '/copy', { query: { fields: 'id', supportsAllDrives: 'true' }, body: { name: GD_NAME, parents: [admin] } });
  /* bỏ các job cũ (Hào chọn: Drive công ty bắt đầu từ job mới), giữ công thức ở cột A, D, N và tab Clients */
  await gd('POST', '/v4/spreadsheets/' + c.id + '/values:batchClear', { base: 'sheets', body: { ranges: ['Jobs!B2:C', 'Jobs!E2:M', 'Jobs!O2:P'] } });
  return c.id;
}
async function gdSetup(b) {
  const root = await gdRoot(true), made = [], ids = {};
  for (const n of GD_ROOT_DIRS) { const had = await gdDir(root, n, false); ids[n] = had || await gdDir(root, n, true); if (!had) made.push(n); }
  let tpl = await gdDir(ids['00_ADMIN'], '_TEMPLATE_JOB', false);
  if (!tpl) { tpl = await gdDir(ids['00_ADMIN'], '_TEMPLATE_JOB', true); made.push('00_ADMIN/_TEMPLATE_JOB'); for (const n of FOLDERS) await gdDir(tpl, n, true); await gdDir(await gdDir(tpl, '05_Gen', true), '_SELECTS', true); }
  gdSheetMemo = null;
  let sid = await gdSheet(false), how = 'had', note = '';
  if (!sid) {
    const from = idOf(b.from);
    if (from) {
      try { sid = await gdCopySheet(from, ids['00_ADMIN']); how = 'copy'; }
      catch (e) { note = 'Không chép được sheet cũ (' + e.message + ' Thường là sheet cũ chưa chia sẻ cho tài khoản công ty), đã tạo sheet mới cùng cấu trúc.'; }
    }
    if (!sid) { sid = await gdNewSheet(ids['00_ADMIN'], Array.isArray(b.clients) ? b.clients : []); how = 'new'; }
    made.push('00_ADMIN/' + GD_NAME);
    gdSheetMemo = { id: sid, at: Date.now() };
  }
  return { ok: true, made, sheet: how, note, sheetUrl: 'https://docs.google.com/spreadsheets/d/' + sid + '/edit', rootUrl: dirUrl(root) };
}

/* một việc của Job Register / Drive qua API, trả đúng dạng như Apps Script; lỗi thành {ok:false, error} */
async function gdRun(b) {
  try {
    if (b.op === 'list') return await gdList();
    if (b.op === 'add') return await gdAdd(b.job || {});
    if (b.op === 'credit') return await gdCredit(b.items || []);
    if (b.op === 'folder') { const r = await gdJobFolder(String(b.id || ''), true); return r.ok ? { ok: true, url: r.url, created: r.created } : r; }
    if (b.op === 'up') return await gdUp(b);
    if (b.op === 'done') return await gdDone(b);
    if (b.op === 'setup') return await gdSetup(b);
    return { ok: false, error: 'op' };
  } catch (e) {
    if (e instanceof GdErr) return Object.assign({ ok: false, error: e.message }, e.full ? { full: true } : {}, e.gauth ? { gauth: true } : {}, e.noSheet ? { noSheet: true } : {}, e.noSkeleton ? { noSkeleton: true } : {});
    return { ok: false, error: 'Drive: ' + String((e && e.message) || e).slice(0, 200) };
  }
}

export default async function handler(req) {
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return json({ ok: false, error: 'forbidden' }, 403);
  const URL0 = process.env.REGISTER_URL || '', TOKEN = process.env.REGISTER_TOKEN || '';
  /* đã đặt GDRIVE_*: bảng gọi thẳng Drive API và Sheets API, không qua Apps Script */
  const GD = gdOn();
  if (GD) { const miss = gdMissing(); if (miss.length) return json({ configured: false, api: true, missing: miss }); }
  else if (!/^https?:\/\//.test(URL0) || TOKEN.length < 16) {
    const missing = [];
    if (!URL0) missing.push('REGISTER_URL'); else if (!/^https?:\/\//.test(URL0)) missing.push('REGISTER_URL (không phải link https)');
    if (!TOKEN) missing.push('REGISTER_TOKEN'); else if (TOKEN.length < 16) missing.push('REGISTER_TOKEN (ngắn hơn 16 ký tự)');
    return json({ configured: false, missing });
  }
  if (req.method === 'GET') {
    if (GD) return json(Object.assign({ configured: true, api: true }, await gdRun({ op: 'list' }), { upAuth: UP_AUTH }));
    const u = URL0 + (URL0.indexOf('?') < 0 ? '?' : '&') + 'op=list&token=' + encodeURIComponent(TOKEN);
    const o = await call(u, { method: 'GET' });
    return json(Object.assign({ configured: true }, o, { upAuth: UP_AUTH }, o && o.error === 'auth' ? { error: 'Token không khớp với BOARD_TOKEN của Apps Script.' } : {}));
  }
  const gas = body => GD ? gdRun(body) : call(URL0, { method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ token: TOKEN }, body)) });
  const noAuth = () => json({ ok: false, auth: true, error: UP_AUTH ? 'Phiên đăng nhập đã hết hạn hoặc tài khoản không có quyền sửa. Đăng nhập lại rồi tải lên.' : 'Tải file lên Drive qua bảng chỉ chạy trên app công ty.' }, 403);
  if (req.method === 'PUT') {
    if (!(await mayUpReq(req))) return noAuth();
    const u = req.headers.get('x-up-url') || '', cr = req.headers.get('content-range') || '';
    if (!upUrlOk(u)) return json({ ok: false, error: 'Phiên tải lên không hợp lệ.' }, 400);
    const ask = /^bytes \*\/\d+$/.test(cr);
    if (!ask && !/^bytes \d+-\d+\/\d+$/.test(cr)) return json({ ok: false, error: 'Thiếu content-range.' }, 400);
    let body = '';
    if (!ask) {
      const m = /^bytes (\d+)-(\d+)\//.exec(cr), len = +m[2] - +m[1] + 1, cl = req.headers.get('content-length');
      if (len < 1 || len > UP_MAX_CHUNK || (cl !== null && +cl > UP_MAX_CHUNK)) return json({ ok: false, error: 'Khúc file quá lớn.' }, 413);
      if (cl !== null && +cl !== len) return json({ ok: false, error: 'Khúc file không khớp content-range.' }, 400);
      /* Cloudflare: chuyển thẳng dòng dữ liệu sang Drive trong lúc trình duyệt còn gửi, không gom cả khúc vào bộ nhớ.
         Gom 8 MB rồi mới gửi tiếp làm mỗi khúc phải chờ thêm một lượt chuyển, và tốn thời gian CPU của hàm (giới hạn
         của Cloudflare): quá giới hạn thì Cloudflare cắt lượt gọi, bảng phải hỏi Drive rồi gửi lại khúc đó (thanh tiến độ lùi lại).
         FixedLengthStream giữ đúng Content-Length mà Drive cần. Nơi khác (Node, Vercel): gom như cũ. */
      if (cl !== null && req.body && typeof FixedLengthStream === 'function') {
        const t = new FixedLengthStream(len);
        req.body.pipeTo(t.writable).catch(() => {});
        body = t.readable;
      } else {
        body = await req.arrayBuffer();
        if (body.byteLength !== len) return json({ ok: false, error: 'Khúc file không khớp content-range.' }, 400);
      }
    }
    let r;
    try { r = await fetch(u, { method: 'PUT', headers: { 'content-range': cr }, body }); } catch (e) { return json({ ok: false, retry: true, error: 'Không kết nối được Google Drive.' }, 502); }
    if (r.status === 308) { const g = /bytes=0-(\d+)/.exec(r.headers.get('range') || ''); return json({ ok: true, next: g ? +g[1] + 1 : 0 }); }
    if (r.status === 200 || r.status === 201) { let f = null; try { f = await r.json(); } catch (e) {} return f && f.id ? json({ ok: true, done: true, file: String(f.id), name: String(f.name || '') }) : json({ ok: false, error: 'Drive không trả mã file.' }, 502); }
    if (r.status === 404 || r.status === 410) return json({ ok: false, gone: true, error: 'Phiên tải lên đã hết hạn.' }, 410);
    if (r.status >= 500 || r.status === 429) return json({ ok: false, retry: true, error: 'Google Drive đang bận (' + r.status + ').' }, 502);
    return json({ ok: false, error: 'Google Drive từ chối (' + r.status + ').' }, 502);
  }
  if (req.method === 'POST') {
    let b = null; try { b = await req.json(); } catch (e) {}
    if (b && b.op === 'credit') {
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 300)
        .map(x => ({ id: String((x && x.id) || '').slice(0, 90), n: Math.round(+(x && x.n)) }))
        .filter(x => /^[A-Za-z0-9_-]{3,90}$/.test(x.id) && Number.isFinite(x.n) && x.n >= 0 && x.n < 1e7);
      if (!items.length) return json({ ok: false, error: 'Thiếu dữ liệu credit.' }, 400);
      const o = await gas({ op: 'credit', items });
      if (o && o.error === 'op') o.error = 'Apps Script trong Job Register là bản cũ, chưa ghi được credit. Dán lại apps-script/MagentX_BoardSync.gs và deploy bản mới (xem docs/register-sync.md).';
      return json(Object.assign({ configured: true }, o));
    }
    if (b && b.op === 'setup') {
      if (!GD) return json({ ok: false, error: 'Dựng khung Drive cần nối Drive API trước (biến GDRIVE_* trên Cloudflare, xem docs/drive-api.md).' }, 400);
      const w = await callerOf(req);
      if (!w || w.id !== 'hao') return json({ ok: false, auth: true, error: UP_AUTH ? 'Chỉ Hào dựng khung Drive được.' : 'Dựng khung Drive chỉ chạy trên app công ty.' }, 403);
      const clients = (Array.isArray(b.clients) ? b.clients : []).slice(0, 190)
        .map(c => ({ code: String((c && c.code) || '').toUpperCase().slice(0, 5), name: String((c && c.name) || '').trim().slice(0, 80), note: String((c && c.note) || '').slice(0, 200) }))
        .filter(c => /^[A-Z0-9]{2,5}$/.test(c.code) && c.name);
      return json(Object.assign({ configured: true }, await gdRun({ op: 'setup', from: String(b.from || '').slice(0, 300), clients })));
    }
    if (b && (b.op === 'folder' || b.op === 'up' || b.op === 'done')) {
      const id = String(b.id || '');
      if (!JOB.test(id) || id.length > 90) return json({ ok: false, error: 'Job ID chưa đúng dạng YYMM_CLIENTCODE_Project-Name.' }, 400);
      let o;
      if (b.op === 'folder') o = await gas({ op: 'folder', id });
      else {
        if (!mayUp(await callerOf(req))) return noAuth();
        const step = String(b.step || ''), sub = String(b.sub || '');
        if (b.op === 'up') {
          const name = String(b.name || ''), size = Math.round(+b.size);
          if (FOLDERS.indexOf(step) < 0 || !UP_SUB.test(sub) || !UP_NAME.test(name)) return json({ ok: false, error: 'Tên file hoặc folder chưa hợp lệ.' }, 400);
          if (!Number.isFinite(size) || size <= 0) return json({ ok: false, error: 'File rỗng.' }, 400);
          if (size > UP_MAX_FILE) return json({ ok: false, error: 'File lớn hơn 50 GB.' }, 400);
          o = await gas({ op: 'up', id, step, sub, name, size, mime: String(b.mime || '').slice(0, 100), origin: new URL(req.url).origin });
          if (o && o.ok) o = upUrlOk(o.url) ? { ok: true, u: o.url, jobUrl: o.jobUrl || '' } : { ok: false, error: 'Apps Script trả địa chỉ tải lên lạ.' };
        } else if (b.file) {
          if (!/^[\w-]{10,80}$/.test(String(b.file))) return json({ ok: false, error: 'Mã file không hợp lệ.' }, 400);
          o = await gas({ op: 'done', id, file: String(b.file) });
        } else {
          if (FOLDERS.indexOf(step) < 0 || !UP_SUB.test(sub)) return json({ ok: false, error: 'Folder chưa hợp lệ.' }, 400);
          o = await gas({ op: 'done', id, step, sub });
        }
      }
      if (o && o.error === 'op') o.error = OLD;
      return json(Object.assign({ configured: true }, o));
    }
    const j = b && b.op === 'add' && b.job;
    if (!j) return json({ ok: false, error: 'Thiếu dữ liệu job.' }, 400);
    const job = {
      kickoff: String(j.kickoff || '').slice(0, 4), cc: String(j.cc || '').toUpperCase().slice(0, 5), project: String(j.project || '').slice(0, 60),
      type: TYPES.indexOf(j.type) >= 0 ? j.type : '', parent: String(j.parent || '').slice(0, 90), status: STATUS.indexOf(j.status) >= 0 ? j.status : 'Quoting',
      pic: String(j.pic || '').slice(0, 60), deadline: /^\d{4}-\d{2}-\d{2}$/.test(j.deadline || '') ? j.deadline : '', notes: String(j.notes || '').slice(0, 500),
    };
    if (!/^\d{4}$/.test(job.kickoff) || !/^[A-Z0-9]{2,5}$/.test(job.cc) || !/^[A-Za-z0-9-]+$/.test(job.project)) return json({ ok: false, error: 'Job ID chưa đúng dạng YYMM_CLIENTCODE_Project-Name.' }, 400);
    const o = await gas({ op: 'add', job });
    return json(Object.assign({ configured: true }, o));
  }
  return json({ ok: false, error: 'method' }, 405);
}

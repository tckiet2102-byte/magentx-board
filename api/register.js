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
/* được tải lên: tài khoản còn dùng và có quyền sửa (cùng quy tắc với can(id, 'edit') trên bảng) */
const mayUp = w => !!w && w.active !== false && (w.id === 'hao' || (w.perm && w.perm.edit === true) || (w.kind !== 'req' && !(w.perm && w.perm.edit === false)));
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

export default async function handler(req) {
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return json({ ok: false, error: 'forbidden' }, 403);
  const URL0 = process.env.REGISTER_URL || '', TOKEN = process.env.REGISTER_TOKEN || '';
  if (!/^https?:\/\//.test(URL0) || TOKEN.length < 16) {
    const missing = [];
    if (!URL0) missing.push('REGISTER_URL'); else if (!/^https?:\/\//.test(URL0)) missing.push('REGISTER_URL (không phải link https)');
    if (!TOKEN) missing.push('REGISTER_TOKEN'); else if (TOKEN.length < 16) missing.push('REGISTER_TOKEN (ngắn hơn 16 ký tự)');
    return json({ configured: false, missing });
  }
  if (req.method === 'GET') {
    const u = URL0 + (URL0.indexOf('?') < 0 ? '?' : '&') + 'op=list&token=' + encodeURIComponent(TOKEN);
    const o = await call(u, { method: 'GET' });
    return json(Object.assign({ configured: true }, o, { upAuth: UP_AUTH }, o && o.error === 'auth' ? { error: 'Token không khớp với BOARD_TOKEN của Apps Script.' } : {}));
  }
  const gas = body => call(URL0, { method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ token: TOKEN }, body)) });
  const noAuth = () => json({ ok: false, auth: true, error: UP_AUTH ? 'Phiên đăng nhập đã hết hạn hoặc tài khoản không có quyền sửa. Đăng nhập lại rồi tải lên.' : 'Tải file lên Drive qua bảng chỉ chạy trên app công ty.' }, 403);
  if (req.method === 'PUT') {
    if (!mayUp(await callerOf(req))) return noAuth();
    const u = req.headers.get('x-up-url') || '', cr = req.headers.get('content-range') || '';
    if (!upUrlOk(u)) return json({ ok: false, error: 'Phiên tải lên không hợp lệ.' }, 400);
    const ask = /^bytes \*\/\d+$/.test(cr);
    if (!ask && !/^bytes \d+-\d+\/\d+$/.test(cr)) return json({ ok: false, error: 'Thiếu content-range.' }, 400);
    let body = '';
    if (!ask) {
      if (+(req.headers.get('content-length') || 0) > UP_MAX_CHUNK) return json({ ok: false, error: 'Khúc file quá lớn.' }, 413);
      body = await req.arrayBuffer();
      const m = /^bytes (\d+)-(\d+)\//.exec(cr);
      if (body.byteLength > UP_MAX_CHUNK || body.byteLength !== +m[2] - +m[1] + 1) return json({ ok: false, error: 'Khúc file không khớp content-range.' }, 400);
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
      const o = await call(URL0, { method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ token: TOKEN, op: 'credit', items }) });
      if (o && o.error === 'op') o.error = 'Apps Script trong Job Register là bản cũ, chưa ghi được credit. Dán lại apps-script/MagentX_BoardSync.gs và deploy bản mới (xem docs/register-sync.md).';
      return json(Object.assign({ configured: true }, o));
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
    const o = await call(URL0, { method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ token: TOKEN, op: 'add', job }) });
    return json(Object.assign({ configured: true }, o));
  }
  return json({ ok: false, error: 'method' }, 405);
}

/**
 * MagentX Board ↔ Job Register
 *
 * Dán file này vào Apps Script của sheet "[MagentX] Job Register" (Extensions › Apps Script, thêm file mới),
 * rồi deploy thành Web app. Hướng dẫn đầy đủ: docs/register-sync.md trong repo magentx-board.
 *
 * - GET  ?op=list&token=…   trả danh sách job (không có Quote, Credits, Notes) và tab Clients.
 * - POST {token, op:'add', job:{kickoff, cc, project, type, parent, status, pic, deadline, notes}}
 *        thêm một dòng vào tab Jobs, chỉ ghi các cột nhập tay (B, C, E–J, P);
 *        cột A, D, N là ARRAYFORMULA nên không đụng tới. Trả về Job ID ở cột A.
 * - POST {token, op:'credit', items:[{id, n}]}
 *        ghi tổng credit đã log trên bảng (n) vào cột "Credits Higgsfield" của dòng có Job ID = id.
 *        Tìm cột theo tên ở dòng tiêu đề; không thấy thì báo lỗi, không ghi bừa. Trả {ok, updated, missing}.
 * - POST {token, op:'folder', id}
 *        tạo folder job trên Drive nếu chưa có (đúng cấu trúc MAGENTX_PRODUCTION/01_CLIENTS/<khách>/<Job ID>/ hoặc 02_INTERNAL/<Job ID>/,
 *        12 folder con), ghi link vào cột Folder (O) của dòng đó. Folder đã có thì dùng lại, không tạo trùng. Trả {ok, url, created}.
 * - POST {token, op:'up', id, step, sub, name, size, mime}
 *        mở một phiên tải lên (Drive resumable upload) cho một file vào <folder job>/<step>/<sub>/ (sub = V01, V02…). Trả {ok, url, jobUrl}:
 *        file trùng tên đã có trong đúng folder con đó thì chuyển vào _to_delete/ bên trong trước (tải lại sau khi tải dở; script không xoá file nào).
 *        máy chủ của bảng đẩy dữ liệu file vào url đó. File thuộc về tài khoản chạy script này (dung lượng tính vào tài khoản đó).
 * - POST {token, op:'done', id, file} hoặc {token, op:'done', id, step, sub}
 *        sau khi tải xong: bật "ai có link đều xem được" cho file (hoặc cho folder con chứa nhiều file) để bảng phát được, trả {ok, link, name}.
 *        Folder job vẫn giữ nguyên quyền. Tắt việc tự chia sẻ: Script property UP_SHARE = off.
 *
 * Token đặt ở Project Settings › Script properties, tên BOARD_TOKEN. Không ghi token vào code.
 * Script chạy dưới quyền chủ sheet (Execute as: Me) nên ghi được vào vùng đang khóa, và mọi folder, file do script tạo thuộc về tài khoản đó.
 * Folder gốc MAGENTX_PRODUCTION: mặc định là folder cha của 00_ADMIN (nơi đặt sheet này). Sheet nằm chỗ khác thì đặt
 * Script property DRIVE_ROOT = link hoặc ID của folder MAGENTX_PRODUCTION. Không ghi ID Drive vào code.
 */
var MXB = {
  jobs: 'Jobs',
  clients: 'Clients',
  types: ['TVC', 'Social', 'MV', 'Show intro', 'Brand film', 'Pitch', 'Internal'],
  status: ['Lead', 'Quoting', 'Confirmed', 'Pre-pro', 'Production', 'Review', 'Delivered', 'Invoiced', 'Paid', 'Cancelled'],
  intCode: 'MX',
  folderCol: 15, /* cột O: link folder job */
  folders: ['01_Brief', '02_Treatment', '03_Board', '04_Asset', '04B_Shoot', '05_Gen', '06_Comp', '07_Edit', '08_QC', '09_Finish', '10_Giao', '99_Admin'],
  caps: { folder: true, up: true }
};

function mxbOut_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function mxbAuth_(t) {
  var k = PropertiesService.getScriptProperties().getProperty('BOARD_TOKEN');
  return !!k && k.length >= 16 && t === k;
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (!mxbAuth_(p.token)) return mxbOut_({ ok: false, error: 'auth' });
  if (p.op === 'list') return mxbOut_(mxbList_());
  return mxbOut_({ ok: false, error: 'op' });
}

function doPost(e) {
  var b = {};
  try { b = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { b = {}; }
  if (!mxbAuth_(b.token)) return mxbOut_({ ok: false, error: 'auth' });
  if (b.op === 'add') return mxbOut_(mxbAdd_(b.job || {}));
  if (b.op === 'credit') return mxbOut_(mxbCredit_(b.items || []));
  if (b.op === 'folder' || b.op === 'up' || b.op === 'done') {
    try {
      return mxbOut_(b.op === 'folder' ? mxbFolder_(b) : b.op === 'up' ? mxbUp_(b) : mxbDone_(b));
    } catch (x) {
      return mxbOut_({ ok: false, error: 'Drive: ' + String((x && x.message) || x).slice(0, 300) });
    }
  }
  return mxbOut_({ ok: false, error: 'op' });
}

/** Dòng cuối có dữ liệu ở cột B (cột A là ARRAYFORMULA nên getLastRow không dùng được). */
function mxbLastRow_(sh) {
  var v = sh.getRange('B:B').getValues();
  for (var i = v.length - 1; i >= 0; i--) if (String(v[i][0]) !== '') return i + 1;
  return 1;
}

function mxbList_() {
  var ss = SpreadsheetApp.getActive(), js = ss.getSheetByName(MXB.jobs), cs = ss.getSheetByName(MXB.clients);
  var tz = ss.getSpreadsheetTimeZone();
  var d = function (v) { return v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : ''; };
  var last = mxbLastRow_(js);
  var rows = last > 1 ? js.getRange(2, 1, last - 1, 16).getValues() : [];
  var jobs = [];
  rows.forEach(function (r, i) {
    if (!String(r[0])) return;
    jobs.push({
      id: String(r[0]), kickoff: String(r[1]), cc: String(r[2]), client: String(r[3]), project: String(r[4]),
      type: String(r[5]), parent: String(r[6]), status: String(r[7]), pic: String(r[8]),
      deadline: d(r[9]), delivered: d(r[10]), folder: String(r[14]), row: i + 2
    });
  });
  var cn = cs.getLastRow();
  var clients = cn > 1 ? cs.getRange(2, 1, cn - 1, 3).getValues().filter(function (r) { return String(r[0]); })
    .map(function (r) { return { code: String(r[0]), name: String(r[1]), note: String(r[2]) }; }) : [];
  return { ok: true, jobs: jobs, clients: clients, caps: MXB.caps, at: Date.now() };
}

function mxbAdd_(j) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActive(), js = ss.getSheetByName(MXB.jobs), cs = ss.getSheetByName(MXB.clients);
    var kick = String(j.kickoff || ''), cc = String(j.cc || ''), pr = String(j.project || '');
    if (!/^\d{4}$/.test(kick)) return { ok: false, error: 'Kick-off cần 4 chữ số YYMM' };
    if (!/^[A-Za-z0-9-]+$/.test(pr)) return { ok: false, error: 'Project chỉ gồm chữ không dấu, số và gạch ngang' };
    var cn = cs.getLastRow();
    var codes = cn > 1 ? cs.getRange(2, 1, cn - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
    if (codes.indexOf(cc) < 0) return { ok: false, error: 'Client code ' + cc + ' chưa có trong tab Clients' };
    var id = kick + '_' + cc + '_' + pr;
    var last = mxbLastRow_(js);
    var ids = last > 1 ? js.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
    if (ids.indexOf(id) >= 0) return { ok: false, error: 'Job ID ' + id + ' đã có trong Job Register', id: id, exists: true };
    var type = MXB.types.indexOf(j.type) >= 0 ? j.type : (cc === 'MX' ? 'Internal' : '');
    var status = MXB.status.indexOf(j.status) >= 0 ? j.status : 'Quoting';
    var parent = j.parent && ids.indexOf(String(j.parent)) >= 0 ? String(j.parent) : '';
    var row = last + 1;
    js.getRange(row, 2, 1, 2).setValues([[kick, cc]]);
    js.getRange(row, 5, 1, 5).setValues([[pr, type, parent, status, String(j.pic || '')]]);
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(j.deadline || ''));
    if (m) js.getRange(row, 10).setValue(new Date(+m[1], +m[2] - 1, +m[3]));
    if (j.notes) js.getRange(row, 16).setValue(String(j.notes).slice(0, 500));
    SpreadsheetApp.flush();
    return { ok: true, id: String(js.getRange(row, 1).getValue() || id), row: row };
  } finally {
    lock.releaseLock();
  }
}

function mxbCredit_(items) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var js = SpreadsheetApp.getActive().getSheetByName(MXB.jobs);
    var head = js.getRange(1, 1, 1, js.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim().toLowerCase(); });
    var col = head.indexOf('credits higgsfield') + 1;
    if (!col) head.forEach(function (h, i) { if (!col && /credit/.test(h)) col = i + 1; });
    if (!col) return { ok: false, error: 'Không thấy cột Credits Higgsfield ở dòng tiêu đề tab Jobs' };
    var last = mxbLastRow_(js);
    var ids = last > 1 ? js.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
    var updated = [], missing = [];
    (Array.isArray(items) ? items : []).slice(0, 300).forEach(function (x) {
      var id = String((x && x.id) || ''), n = Math.round(Number(x && x.n));
      if (!id || !isFinite(n) || n < 0) return;
      var i = ids.indexOf(id);
      if (i < 0) { missing.push(id); return; }
      js.getRange(i + 2, col).setValue(n);
      updated.push(id);
    });
    SpreadsheetApp.flush();
    return { ok: true, updated: updated, missing: missing, col: col };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- Google Drive: folder job và tải file lên ---------- */

/** Chạy hàm này MỘT LẦN trong trình soạn Apps Script (chọn mxbSetup, bấm Run) sau khi dán bản mới, để Google hỏi quyền Drive. */
function mxbSetup() {
  var root = mxbRoot_();
  Logger.log('Folder gốc: ' + root.getName());
  Logger.log('Tài khoản chạy script (file tải lên tính vào dung lượng của tài khoản này): ' + Session.getEffectiveUser().getEmail());
  Logger.log('Quyền gọi ra ngoài: ' + (UrlFetchApp ? 'có' : 'không') + ', token ' + (ScriptApp.getOAuthToken() ? 'có' : 'không'));
}

function mxbChild_(parent, name, create) {
  var it = parent.getFoldersByName(name);
  while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) return f; }
  return create ? parent.createFolder(name) : null;
}

/** Folder gốc MAGENTX_PRODUCTION. Phải có sẵn 01_CLIENTS hoặc 02_INTERNAL bên trong, để không tạo nhầm cây folder ở chỗ khác. */
function mxbRoot_() {
  var raw = String(PropertiesService.getScriptProperties().getProperty('DRIVE_ROOT') || '').trim();
  var root = null;
  if (raw) {
    var m = /folders\/([\w-]{10,})/.exec(raw);
    root = DriveApp.getFolderById(m ? m[1] : raw);
  } else {
    var ps = DriveApp.getFileById(SpreadsheetApp.getActive().getId()).getParents();
    var admin = ps.hasNext() ? ps.next() : null;
    var up = admin ? admin.getParents() : null;
    root = up && up.hasNext() ? up.next() : null;
  }
  if (!root) throw new Error('Không tìm thấy folder gốc. Đặt Script property DRIVE_ROOT = link folder MAGENTX_PRODUCTION.');
  if (!mxbChild_(root, '01_CLIENTS', false) && !mxbChild_(root, '02_INTERNAL', false)) {
    throw new Error('Folder "' + root.getName() + '" không có 01_CLIENTS hay 02_INTERNAL. Đặt Script property DRIVE_ROOT = link folder MAGENTX_PRODUCTION.');
  }
  return root;
}

/** Cây folder con của một job mới: chép cây folder của 00_ADMIN/_TEMPLATE_JOB nếu có (chỉ folder, không chép file), rồi bảo đảm đủ 12 folder chuẩn. */
function mxbFill_(job, root) {
  var adm = mxbChild_(root, '00_ADMIN', false), tpl = adm ? mxbChild_(adm, '_TEMPLATE_JOB', false) : null;
  if (tpl) mxbMirror_(tpl, job, 0);
  MXB.folders.forEach(function (n) { mxbChild_(job, n, true); });
  mxbChild_(mxbChild_(job, '05_Gen', true), '_SELECTS', true);
}
function mxbMirror_(src, dst, depth) {
  if (depth > 2) return;
  var it = src.getFolders();
  while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) mxbMirror_(f, mxbChild_(dst, f.getName(), true), depth + 1); }
}

/**
 * Folder của một job. Thứ tự tìm: link ở cột Folder của sheet, rồi folder trùng tên Job ID ở đúng chỗ trên Drive; chưa có và create = true thì tạo.
 * Trả {ok, folder, url, created} hoặc {ok:false, error}. Job ID phải có trong tab Jobs (cột A).
 */
function mxbJobFolder_(id, create) {
  id = String(id || '');
  var m = /^(\d{4})_([A-Z0-9]{2,5})_([A-Za-z0-9-]+)$/.exec(id);
  if (!m) return { ok: false, error: 'Job ID chưa đúng dạng YYMM_CLIENTCODE_Project-Name' };
  var ss = SpreadsheetApp.getActive(), js = ss.getSheetByName(MXB.jobs), cs = ss.getSheetByName(MXB.clients);
  var last = mxbLastRow_(js);
  var ids = last > 1 ? js.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
  var i = ids.indexOf(id);
  if (i < 0) return { ok: false, missing: true, error: 'Job ID ' + id + ' chưa có trong Job Register' };
  var cell = js.getRange(i + 2, MXB.folderCol), link = String(cell.getValue() || '');
  var fm = /folders\/([\w-]{10,})/.exec(link), f = null, created = false;
  if (fm) { try { f = DriveApp.getFolderById(fm[1]); if (f.isTrashed()) f = null; } catch (x) { f = null; } }
  if (!f) {
    var root = mxbRoot_(), parent;
    if (m[2] === MXB.intCode) parent = mxbChild_(root, '02_INTERNAL', true);
    else {
      var cn = cs.getLastRow();
      var cl = cn > 1 ? cs.getRange(2, 1, cn - 1, 2).getValues().filter(function (r) { return String(r[0]) === m[2]; })[0] : null;
      var cname = cl ? String(cl[1]).trim() : '';
      if (!cname) return { ok: false, error: 'Client code ' + m[2] + ' chưa có tên folder trong tab Clients' };
      var clients = mxbChild_(root, '01_CLIENTS', true);
      parent = mxbChild_(clients, cname, false);
      if (!parent) {
        if (!create) return { ok: false, none: true, error: 'Job này chưa có folder trên Drive' };
        parent = clients.createFolder(cname);
        parent.createFolder('_BRAND_ASSETS');
      }
    }
    f = mxbChild_(parent, id, false);
    if (!f) {
      if (!create) return { ok: false, none: true, error: 'Job này chưa có folder trên Drive' };
      f = parent.createFolder(id);
      created = true;
      mxbFill_(f, root);
    }
  }
  var url = 'https://drive.google.com/drive/folders/' + f.getId();
  if (!fm || fm[1] !== f.getId()) { cell.setValue(url); SpreadsheetApp.flush(); }
  return { ok: true, folder: f, url: url, created: created };
}

function mxbFolder_(b) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var r = mxbJobFolder_(b.id, true);
    return r.ok ? { ok: true, url: r.url, created: r.created } : r;
  } finally {
    lock.releaseLock();
  }
}

/* folder con của một lần nộp: V01, V02… (mỗi bản nộp một folder, khớp số bản trên bảng) */
var MXB_SUB = /^V\d{2,3}$/;

function mxbUp_(b) {
  var step = String(b.step || ''), sub = String(b.sub || ''), name = String(b.name || ''), size = Math.round(Number(b.size));
  var mime = /^[\w.+-]+\/[\w.+-]+$/.test(String(b.mime || '')) ? String(b.mime) : 'application/octet-stream';
  if (MXB.folders.indexOf(step) < 0) return { ok: false, error: 'Folder bước không hợp lệ' };
  if (!MXB_SUB.test(sub)) return { ok: false, error: 'Tên folder con không hợp lệ' };
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,149}$/.test(name)) return { ok: false, error: 'Tên file chỉ gồm chữ không dấu, số, dấu chấm, gạch ngang, gạch dưới' };
  if (!isFinite(size) || size <= 0) return { ok: false, error: 'Thiếu dung lượng file' };
  var dest, jf;
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    jf = mxbJobFolder_(b.id, true);
    if (!jf.ok) return jf;
    dest = mxbChild_(mxbChild_(jf.folder, step, true), sub, true);
    /* tải lại một file trùng tên trong cùng folder bản nộp (tải dở rồi làm lại): bản cũ chuyển vào _to_delete/ cùng cấp
       (quy tắc của phòng: không xoá file), không để hai file trùng tên nằm cạnh nhau */
    var old = dest.getFilesByName(name), olds = [];
    while (old.hasNext()) { var of = old.next(); if (!of.isTrashed()) olds.push(of); }
    if (olds.length) { var bin = mxbChild_(dest, '_to_delete', true); olds.forEach(function (x) { x.moveTo(bin); }); }
  } finally {
    lock.releaseLock();
  }
  var head = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(size) };
  if (/^https:\/\/[a-z0-9.-]+$/.test(String(b.origin || ''))) head.Origin = String(b.origin);
  var res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,size', {
    method: 'post', contentType: 'application/json; charset=UTF-8', headers: head,
    payload: JSON.stringify({ name: name, parents: [dest.getId()] }), muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) {
    var txt = String(res.getContentText() || '');
    if (/storageQuotaExceeded|quota/i.test(txt)) return { ok: false, full: true, error: 'Drive của tài khoản nhận file đã hết dung lượng' };
    return { ok: false, error: 'Drive không mở được phiên tải lên (' + code + ')' };
  }
  var hs = res.getHeaders(), loc = hs.Location || hs.location;
  if (!loc) return { ok: false, error: 'Drive không trả địa chỉ tải lên' };
  return { ok: true, url: String(loc), jobUrl: jf.url };
}

/** item (file hoặc folder) có nằm trong folder job không: đi ngược tối đa 4 cấp. */
function mxbInside_(item, jobId) {
  var cur = item;
  for (var d = 0; d < 4; d++) {
    var ps = cur.getParents();
    if (!ps.hasNext()) return false;
    cur = ps.next();
    if (cur.getId() === jobId) return true;
  }
  return false;
}

function mxbDone_(b) {
  var jf = mxbJobFolder_(b.id, false);
  if (!jf.ok) return jf;
  var item, isDir = !b.file;
  if (isDir) {
    var step = String(b.step || ''), sub = String(b.sub || '');
    if (MXB.folders.indexOf(step) < 0 || !MXB_SUB.test(sub)) return { ok: false, error: 'Folder con không hợp lệ' };
    var st = mxbChild_(jf.folder, step, false);
    item = st ? mxbChild_(st, sub, false) : null;
    if (!item) return { ok: false, error: 'Không thấy folder vừa tải lên' };
  } else {
    if (!/^[\w-]{10,}$/.test(String(b.file))) return { ok: false, error: 'Mã file không hợp lệ' };
    item = DriveApp.getFileById(String(b.file));
    if (!mxbInside_(item, jf.folder.getId())) return { ok: false, error: 'File không nằm trong folder của job này' };
  }
  var shared = false;
  if (String(PropertiesService.getScriptProperties().getProperty('UP_SHARE') || '').toLowerCase() !== 'off') {
    try { item.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); shared = true; } catch (x) { shared = false; }
  }
  return {
    ok: true, kind: isDir ? 'folder' : 'file', name: item.getName(), shared: shared,
    link: isDir ? 'https://drive.google.com/drive/folders/' + item.getId() : 'https://drive.google.com/file/d/' + item.getId() + '/view'
  };
}

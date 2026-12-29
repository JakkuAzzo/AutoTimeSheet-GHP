const path = require('path');

function isPrivateDatabasePath(requestPath) {
  let pathname = String(requestPath || '');
  while (true) {
    const basename = path.basename(pathname).toLowerCase();
    if (/\.(?:db|sqlite|sqlite3)(?:-(?:wal|shm|journal))?$/.test(basename)) return true;
    if (!pathname.includes('%')) return false;
    let decoded;
    try { decoded = decodeURIComponent(pathname); }
    catch (_) { return true; }
    if (decoded === pathname) return false;
    pathname = decoded;
  }
}

function rejectPrivateDatabaseFiles(req, res, next) {
  if (isPrivateDatabasePath(req.path)) return res.sendStatus(404);
  next();
}

module.exports = { isPrivateDatabasePath, rejectPrivateDatabaseFiles };

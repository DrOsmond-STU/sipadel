#!/bin/bash
# ============================================================================
#  SiPadel — pemasang + penjaga proses untuk hosting cPanel (dipanggil cron).
#  Taruh di ~/sipadel-runner.sh, cron:  */5 * * * * /bin/bash ~/sipadel-runner.sh
#
#    0. Bila ~/sipadel-upload/manifest.txt ada: cek sha256 tiap potongan base64
#       (p0..pN), tulis hasilnya ke ~/sipadel-upload/status.txt. Bila semua cocok,
#       gabungkan menjadi ~/sipadel-deploy.tar.xz dan hapus folder upload.
#    1. Bila ~/sipadel-deploy.tar.xz ada: hentikan app, ekstrak ke ~/sipadel-app,
#       npm install, hapus paket.
#    2. Bila ~/sipadel-restart.request ada: hentikan app (dinyalakan ulang di 5).
#    3-5. Nyalakan app bila belum berjalan.
#    6. Salin ~/sipadel-app/public ke document root (dilayani Apache langsung).
#    7. Tulis hasil health check ke ~/sipadel-health.txt.
#
#  Aman dipanggil berkali-kali. Basis data ada di ~/sipadel-data (tidak tertimpa).
#  Konfigurasi (PORT, DB_FILE, ADMIN_PASSWORD, ...) di ~/sipadel.env (chmod 600).
# ============================================================================
HOME_DIR=/home/semestat
APP_DIR=$HOME_DIR/sipadel-app
DOCROOT=$HOME_DIR/sipadel.semestateknologiutama.com
SITE=https://sipadel.semestateknologiutama.com
UPLOAD=$HOME_DIR/sipadel-upload
PKG=$HOME_DIR/sipadel-deploy.tar.xz
RESTART=$HOME_DIR/sipadel-restart.request
PIDFILE=$HOME_DIR/sipadel.pid
LOG=$HOME_DIR/sipadel-app.log
INSTALL_LOG=$HOME_DIR/sipadel-install.log
HEALTH=$HOME_DIR/sipadel-health.txt
NODE_BIN=$HOME_DIR/.local/share/mise/installs/node/22.23.2/bin

export PATH="$NODE_BIN:$HOME_DIR/.local/bin:$PATH"
[ -f "$HOME_DIR/sipadel.env" ] && . "$HOME_DIR/sipadel.env"
mkdir -p "$HOME_DIR/sipadel-data"

# Hanya satu runner berjalan pada satu waktu.
# (Node dijalankan dengan fd 9 ditutup agar tidak ikut memegang lock ini.)
exec 9>"$HOME_DIR/.sipadel-runner-v2.lock"
flock -n 9 || exit 0

for f in "$LOG" "$INSTALL_LOG"; do
  if [ -f "$f" ] && [ "$(stat -c%s "$f" 2>/dev/null || echo 0)" -gt 5242880 ]; then
    tail -c 1048576 "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  fi
done

stop_app() {
  if [ -f "$PIDFILE" ]; then
    kill "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null
    sleep 3
    rm -f "$PIDFILE"
  fi
}

# Ekstrak tar.xz: pakai xz bila ada, bila tidak pakai modul lzma Python.
extract_pkg() {
  if command -v xz >/dev/null 2>&1; then
    tar -xJf "$PKG" -C "$HOME_DIR"; return $?
  fi
  for py in python3 /usr/bin/python3 /usr/libexec/platform-python /opt/alt/python3*/bin/python3 python; do
    command -v "$py" >/dev/null 2>&1 || [ -x "$py" ] || continue
    echo "xz tidak ada, ekstrak dengan $py"
    "$py" -c 'import sys,tarfile
t=tarfile.open(sys.argv[1],"r:xz")
kw={"filter":"data"} if hasattr(tarfile,"data_filter") else {}
t.extractall(sys.argv[2],**kw)' "$PKG" "$HOME_DIR" && return 0
  done
  return 1
}

# --- 0. Rakit paket dari potongan unggahan -----------------------------------
# (tanpa process substitution: /dev/fd tidak tersedia di lingkungan cron)
if [ -f "$UPLOAD/manifest.txt" ]; then
  ALL_OK=1
  {
    echo "dicek: $(date)"
    while read -r hash name; do
      case "$name" in sipadel-part.*) ;; *) continue ;; esac
      part="$UPLOAD/${name#sipadel-part.}"
      if [ ! -f "$part" ]; then
        echo "$name HILANG"; ALL_OK=0
      else
        got=$(tr -d '\r\n ' < "$part" | sha256sum | cut -c1-64)
        if [ "$got" = "$hash" ]; then echo "$name OK"; else echo "$name SALAH ($(tr -d '\r\n ' < "$part" | wc -c) byte)"; ALL_OK=0; fi
      fi
    done < "$UPLOAD/manifest.txt"
    if [ "$ALL_OK" = 1 ]; then
      want=$(grep -v 'sipadel-part' "$UPLOAD/manifest.txt" | tr -d '\r\n ')
      for p in $(grep 'sipadel-part' "$UPLOAD/manifest.txt" | awk '{print $2}' | sed 's/sipadel-part\.//'); do
        tr -d '\r\n ' < "$UPLOAD/$p"
      done | base64 -d > "$PKG.tmp"
      got=$(sha256sum < "$PKG.tmp" | cut -c1-64)
      if [ "$got" = "$want" ]; then
        mv "$PKG.tmp" "$PKG"; echo "PAKET OK -> $PKG"
      else
        rm -f "$PKG.tmp"; echo "PAKET SALAH sha256 $got"; ALL_OK=0
      fi
    fi
  } > "$UPLOAD/status.txt" 2>&1
  if [ "$ALL_OK" = 1 ] && [ -f "$PKG" ]; then
    cp "$UPLOAD/status.txt" "$HOME_DIR/sipadel-upload-status.txt"
    rm -rf "$UPLOAD"
  fi
fi

# --- 1. Paket baru? ----------------------------------------------------------
if [ -f "$PKG" ]; then
  {
    echo "=== $(date) memasang dari $PKG ==="
    stop_app
    if extract_pkg; then
      rm -f "$PKG"
      cd "$APP_DIR" || exit 1
      echo "--- npm install ---"
      npm install --omit=dev --no-audit --no-fund
      echo "--- npm selesai (kode $?) ---"
      echo "node: $(node -v)"
    else
      echo "GAGAL mengekstrak — paket diganti nama ke $PKG.gagal untuk diperiksa"
      mv "$PKG" "$PKG.gagal"
    fi
  } >> "$INSTALL_LOG" 2>&1
fi

# --- 2. Diminta restart? -----------------------------------------------------
if [ -f "$RESTART" ]; then
  rm -f "$RESTART"
  stop_app
fi

# --- 3. Belum terpasang? Diam. -----------------------------------------------
[ -f "$APP_DIR/server.js" ] || exit 0
[ -d "$APP_DIR/node_modules/express" ] || exit 0

# --- 4/5. Nyalakan bila belum berjalan. --------------------------------------
if ! { [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null; }; then
  export NODE_OPTIONS="--max-old-space-size=256"
  cd "$APP_DIR" || exit 1
  echo "=== menyalakan $(date) ===" >> "$LOG"
  nohup node --disable-warning=ExperimentalWarning server.js >> "$LOG" 2>&1 9>&- &
  echo $! > "$PIDFILE"
  sleep 4
fi

# --- 6. Salin halaman statis ke document root. -------------------------------
if [ -d "$APP_DIR/public" ] && [ -d "$DOCROOT" ]; then
  cp -rpu "$APP_DIR/public/." "$DOCROOT/"
fi

# --- 7. Health check (lokal & publik). ---------------------------------------
{
  echo "dicek: $(date)"
  echo "lokal  /api/config  : $(curl -s -o /dev/null -w '%{http_code}' -m 10 http://127.0.0.1:${PORT:-3577}/api/config)"
  echo "publik /            : $(curl -s -o /dev/null -w '%{http_code}' -m 20 $SITE/)"
  echo "publik /jadwal      : $(curl -s -o /dev/null -w '%{http_code}' -m 20 $SITE/jadwal)"
  echo "publik /api/branches: $(curl -s -o /dev/null -w '%{http_code}' -m 20 $SITE/api/branches)"
  echo "publik http->https  : $(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -m 20 http://${SITE#https://}/)"
} > "$HEALTH" 2>&1

# --- 8. Skrip diagnosa sekali jalan (menghapus dirinya sendiri). -------------
[ -f "$HOME_DIR/sipadel-diag.sh" ] && /bin/bash "$HOME_DIR/sipadel-diag.sh"

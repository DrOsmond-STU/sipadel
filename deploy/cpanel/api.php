<?php
/*
 * SiPadel — gerbang API untuk hosting cPanel.
 *
 * Meneruskan /api/* ke proses Node di 127.0.0.1:3577 (dijaga ~/sipadel-runner.sh).
 * Dipakai karena proxy mod_rewrite [P] ditolak (403) di hosting ini, sedangkan
 * PHP boleh membuka koneksi ke loopback.
 */
$path = isset($_GET['__p']) ? $_GET['__p'] : '';
if (!preg_match('#^[A-Za-z0-9/_\-\.]*$#', $path) || strpos($path, '..') !== false) {
  http_response_code(400);
  header('Content-Type: application/json');
  echo '{"error":"Path tidak valid"}';
  exit;
}
$query = $_GET;
unset($query['__p']);
$url = 'http://127.0.0.1:3577/api/' . $path . ($query ? '?' . http_build_query($query) : '');

$headers = [];
foreach (['CONTENT_TYPE' => 'Content-Type', 'HTTP_AUTHORIZATION' => 'Authorization',
          'REDIRECT_HTTP_AUTHORIZATION' => 'Authorization', 'HTTP_ACCEPT' => 'Accept'] as $k => $h) {
  if (!empty($_SERVER[$k])) $headers[$h] = $h . ': ' . $_SERVER[$k];
}
$headers[] = 'X-Forwarded-For: ' . $_SERVER['REMOTE_ADDR'];
$headers[] = 'X-Forwarded-Proto: https';

$method = $_SERVER['REQUEST_METHOD'];
$ch = curl_init($url);
curl_setopt_array($ch, [
  CURLOPT_CUSTOMREQUEST => $method,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HEADER => true,
  CURLOPT_TIMEOUT => 30,
  CURLOPT_CONNECTTIMEOUT => 5,
  CURLOPT_HTTPHEADER => array_values($headers),
]);
if (!in_array($method, ['GET', 'HEAD'], true)) {
  curl_setopt($ch, CURLOPT_POSTFIELDS, file_get_contents('php://input'));
}
$resp = curl_exec($ch);
if ($resp === false) {
  http_response_code(503);
  header('Content-Type: application/json');
  echo '{"error":"Layanan sedang dinyalakan ulang, coba lagi sebentar."}';
  exit;
}
$status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
$hsize = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
$rawHeaders = substr($resp, 0, $hsize);
http_response_code($status);
foreach (explode("\r\n", $rawHeaders) as $line) {
  if (preg_match('/^(Content-Type|Cache-Control):/i', $line)) header($line);
}
header('X-Content-Type-Options: nosniff');
echo substr($resp, $hsize);

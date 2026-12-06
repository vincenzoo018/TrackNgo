<?php

/*
 * Router for `php artisan serve` (it uses this file instead of Laravel's own when it exists). Same as Laravel's,
 * plus: built assets (public/build/assets, whose names change with every build) are cached by the browser, so pages
 * after the first do not fetch them again from this one-request-at-a-time server. nginx on the live server does the
 * same through deploy/nginx-performance.conf; this file is not used there.
 */

$publicPath = getcwd();

$uri = urldecode(
    parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?? ''
);

if ($uri !== '/' && file_exists($publicPath.$uri)) {
    $file = realpath($publicPath.$uri);
    $assets = realpath($publicPath.'/build/assets');

    if ($file !== false && $assets !== false && is_file($file) && str_starts_with($file, $assets.DIRECTORY_SEPARATOR)) {
        $types = [
            'js' => 'text/javascript; charset=utf-8', 'mjs' => 'text/javascript; charset=utf-8',
            'css' => 'text/css; charset=utf-8', 'woff2' => 'font/woff2', 'woff' => 'font/woff',
            'wasm' => 'application/wasm', 'json' => 'application/json', 'svg' => 'image/svg+xml',
            'png' => 'image/png', 'webp' => 'image/webp', 'jpg' => 'image/jpeg', 'gz' => 'application/gzip',
        ];
        $extension = strtolower(pathinfo($file, PATHINFO_EXTENSION));

        if (isset($types[$extension])) {
            header('Content-Type: '.$types[$extension]);
            header('Content-Length: '.filesize($file));
            header('Cache-Control: public, max-age=31536000, immutable');

            if ($_SERVER['REQUEST_METHOD'] !== 'HEAD') {
                readfile($file);
            }

            return true;
        }
    }

    return false;
}

$formattedDateTime = date('D M j H:i:s Y');

$requestMethod = $_SERVER['REQUEST_METHOD'];
$remoteAddress = $_SERVER['REMOTE_ADDR'].':'.$_SERVER['REMOTE_PORT'];

file_put_contents('php://stdout', "[$formattedDateTime] $remoteAddress [$requestMethod] URI: $uri\n");

require_once $publicPath.'/index.php';

<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * PHP's built-in server (`php artisan serve`) sends a page without its length and closes the connection only when
 * the request is completely finished, so the browser keeps waiting while the work left for after the response runs
 * (emails, SMS, the background-task fallback). With the length given, the browser has the whole page as soon as it is
 * sent. Only on that server: nginx + PHP-FPM already end the response before that work starts.
 */
class EndResponseEarlyOnDevServer
{
    public function handle(Request $request, Closure $next): Response
    {
        $response = $next($request);

        if (PHP_SAPI !== 'cli-server'
            // PHP compressing the output itself would change the length
            || !in_array(strtolower((string) ini_get('zlib.output_compression')), ['', '0', 'off', 'false'], true)
            || ini_get('output_handler')
            || $request->isMethod('HEAD')
            || $response instanceof StreamedResponse
            || $response instanceof BinaryFileResponse
            || $response->isInformational()
            || $response->isEmpty()
            || $response->headers->has('Content-Length')
            || $response->headers->has('Transfer-Encoding')) {
            return $response;
        }

        $content = $response->getContent();
        if (is_string($content)) {
            $response->headers->set('Content-Length', (string) strlen($content));
        }

        return $response;
    }
}

<?php

namespace App\Http\Middleware;

use App\Support\RoleCatalog;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * An account with a custom role (Admin → Roles) opens only the menu modules ticked for that role: the other pages of
 * its role area send it back to its dashboard. Document pages stay open; each one checks who may see it.
 */
class EnsureRoleModule
{
    public function handle(Request $request, Closure $next): Response
    {
        $user = $request->user();
        $allowed = $user?->allowedModules();
        if ($allowed === null) {
            return $next($request);
        }

        $slug = RoleCatalog::slugOf($user->role?->role_name);
        $module = $slug ? RoleCatalog::moduleForPath($slug, $request->path(), $request->method()) : null;
        if ($module === null || in_array($module, $allowed, true)) {
            return $next($request);
        }

        $title = RoleCatalog::MODULES[$slug][$module] ?? 'This page';
        if (!$request->isMethod('GET') || $request->expectsJson()) {
            abort(403, "{$title} is not part of your role.");
        }

        return redirect("/{$slug}")->with('error', "{$title} is not part of your role ({$user->role_label}).");
    }
}

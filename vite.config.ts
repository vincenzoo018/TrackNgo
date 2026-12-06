import inertia from '@inertiajs/vite';
import { wayfinder } from '@laravel/vite-plugin-wayfinder';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import laravel from 'laravel-vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
    plugins: [
        laravel({
            input: ['resources/css/app.css', 'resources/js/app.tsx'],
            refresh: true,
        }),
        inertia(),
        react({
            babel: {
                plugins: ['babel-plugin-react-compiler'],
            },
        }),
        tailwindcss(),
        wayfinder({
            formVariants: true,
        }),
    ],
    build: {
        emptyOutDir: false,
        rolldownOptions: {
            output: {
                codeSplitting: {
                    groups: [
                        {
                            // React and the icons in one file every page loads anyway: the icons otherwise come as
                            // dozens of tiny files (one request each) on every page and every navigation
                            name: 'vendor',
                            test: /node_modules[\\/](react|react-dom|scheduler|lucide-react)[\\/]/,
                        },
                    ],
                },
            },
        },
    },
});

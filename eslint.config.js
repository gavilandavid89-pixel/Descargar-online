'use strict';

const browserGlobals = {
    window: 'readonly', document: 'readonly', navigator: 'readonly', location: 'readonly',
    history: 'readonly', localStorage: 'readonly', sessionStorage: 'readonly',
    HTMLElement: 'readonly', Element: 'readonly', Node: 'readonly', Image: 'readonly',
    File: 'readonly', FileReader: 'readonly', Blob: 'readonly', FormData: 'readonly', XMLHttpRequest: 'readonly',
    MutationObserver: 'readonly', IntersectionObserver: 'readonly', ResizeObserver: 'readonly',
    CustomEvent: 'readonly', Event: 'readonly', DOMParser: 'readonly', XMLSerializer: 'readonly',
    requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly',
    fetch: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', AbortController: 'readonly', AbortSignal: 'readonly',
    setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
    console: 'readonly', performance: 'readonly', crypto: 'readonly', globalThis: 'readonly'
};
const nodeGlobals = {
    require: 'readonly', module: 'readonly', exports: 'readonly',
    __dirname: 'readonly', __filename: 'readonly', process: 'readonly',
    Buffer: 'readonly', console: 'readonly', fetch: 'readonly', Response: 'readonly', URL: 'readonly', URLSearchParams: 'readonly',
    AbortController: 'readonly', AbortSignal: 'readonly',
    setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
    TextEncoder: 'readonly', TextDecoder: 'readonly', ReadableStream: 'readonly',
    TransformStream: 'readonly', structuredClone: 'readonly', performance: 'readonly',
    crypto: 'readonly', global: 'readonly', globalThis: 'readonly'
};

module.exports = [
    {
        files: ['server.js', 'platform-provider-policy.js', 'extraction-errors.js', 'gendownload-error-response.js', 'diagnostic-sanitizer.js', 'bounded-response.js', 'test/**/*.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'commonjs',
            globals: nodeGlobals
        },
        rules: { 'no-undef': 'error' }
    },
    {
        files: ['public/**/*.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'script',
            globals: browserGlobals
        },
        rules: { 'no-undef': 'error' }
    }
];

import { TRANSLATIONS, type Language } from "@shuttlepub/auth-core";

export const HTML_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
} as const;

export function errorResponse(language: Language, status: 400 | 403 | 502): Response {
  const ui = TRANSLATIONS[language].ui;
  let content: { readonly title: string; readonly message: string };
  switch (status) {
    case 400:
      content = { title: ui.badRequestTitle, message: ui.badRequestMessage };
      break;
    case 403:
      content = { title: ui.forbiddenTitle, message: ui.forbiddenMessage };
      break;
    case 502:
      content = { title: ui.upstreamTitle, message: ui.upstreamMessage };
      break;
  }
  const body = `<!doctype html>
<html lang="${language}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${Bun.escapeHTML(content.title)}</title><link rel="stylesheet" href="/style.css"><style>body{font-family:system-ui,sans-serif;max-width:42rem;margin:4rem auto;padding:0 1rem;color:#cdd6f4;background:#1e1e2e}main{background:#313244;padding:2rem;border-radius:.75rem}h1{margin-top:0}</style></head>
<body><main><h1>${Bun.escapeHTML(content.title)}</h1><p>${Bun.escapeHTML(content.message)}</p></main></body>
</html>`;
  return new Response(body, { status, headers: HTML_HEADERS });
}

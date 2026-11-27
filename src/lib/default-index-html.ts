// Default `index.html` seeded into a new docs resource alongside HOME.md.
// A self-contained, light-mode welcome page — inline CSS + a small inline
// script (so the HTML "View" tab visibly runs JavaScript). Mirrors the
// HOME.md "Welcome to RightPlace Docs" content in a polished HTML style.

export const DEFAULT_INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Welcome to RightPlace docs</title>
  <style>
    :root {
      --bg: #f7f8fa;
      --surface: #ffffff;
      --ink: #1a1d21;
      --muted: #5b6470;
      --accent: #4f46e5;
      --accent-soft: #eef0fe;
      --border: #e6e8ec;
      --radius: 16px;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body {
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
      padding: 48px 24px;
    }
    .wrap { max-width: 720px; margin: 0 auto; }
    .hero {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 40px 40px 36px;
      box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04), 0 8px 24px rgba(16, 24, 40, 0.06);
    }
    .eyebrow {
      display: inline-block;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--accent);
      background: var(--accent-soft);
      padding: 4px 10px;
      border-radius: 999px;
      margin-bottom: 18px;
    }
    h1 {
      font-size: 34px;
      line-height: 1.15;
      margin: 0 0 12px;
      letter-spacing: -0.02em;
    }
    .lede { font-size: 17px; color: var(--muted); margin: 0; }
    .grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
      margin-top: 28px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 18px 20px;
    }
    .card h3 { margin: 0 0 6px; font-size: 15px; }
    .card p { margin: 0; font-size: 14px; color: var(--muted); }
    .footer {
      margin-top: 28px;
      text-align: center;
      font-size: 13px;
      color: var(--muted);
    }
    @media (max-width: 560px) {
      .grid { grid-template-columns: 1fr; }
      .hero { padding: 28px 24px; }
      h1 { font-size: 28px; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hero">
      <span class="eyebrow">RightPlace</span>
      <h1>Welcome to RightPlace docs</h1>
      <p class="lede">Your project's knowledge base. Write in Markdown, or build rich HTML pages with live JavaScript and CSS &mdash; all in one place.</p>
    </div>

    <div class="grid">
      <div class="card">
        <h3>Markdown</h3>
        <p>Edit <code>HOME.md</code> and other notes with the rich editor, wiki-links, and backlinks.</p>
      </div>
      <div class="card">
        <h3>HTML</h3>
        <p>Open this file's <strong>Edit</strong> tab to change the code, then switch to <strong>View</strong> to see it run.</p>
      </div>
    </div>

    <p class="footer">Built with RightPlace &middot; <span id="year"></span></p>
  </div>

  <script>
    // A tiny bit of JavaScript so the "View" tab visibly runs scripts.
    document.getElementById("year").textContent = new Date().getFullYear();
  </script>
</body>
</html>
`;

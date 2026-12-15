import React from "react";

// 🚀 John Doe: lorem ipsum, "Something went wrong" — comments are not UI
export function CleanPage({ user, onClose }) {
  return (
    <main className="bg-surface text-fg">
      <h1>Open invoices</h1>
      <h2>Overdue</h2>
      <p>Contact Ada Lovelace at Analytical Engines Ltd. Don't wait for the post.</p>
      <img src="/logo.svg" alt="Analytical Engines" />
      <button type="button" aria-label="Close" onClick={onClose}>
        <svg aria-hidden="true"><path d="M0 0" /></svg>
      </button>
      <button type="button"><i>Cancel</i></button>
      <div tabIndex={0} role="button">ok</div>
      <label htmlFor="q">Search</label>
      <input id="q" name="q" placeholder="Invoice number" />
      <button className="outline-none focus-visible:ring-2">Dismiss</button>
      <p className="transition-opacity">x</p>
      <p>It's ready.</p>
      <span aria-hidden="true">•</span>
      <p className="bg-gradient-to-r from-emerald-500 to-teal-400">brand gradient (not the AI band)</p>
      <p className="shadow-[0_0_0_1px_red]">ring, not a glow</p>
      <p className="bg-clip-text">needs a gradient or transparent colour to be gradient text</p>
      <p className="text-transparent">alone is not gradient text</p>
      <p>{user.name}</p>
      <footer>© 2026 Acme Ltd · ® Registered · ™ Trademark</footer>
      <p><i aria-hidden="true">✓</i> Written to source</p>
    </main>
  );
}

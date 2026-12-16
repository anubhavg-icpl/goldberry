import React from "react";

export function Clean({ n, onOpen }) {
  const label = new Intl.PluralRules("en").select(n) === "one" ? "member" : "members";
  return (
    <main className="w-full min-h-dvh">
      <h1 className="text-5xl">Invoices</h1>
      <p>Three invoices are due this week</p>
      <p>It's ready when the export finishes.</p>
      <a href="/docs">Read the billing docs</a>
      <button type="button">Save draft</button>
      <button type="button" onClick={onOpen}>Delete project Acme? This cannot be undone.</button>
      <p>{n} {label}</p>
      <button type="button" onClick={onOpen}>Open</button>
      <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={onOpen}>Open</div>
      <span className="inline-flex h-2 w-2 rounded-full bg-accent" aria-label="Online" />
      <div className="border-l-2 rounded-lg p-2">Tab</div>
      <span className="shadow-[0_0_0_1px_red]">ring</span>
      <p className="text-start tracking-tight">x</p>
      <img src="/chart.png" alt="Chart" width="320" height="200" />
      <img src="/logo.svg" alt="Logo" />
      <input className="text-base sm:text-sm" aria-label="Amount" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <svg aria-hidden="true"><path fill="currentColor" /></svg>
      <div className="animate-spin ease-out duration-150 will-change-transform">x</div>
      <motion.div initial={{ scale: 0.95, opacity: 0 }} />
      <p className="bg-accent text-fg">x</p>
      <div className="bg-[radial-gradient(circle_at_top,#fff,#eee)]">x</div>
      <p className="bg-gradient-to-r from-emerald-500 to-teal-400">brand</p>
      <a className="shadow-sm transition-colors hover:text-fg" href="/docs">Pricing</a>
      <input className="text-base transition-[color,box-shadow] focus-visible:ring-2" aria-label="Search" />
    </main>
  );
}

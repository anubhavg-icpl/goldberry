import React from "react";

// comments are never flagged: "Are you sure", effortless, .skip(
export const Shell = () => <body className="select-none" />;
export function Adopted({ n, onOpen }) {
  return (
    <main className="w-screen min-h-screen">
      <h1 className="text-7xl">Effortless invoicing</h1>
      <p>Effortless exports for your team</p>
      <p>It's not a tool. It's a teammate. It's not software. It's a colleague.</p>
      <a href="/docs">Click here</a>
      <button>OK</button>
      <button type="button" onClick={() => confirm("Are you sure?")}>Delete</button>
      <p>{n} member{n === 1 ? "" : "s"}</p>
      <div onClick={onOpen}>Open</div>
      <div role="button" tabIndex={0} onClick={onOpen}>Open</div>
      <span className="animate-pulse rounded-full h-2 w-2 inline-block" />
      <div className="border-l-4 rounded-lg p-2">Tab</div>
      <span className="shadow-[4px_4px_0_#000]">x</span>
      <p className="text-justify tracking-[-0.06em]">x</p>
      <img src="/chart.png" alt="Chart" />
      <input className="text-sm" aria-label="Amount" />
      <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
      <svg><path fill="#6366f1" /></svg>
      <div className="animate-bounce ease-in duration-500 hover:animate-ping will-change-all hover:scale-105 transition-shadow hover:shadow-lg">x</div>
      <motion.div initial={{ scale: 0 }} />
      <div className="animate-marquee">x</div>
      <p className="bg-violet-600 text-fuchsia-500">x</p>
      <div className="bg-[radial-gradient(circle,rgba(139,92,246,.5),transparent_70%)] blur-3xl">x</div>
      <div className="bg-[linear-gradient(#000_1px,transparent_1px),linear-gradient(90deg,#000_1px,transparent_1px)] bg-[size:20px_20px]">x</div>
      <div className="bg-[repeating-linear-gradient(45deg,#000_0_4px,transparent_4px_8px)]">x</div>
      <span className="text-purple-700">x</span>
    </main>
  );
}

import React from "react";

// 🚀 John Doe lorem ipsum Something went wrong — comments are never flagged
export function SlopPage() {
  return (
    <main className="bg-gradient-to-r from-purple-500 to-pink-500 p-8 backdrop-blur-md bg-white/20">
      <h1 className="bg-clip-text text-transparent bg-gradient-to-r from-blue-500 to-cyan-400">Welcome to the future of testing</h1>
      <h3>Supercharge your workflow</h3>
      <p className="text-transparent bg-linear-to-r from-gray-900 to-gray-100">Seamlessly integrate everything</p>
      <p>Contact John Doe at Acme Inc. Don't wait</p>
      <p>Lorem ipsum dolor sit amet</p>
      <p>Oops! Something went wrong</p>
      <span>🚀 launch</span>
      <img src="/a.png" />
      <img src="/b.png" alt="Logo" />
      <button type="button">
        <svg aria-hidden="true"><path d="M0 0" /></svg>
      </button>
      <div tabIndex={2} />
      <input placeholder="Search" />
      <input id="email" placeholder="Email" />
      <label htmlFor="email">Email</label>
      <button className="outline-none focus:ring-2">Dismiss</button>
      <button className="focus:outline-none">bad</button>
      <div style={{ boxShadow: "0 0 10px rgba(0,0,255,.5)" }}>glow</div>
      <p className="transition-all">x</p>
      <span className="shadow-[0_0_20px_pink]">glow</span>
      <section className="bg-clip-text text-transparent">clip only</section>
      <p className="from-indigo-600 via-purple-500 to-fuchsia-400">x</p>
    </main>
  );
}

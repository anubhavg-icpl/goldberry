// Fixture page script: console noise, a cookie, a late layout change, and the nav:B experiment variant.
console.log("fixture log line");
console.error("fixture console error one");
console.error("fixture console error two", { a: 1 });
console.warn("fixture warn line");
document.cookie = "sid=abc123; path=/";
setTimeout(() => { document.getElementById("late").textContent = "settled"; }, 300);
setTimeout(() => { console.error("fixture delayed console error"); }, 150);
setTimeout(() => { throw new Error("fixture uncaught boom"); }, 250);

if (new URLSearchParams(location.search).get("gbxp") === "nav:B") {
  // the variant branch ships without the accessible names the control has
  document.getElementById("logo").removeAttribute("alt");
  document.getElementById("name-label").removeAttribute("for");
}
